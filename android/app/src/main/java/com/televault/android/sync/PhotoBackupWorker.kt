package com.televault.android.sync

import android.Manifest
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.work.CoroutineWorker
import androidx.work.ForegroundInfo
import androidx.work.WorkerParameters
import com.televault.android.MainActivity
import com.televault.android.R
import com.televault.android.TeleVaultApp
import com.televault.android.data.local.MediaBackupEntity
import com.televault.android.data.local.SyncItemEntity
import com.televault.android.data.local.SyncRunEntity
import com.televault.android.data.local.SyncStatus
import com.televault.android.data.remote.model.DeviceRunReportRequest
import com.televault.android.data.remote.model.DeviceSyncItemInput
import com.televault.android.data.remote.model.DeviceUpdateRequest
import com.televault.android.data.remote.model.SyncCheckRequest
import java.util.UUID

class PhotoBackupWorker(
    appContext: Context,
    params: WorkerParameters
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val app = applicationContext as TeleVaultApp
        val prefs = app.prefs
        val repo = app.repository
        val dao = app.database.mediaBackupDao()
        val syncHistoryDao = app.database.syncHistoryDao()

        if (!prefs.isLoggedIn()) return Result.success()
        val forceManual = inputData.getBoolean(KEY_FORCE_MANUAL, false)
        if (!forceManual && !prefs.isAutoBackupEnabled()) return Result.success()

        dao.resetInterruptedUploads()
        setForeground(createForegroundInfo("Scanning selected folders...", 0, 0, indeterminate = true))

        val maxBytes = prefs.getMaxFileSizeMb().toLong() * 1024L * 1024L
        val minDateAddedSec = if (prefs.isBackupNewOnly()) prefs.getBackupSinceEpochSec() else 0L
        val selectedBuckets = prefs.getSelectedFolders()

        val scanned = MediaStoreScanner.scanGalleryMedia(
            context = applicationContext,
            includePhotos = prefs.isIncludePhotos(),
            includeVideos = prefs.isIncludeVideos(),
            allowedBuckets = selectedBuckets,
            minDateAddedSec = minDateAddedSec,
            maxFileSizeBytes = maxBytes
        )
        if (scanned.isNotEmpty()) {
            dao.insertNewItems(scanned)
        }

        val candidates = dao.getPendingItems()
        if (candidates.isEmpty()) {
            prefs.setLastBackupAtMs(System.currentTimeMillis())
            repo.registerCurrentDevice()
            SyncScheduler.scheduleFromPrefs(applicationContext, prefs)
            return Result.success()
        }

        val totalCandidates = candidates.size
        val resolver = applicationContext.contentResolver
        val deviceId = prefs.getOrCreateDeviceId()
        val deviceName = Build.MODEL?.takeIf { it.isNotBlank() } ?: "Android Device"
        val skipDuplicates = prefs.isSkipDuplicates()

        val folderResult = repo.ensureMobileBackupFolderId()
        val targetFolderId = folderResult.getOrNull() ?: return Result.retry()

        val runId = UUID.randomUUID().toString()
        val startedAtMs = System.currentTimeMillis()
        syncHistoryDao.upsertRun(
            SyncRunEntity(
                id = runId,
                source = deviceName,
                sourceId = deviceId,
                type = "device",
                startedAtMs = startedAtMs,
                status = "running",
                totalCount = totalCandidates
            )
        )

        val throttle = NotificationThrottleController(minIntervalMs = 250L)
        var processed = 0
        var uploadedCount = 0
        var skippedCount = 0
        var failedCount = 0
        var photoCount = 0
        var videoCount = 0
        var bytesTotal = 0L

        val localItemBatch = ArrayList<SyncItemEntity>(400)
        val remoteItemBatch = ArrayList<DeviceSyncItemInput>(400)

        suspend fun flushRunBatches(forceRemoteStatus: String = "running") {
            val nowMs = System.currentTimeMillis()
            if (localItemBatch.isNotEmpty()) {
                syncHistoryDao.insertItems(localItemBatch.toList())
                localItemBatch.clear()
            }
            val elapsedSec = ((nowMs - startedAtMs) / 1000.0).coerceAtLeast(0.5)
            val rate = (uploadedCount + skippedCount) / elapsedSec
            syncHistoryDao.upsertRun(
                SyncRunEntity(
                    id = runId,
                    source = deviceName,
                    sourceId = deviceId,
                    type = "device",
                    startedAtMs = startedAtMs,
                    finishedAtMs = if (forceRemoteStatus in listOf("completed", "failed", "cancelled")) nowMs else null,
                    status = forceRemoteStatus,
                    totalCount = totalCandidates,
                    syncedCount = uploadedCount,
                    photoCount = photoCount,
                    videoCount = videoCount,
                    bytesTotal = bytesTotal,
                    failedCount = failedCount,
                    skippedCount = skippedCount
                )
            )
            try {
                app.apiFactory.api.reportDeviceRun(
                    DeviceRunReportRequest(
                        runId = runId,
                        deviceId = deviceId,
                        deviceName = deviceName,
                        status = forceRemoteStatus,
                        phase = if (forceRemoteStatus == "completed") "done" else "uploading",
                        totalCount = totalCandidates,
                        syncedCount = uploadedCount,
                        photoCount = photoCount,
                        videoCount = videoCount,
                        bytesTotal = bytesTotal,
                        failedCount = failedCount,
                        skippedCount = skippedCount,
                        itemsPerS = rate,
                        items = remoteItemBatch.toList()
                    )
                )
            } catch (_: Exception) {
            }
            remoteItemBatch.clear()
        }

        for (batch in candidates.chunked(50)) {
            if (isStopped) break

            val hashToItems = linkedMapOf<String, MutableList<MediaBackupEntity>>()
            for (item in batch) {
                if (isStopped) break
                processed += 1
                if (throttle.shouldEmitOngoing(System.currentTimeMillis(), force = processed == 1)) {
                    setForeground(
                        createForegroundInfo(
                            text = BackupNotificationFormatter.formatOngoingText(processed, totalCandidates, item.fileName),
                            progress = processed,
                            max = totalCandidates,
                            indeterminate = false
                        )
                    )
                }
                val uri = Uri.parse(item.localUri)
                val hash = item.sha256 ?: MediaStoreScanner.computeSha256(resolver, uri)?.also {
                    dao.updateSha256(item.localUri, it)
                }
                if (!hash.isNullOrBlank()) {
                    hashToItems.getOrPut(hash) { mutableListOf() }.add(item.copy(sha256 = hash))
                }
            }

            if (isStopped || hashToItems.isEmpty()) break

            val batchUploads: List<MediaBackupEntity> = if (skipDuplicates) {
                val checkResp = try {
                    app.apiFactory.api.checkSyncHashes(
                        SyncCheckRequest(
                            hashes = hashToItems.keys.toList(),
                            deviceId = deviceId,
                            pendingCount = (totalCandidates - processed).coerceAtLeast(0)
                        )
                    )
                } catch (_: Exception) {
                    return Result.retry()
                }
                if (checkResp.existingHashes.isNotEmpty()) {
                    dao.markSyncedByHashes(checkResp.existingHashes, System.currentTimeMillis())
                    val existingSet = checkResp.existingHashes.toSet()
                    hashToItems.filterKeys { it in existingSet }.values.flatten().forEach { dup ->
                        skippedCount += 1
                        val kind = if (dup.mimeType.startsWith("video/")) "video" else "photo"
                        localItemBatch.add(
                            SyncItemEntity(
                                id = UUID.randomUUID().toString(),
                                runId = runId,
                                fileRef = dup.localUri,
                                name = dup.fileName,
                                kind = kind,
                                size = dup.sizeBytes,
                                status = "skipped",
                                errorMessage = "Already backed up",
                                processedAtMs = System.currentTimeMillis()
                            )
                        )
                        remoteItemBatch.add(
                            DeviceSyncItemInput(
                                fileRef = dup.localUri,
                                name = dup.fileName,
                                kind = kind,
                                size = dup.sizeBytes,
                                status = "skipped",
                                errorMessage = "Already backed up"
                            )
                        )
                    }
                }
                val missingSet = checkResp.missingHashes.toSet()
                hashToItems.filterKeys { it in missingSet }.values.flatten()
            } else {
                hashToItems.values.flatten()
            }

            for (item in batchUploads) {
                if (isStopped) break
                val uri = Uri.parse(item.localUri)
                val sha = item.sha256 ?: continue
                val kind = if (item.mimeType.startsWith("video/")) "video" else "photo"

                if (throttle.shouldEmitOngoing(System.currentTimeMillis())) {
                    setForeground(
                        createForegroundInfo(
                            text = BackupNotificationFormatter.formatOngoingText(processed, totalCandidates, item.fileName),
                            progress = processed,
                            max = totalCandidates,
                            indeterminate = false
                        )
                    )
                }
                dao.updateSyncState(item.localUri, SyncStatus.UPLOADING, null, System.currentTimeMillis(), null)

                val uploadRes = repo.uploadUriToVault(
                    uri = uri,
                    fileName = item.fileName,
                    mimeType = item.mimeType,
                    totalSize = item.sizeBytes,
                    sha256 = sha,
                    folderId = targetFolderId,
                    keepBoth = !skipDuplicates
                )

                val nowItemMs = System.currentTimeMillis()
                uploadRes.onSuccess { remote ->
                    uploadedCount += 1
                    bytesTotal += item.sizeBytes
                    if (kind == "video") videoCount += 1 else photoCount += 1
                    dao.updateSyncState(
                        uri = item.localUri,
                        status = SyncStatus.SYNCED,
                        remoteFileId = remote.id,
                        attemptAt = nowItemMs,
                        error = null
                    )
                    localItemBatch.add(
                        SyncItemEntity(
                            id = UUID.randomUUID().toString(),
                            runId = runId,
                            fileId = remote.id,
                            fileRef = item.localUri,
                            name = item.fileName,
                            kind = kind,
                            size = item.sizeBytes,
                            status = "synced",
                            processedAtMs = nowItemMs
                        )
                    )
                    remoteItemBatch.add(
                        DeviceSyncItemInput(
                            fileId = remote.id,
                            fileRef = item.localUri,
                            name = item.fileName,
                            kind = kind,
                            size = item.sizeBytes,
                            status = "synced"
                        )
                    )
                }.onFailure { err ->
                    failedCount += 1
                    val errMsg = err.message ?: "Upload failed"
                    val errCode = BackupNotificationFormatter.classifyErrorCode(errMsg)
                    dao.updateSyncState(
                        uri = item.localUri,
                        status = SyncStatus.FAILED,
                        remoteFileId = null,
                        attemptAt = nowItemMs,
                        error = errMsg
                    )
                    localItemBatch.add(
                        SyncItemEntity(
                            id = UUID.randomUUID().toString(),
                            runId = runId,
                            fileRef = item.localUri,
                            name = item.fileName,
                            kind = kind,
                            size = item.sizeBytes,
                            status = "failed",
                            errorCode = errCode,
                            errorMessage = errMsg,
                            processedAtMs = nowItemMs
                        )
                    )
                    remoteItemBatch.add(
                        DeviceSyncItemInput(
                            fileRef = item.localUri,
                            name = item.fileName,
                            kind = kind,
                            size = item.sizeBytes,
                            status = "failed",
                            errorCode = errCode,
                            errorMessage = errMsg
                        )
                    )
                }

                if (localItemBatch.size >= 300) {
                    flushRunBatches("running")
                }
            }
        }

        val finalStatus = if (isStopped) "cancelled" else "completed"
        flushRunBatches(finalStatus)

        // Enforce retention: 90d runs, 30d per-file items
        val nowMs = System.currentTimeMillis()
        syncHistoryDao.pruneOldItems(nowMs - 30L * 86_400_000L)
        syncHistoryDao.pruneOldRuns(nowMs - 90L * 86_400_000L)
        prefs.setLastBackupAtMs(nowMs)

        val remaining = dao.countUnsynced()
        repo.registerCurrentDevice().onSuccess { dev ->
            try {
                app.apiFactory.api.updateDevice(
                    dev.id,
                    DeviceUpdateRequest(
                        autoBackupEnabled = prefs.isAutoBackupEnabled(),
                        pendingSyncCount = remaining,
                        markSynced = uploadedCount > 0 || remaining == 0
                    )
                )
            } catch (_: Exception) {
            }
        }

        if (!isStopped) {
            postCompletionSummaryNotification(uploadedCount, failedCount, skippedCount)
            SyncScheduler.scheduleFromPrefs(applicationContext, prefs)
        }
        return Result.success()
    }

    private fun createForegroundInfo(
        text: String,
        progress: Int,
        max: Int,
        indeterminate: Boolean
    ): ForegroundInfo {
        val notification = NotificationCompat.Builder(applicationContext, TeleVaultApp.BACKUP_CHANNEL_ID)
            .setContentTitle("TeleVault Backup")
            .setContentText(text)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setProgress(max, progress, indeterminate)
            .build()

        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ForegroundInfo(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            ForegroundInfo(NOTIFICATION_ID, notification)
        }
    }

    private fun postCompletionSummaryNotification(backedUp: Int, failed: Int, skipped: Int) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(applicationContext, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        val intent = Intent(applicationContext, MainActivity::class.java).apply {
            data = Uri.parse("televault://sync")
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingIntent = PendingIntent.getActivity(
            applicationContext,
            1002,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val summaryText = BackupNotificationFormatter.formatCompletionSummary(backedUp, failed, skipped)
        val notification = NotificationCompat.Builder(applicationContext, TeleVaultApp.BACKUP_CHANNEL_ID)
            .setContentTitle("TeleVault Backup Complete")
            .setContentText(summaryText)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .build()
        val mgr = applicationContext.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        mgr?.notify(SUMMARY_NOTIFICATION_ID, notification)
    }

    companion object {
        const val KEY_FORCE_MANUAL = "force_manual"
        private const val NOTIFICATION_ID = 4201
        private const val SUMMARY_NOTIFICATION_ID = 4202
    }
}
