package com.televault.android.sync

import android.content.Context
import android.provider.MediaStore
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.workDataOf
import com.televault.android.data.local.PrefsManager
import com.televault.android.data.local.SyncFrequency
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import java.util.concurrent.TimeUnit

object SyncScheduler {

    const val TAG_BACKUP = "televault_backup"
    private const val TAG_IMMEDIATE = "televault_backup_now"
    private const val WORK_IMMEDIATE = "televault_backup_immediate"
    private const val WORK_CONTENT_TRIGGER = "televault_backup_media_trigger"
    private const val WORK_PERIODIC = "televault_backup_periodic"

    fun observeIsManualOrActiveBackupRunning(context: Context): Flow<Boolean> {
        return WorkManager.getInstance(context)
            .getWorkInfosByTagFlow(TAG_BACKUP)
            .map { infos ->
                infos.any { info ->
                    info.state == WorkInfo.State.RUNNING ||
                        (info.state == WorkInfo.State.ENQUEUED && TAG_IMMEDIATE in info.tags)
                }
            }
    }

    fun enqueueImmediateBackup(context: Context) {
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()

        val request = OneTimeWorkRequestBuilder<PhotoBackupWorker>()
            .addTag(TAG_BACKUP)
            .addTag(TAG_IMMEDIATE)
            .setConstraints(constraints)
            .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            .setInputData(workDataOf(PhotoBackupWorker.KEY_FORCE_MANUAL to true))
            .build()

        WorkManager.getInstance(context)
            .enqueueUniqueWork(WORK_IMMEDIATE, ExistingWorkPolicy.REPLACE, request)
    }

    fun scheduleFromPrefs(context: Context, prefs: PrefsManager) {
        if (!prefs.isAutoBackupEnabled()) {
            cancelAllBackupWork(context)
            return
        }
        val freq = prefs.getSyncFrequency()
        if (freq == SyncFrequency.MANUAL) {
            cancelScheduledTriggers(context)
            return
        }

        val networkType = when {
            prefs.isWifiOnly() -> NetworkType.UNMETERED
            prefs.isPauseOnRoaming() -> NetworkType.NOT_ROAMING
            else -> NetworkType.CONNECTED
        }

        val chargingOnly = prefs.isChargingOnly()
        val batteryNotLow = prefs.isBatteryNotLow()

        if (freq == SyncFrequency.INSTANT) {
            scheduleContentTrigger(context, networkType, chargingOnly, batteryNotLow)
        } else {
            WorkManager.getInstance(context).cancelUniqueWork(WORK_CONTENT_TRIGGER)
        }

        val intervalHours = when (freq) {
            SyncFrequency.DAILY -> 24L
            else -> 6L
        }
        schedulePeriodicBackup(context, intervalHours, networkType, chargingOnly, batteryNotLow)
    }

    private fun scheduleContentTrigger(
        context: Context,
        networkType: NetworkType,
        chargingOnly: Boolean,
        batteryNotLow: Boolean
    ) {
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(networkType)
            .setRequiresCharging(chargingOnly)
            .setRequiresBatteryNotLow(batteryNotLow)
            .addContentUriTrigger(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, true)
            .addContentUriTrigger(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, true)
            .setTriggerContentUpdateDelay(10, TimeUnit.SECONDS)
            .setTriggerContentMaxDelay(2, TimeUnit.MINUTES)
            .build()

        val request = OneTimeWorkRequestBuilder<PhotoBackupWorker>()
            .addTag(TAG_BACKUP)
            .setConstraints(constraints)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build()

        WorkManager.getInstance(context)
            .enqueueUniqueWork(WORK_CONTENT_TRIGGER, ExistingWorkPolicy.REPLACE, request)
    }

    private fun schedulePeriodicBackup(
        context: Context,
        intervalHours: Long,
        networkType: NetworkType,
        chargingOnly: Boolean,
        batteryNotLow: Boolean
    ) {
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(networkType)
            .setRequiresCharging(chargingOnly)
            .setRequiresBatteryNotLow(batteryNotLow)
            .build()

        val request = PeriodicWorkRequestBuilder<PhotoBackupWorker>(intervalHours, TimeUnit.HOURS)
            .addTag(TAG_BACKUP)
            .setConstraints(constraints)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 1, TimeUnit.MINUTES)
            .build()

        WorkManager.getInstance(context)
            .enqueueUniquePeriodicWork(WORK_PERIODIC, ExistingPeriodicWorkPolicy.UPDATE, request)
    }

    private fun cancelScheduledTriggers(context: Context) {
        val wm = WorkManager.getInstance(context)
        wm.cancelUniqueWork(WORK_CONTENT_TRIGGER)
        wm.cancelUniqueWork(WORK_PERIODIC)
    }

    fun cancelAllBackupWork(context: Context) {
        val wm = WorkManager.getInstance(context)
        wm.cancelAllWorkByTag(TAG_BACKUP)
        wm.cancelUniqueWork(WORK_IMMEDIATE)
        wm.cancelUniqueWork(WORK_CONTENT_TRIGGER)
        wm.cancelUniqueWork(WORK_PERIODIC)
    }
}
