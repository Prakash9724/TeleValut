package com.televault.android.ui.screens

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import com.televault.android.data.local.MediaBackupEntity
import com.televault.android.data.local.SyncFrequency
import com.televault.android.data.local.SyncStatus
import com.televault.android.data.remote.model.SyncItemDto
import com.televault.android.data.remote.model.SyncRunDto
import com.televault.android.sync.BackupNotificationFormatter
import com.televault.android.ui.theme.*
import com.televault.android.ui.viewmodel.MainViewModel
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

private enum class SyncTab(val label: String) {
    IN_PROGRESS("In progress"),
    ATTENTION("Needs attention"),
    HISTORY("History")
}

private val ERROR_GROUP_ORDER = listOf(
    "no_permission" to "No permission",
    "file_too_large" to "File too large",
    "telegram_wait" to "Telegram wait",
    "network" to "Network",
    "other" to "Other"
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SyncScreen(
    viewModel: MainViewModel,
    onOpenRunDetail: (String) -> Unit = {}
) {
    val context = LocalContext.current
    val reducedMotion = rememberReducedMotion()

    val syncState by viewModel.syncCenterState.collectAsState()
    val stats by viewModel.backupStats.collectAsState()
    val activeLocalQueue by viewModel.activeBackupQueue.collectAsState()
    val failedLocalQueue by viewModel.failedBackupQueue.collectAsState()
    val isBackupRunning by viewModel.isBackupRunning.collectAsState()

    val autoEnabled by viewModel.autoBackupEnabled.collectAsState()
    val wifiOnly by viewModel.wifiOnly.collectAsState()
    val chargingOnly by viewModel.chargingOnly.collectAsState()
    val batteryNotLow by viewModel.batteryNotLow.collectAsState()
    val pauseOnRoaming by viewModel.pauseOnRoaming.collectAsState()
    val includePhotos by viewModel.includePhotos.collectAsState()
    val includeVideos by viewModel.includeVideos.collectAsState()
    val backupNewOnly by viewModel.backupNewOnly.collectAsState()
    val maxFileSizeMb by viewModel.maxFileSizeMb.collectAsState()
    val syncFrequency by viewModel.syncFrequency.collectAsState()
    val skipDuplicates by viewModel.skipDuplicates.collectAsState()
    val selectedFolders by viewModel.selectedFolders.collectAsState()
    val backupFolderName by viewModel.backupFolderName.collectAsState()
    val deviceAlbums by viewModel.deviceAlbums.collectAsState()

    var selectedTab by remember { mutableStateOf(SyncTab.IN_PROGRESS) }
    var showSettingsSheet by remember { mutableStateOf(false) }

    val requiredPermissions = remember {
        buildList {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                add(Manifest.permission.READ_MEDIA_IMAGES)
                add(Manifest.permission.READ_MEDIA_VIDEO)
                add(Manifest.permission.POST_NOTIFICATIONS)
            } else {
                add(Manifest.permission.READ_EXTERNAL_STORAGE)
            }
        }.toTypedArray()
    }

    var hasMediaPermission by remember {
        mutableStateOf(
            requiredPermissions.all { perm ->
                ContextCompat.checkSelfPermission(context, perm) == PackageManager.PERMISSION_GRANTED
            }
        )
    }

    LaunchedEffect(Unit) {
        viewModel.refreshSyncCenter()
        if (hasMediaPermission) viewModel.loadDeviceAlbums()
    }

    val permissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestMultiplePermissions()
    ) { results ->
        hasMediaPermission = results.values.all { it }
        if (hasMediaPermission) viewModel.loadDeviceAlbums()
    }

    val isBatteryRestricted = remember(context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
            pm != null && !pm.isIgnoringBatteryOptimizations(context.packageName)
        } else false
    }

    val isWifiConnected = remember(context, wifiOnly) {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        val caps = cm?.getNetworkCapabilities(cm.activeNetwork)
        caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) == true ||
            caps?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true
    }

    val isCharging = remember(context, chargingOnly) {
        val bm = context.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
        bm?.isCharging == true
    }

    val localPendingCount = stats.pendingCount + stats.uploadingCount
    val serverAttention = syncState.attentionTotal
    val combinedAttentionCount = maxOf(serverAttention, stats.failedCount)

    val waitReason: String? = when {
        !hasMediaPermission -> "Media permission required"
        wifiOnly && !isWifiConnected && localPendingCount > 0 -> "Waiting for Wi-Fi"
        chargingOnly && !isCharging && localPendingCount > 0 -> "Waiting for charging"
        else -> syncState.summary?.waitReason
    }

    val activeRun = syncState.summary?.activeRun
    val headerStateLabel = when {
        isBackupRunning || activeRun?.status == "running" -> "Syncing"
        waitReason != null -> waitReason
        !autoEnabled && localPendingCount > 0 -> "Paused"
        combinedAttentionCount > 0 -> "Needs attention"
        else -> "Up to date"
    }

    val progressSynced = activeRun?.syncedCount ?: stats.syncedCount
    val progressTotal = activeRun?.totalCount ?: (stats.syncedCount + localPendingCount + stats.failedCount)
    val progressRemaining = activeRun?.remainingCount ?: localPendingCount
    val progressFailed = activeRun?.failedCount ?: combinedAttentionCount
    val progressSkipped = activeRun?.skippedCount ?: 0

    // Bounded in-progress list: currently uploading/processing + max 10 pending
    val combinedInProgress = remember(activeLocalQueue, syncState.serverActiveItems) {
        val localMapped = activeLocalQueue.take(15).map {
            SyncItemDto(
                id = "local:${it.localUri}",
                fileRef = it.localUri,
                name = it.fileName,
                kind = if (it.mimeType.startsWith("video/")) "video" else "photo",
                size = it.sizeBytes,
                status = if (it.syncStatus == SyncStatus.UPLOADING) "processing" else "queued"
            )
        }
        (localMapped + syncState.serverActiveItems).take(20)
    }

    val mergedAttention = remember(failedLocalQueue, syncState.serverAttentionItems, syncState.selectedErrorGroup) {
        val localMapped = failedLocalQueue.map {
            val code = BackupNotificationFormatter.classifyErrorCode(it.errorMessage)
            SyncItemDto(
                id = "local:${it.localUri}",
                fileRef = it.localUri,
                name = it.fileName,
                kind = if (it.mimeType.startsWith("video/")) "video" else "photo",
                size = it.sizeBytes,
                status = "failed",
                errorCode = code,
                errorLabel = ERROR_GROUP_ORDER.firstOrNull { g -> g.first == code }?.second ?: "Other",
                errorMessage = it.errorMessage
            )
        }
        val all = localMapped + syncState.serverAttentionItems
        val grp = syncState.selectedErrorGroup
        if (grp.isNullOrBlank()) all else all.filter { (it.errorCode ?: "other") == grp }
    }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .background(TvFog),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        if (syncState.isOffline) {
            item(key = "offline_banner") {
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = TvMarigold.copy(alpha = 0.14f),
                    border = CardDefaults.outlinedCardBorder()
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Icon(Icons.Default.WifiOff, contentDescription = "Offline", tint = TvMarigold)
                        Text("Offline — showing last known sync summary and local history", fontSize = 12.sp, color = TvInk)
                    }
                }
            }
        }

        // 1. Always-visible Summary Header
        item(key = "summary_header") {
            if (syncState.isLoading && syncState.summary == null) {
                Box(modifier = Modifier.fillMaxWidth().height(160.dp).background(TvSheet, RoundedCornerShape(12.dp)))
            } else {
                Card(
                    shape = RoundedCornerShape(12.dp),
                    colors = CardDefaults.cardColors(containerColor = TvSheet),
                    border = CardDefaults.outlinedCardBorder()
                ) {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text("Sync & Backup", fontSize = 18.sp, fontWeight = FontWeight.Bold, color = TvInk)
                                val lastText = syncState.summary?.lastSyncAt?.let { formatShortIso(it) }
                                    ?: if (syncState.lastLocalBackupMs > 0L) formatEpochShort(syncState.lastLocalBackupMs) else "Never"
                                Text("Last sync: $lastText", fontSize = 11.sp, color = TvSlate)
                                syncState.summary?.nextScheduledAt?.let { nextIso ->
                                    Text("Next run: ${formatShortIso(nextIso)}", fontSize = 11.sp, color = TvSlate)
                                }
                            }
                            Surface(
                                shape = RoundedCornerShape(999.dp),
                                color = when (headerStateLabel) {
                                    "Syncing" -> TvMarigold.copy(alpha = 0.15f)
                                    "Needs attention" -> TvFault.copy(alpha = 0.14f)
                                    "Up to date" -> TvEmerald.copy(alpha = 0.15f)
                                    else -> TvFog
                                }
                            ) {
                                Text(
                                    text = if (combinedAttentionCount > 0 && headerStateLabel != "Needs attention") {
                                        "$headerStateLabel • $combinedAttentionCount alert(s)"
                                    } else headerStateLabel,
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = when (headerStateLabel) {
                                        "Needs attention" -> TvFault
                                        "Up to date" -> TvEmerald
                                        "Syncing" -> TvMarigold
                                        else -> TvInk
                                    },
                                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp)
                                )
                            }
                        }

                        // Progress bar + counters
                        if (isBackupRunning || activeRun != null || progressRemaining > 0) {
                            val fraction = if (progressTotal > 0) (progressSynced.toFloat() / progressTotal.toFloat()).coerceIn(0f, 1f) else 0f
                            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text(
                                        "%,d of %,d".format(progressSynced, progressTotal.coerceAtLeast(progressSynced)),
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        color = TvInk
                                    )
                                    Text("${(fraction * 100).toInt()}%", fontSize = 12.sp, fontWeight = FontWeight.Bold, color = TvInk)
                                }
                                LinearProgressIndicator(
                                    progress = { fraction },
                                    modifier = Modifier.fillMaxWidth().height(7.dp),
                                    color = TvInk,
                                    trackColor = TvFog
                                )
                            }
                        }

                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            MiniCounter("Remaining", progressRemaining, TvMarigold)
                            MiniCounter("Failed", progressFailed, TvFault)
                            MiniCounter("Skipped", progressSkipped, TvSlate)
                            if (activeRun != null && activeRun.itemsPerS > 0) {
                                MiniCounter("Speed", activeRun.itemsPerS.toInt(), TvInk, suffix = "/s")
                            }
                        }

                        // Phase stepper when an import run is active
                        if (activeRun?.type == "import") {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                listOf("counting" to "Counting", "indexing" to "Indexing", "previews" to "Previews", "done" to "Done")
                                    .forEach { (key, label) ->
                                        val isCur = activeRun.phase == key
                                        Text(
                                            label,
                                            fontSize = 11.sp,
                                            fontWeight = if (isCur) FontWeight.Bold else FontWeight.Normal,
                                            color = if (isCur) TvInk else TvSlate
                                        )
                                    }
                            }
                        }

                        // Action Controls (>= 48dp accessible touch targets)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                            if (isBackupRunning || activeRun?.status == "running") {
                                OutlinedButton(
                                    onClick = viewModel::pauseAllSync,
                                    modifier = Modifier.weight(1f).defaultMinSize(minHeight = 48.dp)
                                ) {
                                    Icon(Icons.Default.Pause, contentDescription = null, modifier = Modifier.size(16.dp))
                                    Spacer(Modifier.width(4.dp))
                                    Text("Pause", fontSize = 12.sp)
                                }
                            } else if (activeRun?.status == "paused") {
                                Button(
                                    onClick = viewModel::resumeAllSync,
                                    modifier = Modifier.weight(1f).defaultMinSize(minHeight = 48.dp)
                                ) {
                                    Icon(Icons.Default.PlayArrow, contentDescription = null, modifier = Modifier.size(16.dp))
                                    Spacer(Modifier.width(4.dp))
                                    Text("Resume", fontSize = 12.sp)
                                }
                            }

                            Button(
                                onClick = {
                                    if (!hasMediaPermission) permissionLauncher.launch(requiredPermissions)
                                    else viewModel.startAllSyncNow(true)
                                },
                                modifier = Modifier.weight(1f).defaultMinSize(minHeight = 48.dp),
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = MaterialTheme.colorScheme.primary,
                                    contentColor = MaterialTheme.colorScheme.onPrimary
                                )
                            ) {
                                Icon(Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(4.dp))
                                Text("Sync now", fontSize = 12.sp)
                            }

                            OutlinedButton(
                                onClick = { showSettingsSheet = true },
                                modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                                    .semantics { contentDescription = "Open backup and sync settings" }
                            ) {
                                Icon(Icons.Default.Settings, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(4.dp))
                                Text("Settings", fontSize = 12.sp)
                            }
                        }

                        // Channel Import summary pill row
                        val sourcesCount = syncState.summary?.sources?.size ?: 0
                        Text(
                            "Covers Device Photo Backup (${selectedFolders.size} folders) & Channel Imports ($sourcesCount connected)",
                            fontSize = 11.sp,
                            color = TvSlate
                        )
                    }
                }
            }
        }

        // Error card with Retry
        if (syncState.error != null) {
            item(key = "sync_error") {
                Card(
                    colors = CardDefaults.cardColors(containerColor = TvSheet),
                    border = CardDefaults.outlinedCardBorder()
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(14.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(syncState.error ?: "Could not refresh sync status", color = TvFault, fontSize = 12.sp, modifier = Modifier.weight(1f))
                        TextButton(onClick = viewModel::refreshSyncCenter, modifier = Modifier.defaultMinSize(minHeight = 48.dp)) {
                            Text("Retry")
                        }
                    }
                }
            }
        }

        // Mobile Device Backup Specifics (folders + constraints + battery optimization warning)
        if (!hasMediaPermission || isBatteryRestricted || deviceAlbums.isNotEmpty()) {
            item(key = "device_backup_specifics") {
                Card(
                    shape = RoundedCornerShape(12.dp),
                    colors = CardDefaults.cardColors(containerColor = TvSheet),
                    border = CardDefaults.outlinedCardBorder()
                ) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Device Photo Backup Sources", fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = TvInk)

                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            ConstraintBadge("Wi-Fi only", wifiOnly, isWifiConnected)
                            ConstraintBadge("Charging only", chargingOnly, isCharging)
                        }

                        if (!hasMediaPermission) {
                            Button(
                                onClick = { permissionLauncher.launch(requiredPermissions) },
                                modifier = Modifier.fillMaxWidth().defaultMinSize(minHeight = 48.dp)
                            ) {
                                Text("Grant Gallery Permission")
                            }
                        } else {
                            deviceAlbums.take(6).forEach { album ->
                                val isChecked = selectedFolders.any { it.equals(album.bucketName, ignoreCase = true) }
                                val pendingCount = syncState.pendingByBucket[album.bucketName] ?: 0
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable { viewModel.toggleFolderSelection(album.bucketName) }
                                        .padding(vertical = 2.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(album.bucketName, fontSize = 13.sp, fontWeight = FontWeight.Medium, color = TvInk)
                                        Text(
                                            if (pendingCount > 0) "$pendingCount pending • ${album.itemCount} total" else "${album.itemCount} items • up to date",
                                            fontSize = 11.sp,
                                            color = TvSlate
                                        )
                                    }
                                    Switch(
                                        checked = isChecked,
                                        onCheckedChange = { viewModel.toggleFolderSelection(album.bucketName) }
                                    )
                                }
                            }
                        }

                        if (isBatteryRestricted) {
                            HorizontalDivider(color = TvRule)
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    "Android battery optimization may pause background backup.",
                                    fontSize = 11.sp,
                                    color = TvSlate,
                                    modifier = Modifier.weight(1f).padding(end = 8.dp)
                                )
                                TextButton(
                                    onClick = {
                                        val intent = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
                                        context.startActivity(intent)
                                    },
                                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                                ) {
                                    Text("Allow unrestricted", fontSize = 11.sp)
                                }
                            }
                        }
                    }
                }
            }
        }

        // 2. Tabs: In progress (default) | Needs attention (N) | History
        item(key = "sync_tabs") {
            SingleChoiceSegmentedButtonRow(modifier = Modifier.fillMaxWidth()) {
                SyncTab.entries.forEachIndexed { index, tab ->
                    val label = if (tab == SyncTab.ATTENTION) "${tab.label} ($combinedAttentionCount)" else tab.label
                    SegmentedButton(
                        selected = selectedTab == tab,
                        onClick = { selectedTab = tab },
                        shape = SegmentedButtonDefaults.itemShape(index, SyncTab.entries.size),
                        modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                    ) {
                        Text(label, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }

        // Tab Content
        when (selectedTab) {
            SyncTab.IN_PROGRESS -> {
                if (combinedInProgress.isEmpty()) {
                    item(key = "in_progress_empty") {
                        EmptyStateCard(
                            icon = Icons.Default.CheckCircle,
                            tint = TvEmerald,
                            title = "Everything is up to date",
                            subtitle = "Finished files move into compact History runs so this view stays focused on active work."
                        )
                    }
                } else {
                    items(combinedInProgress, key = { it.id }) { item ->
                        AnimatedVisibility(
                            visible = true,
                            exit = if (reducedMotion) androidx.compose.animation.ExitTransition.None else fadeOut()
                        ) {
                            ActiveSyncRow(item)
                        }
                    }
                }
            }

            SyncTab.ATTENTION -> {
                item(key = "attention_filters") {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            item(key = "att_all") {
                                FilterChip(
                                    selected = syncState.selectedErrorGroup == null,
                                    onClick = { viewModel.setSyncAttentionGroupFilter(null) },
                                    modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                                    label = { Text("All ($combinedAttentionCount)", fontSize = 11.sp) }
                                )
                            }
                            items(ERROR_GROUP_ORDER, key = { it.first }) { (code, title) ->
                                val cnt = syncState.attentionGroups[code] ?: 0
                                FilterChip(
                                    selected = syncState.selectedErrorGroup == code,
                                    onClick = { viewModel.setSyncAttentionGroupFilter(code) },
                                    modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                                    label = { Text("$title ($cnt)", fontSize = 11.sp) }
                                )
                            }
                        }
                        if (mergedAttention.isNotEmpty()) {
                            Button(
                                onClick = viewModel::retryAllAttention,
                                modifier = Modifier.fillMaxWidth().defaultMinSize(minHeight = 48.dp)
                            ) {
                                Icon(Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(6.dp))
                                Text("Retry all (${mergedAttention.size})")
                            }
                        }
                    }
                }

                if (mergedAttention.isEmpty()) {
                    item(key = "attention_empty") {
                        EmptyStateCard(
                            icon = Icons.Default.CheckCircleOutline,
                            tint = TvEmerald,
                            title = "Nothing needs attention",
                            subtitle = "No failed or blocked items require action."
                        )
                    }
                } else {
                    items(mergedAttention, key = { it.id }) { item ->
                        AttentionItemCard(
                            item = item,
                            onRetry = {
                                if (item.id.startsWith("local:")) viewModel.retryServerOrLocalAttention(localUri = item.fileRef)
                                else viewModel.retryServerOrLocalAttention(serverItemId = item.id)
                            },
                            onSkip = {
                                if (item.id.startsWith("local:")) viewModel.skipAttentionItem(localUri = item.fileRef)
                                else viewModel.skipAttentionItem(serverItemId = item.id)
                            },
                            onOpenSettings = {
                                if (item.errorCode == "no_permission") permissionLauncher.launch(requiredPermissions)
                                else showSettingsSheet = true
                            }
                        )
                    }
                }
            }

            SyncTab.HISTORY -> {
                item(key = "history_type_filter") {
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        val types = listOf(null to "All runs", "device" to "Device backup", "import" to "Channel import")
                        items(types, key = { it.first ?: "all" }) { (tKey, label) ->
                            FilterChip(
                                selected = syncState.historyTypeFilter == tKey,
                                onClick = { viewModel.setSyncHistoryTypeFilter(tKey) },
                                modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                                label = { Text(label, fontSize = 11.sp) }
                            )
                        }
                    }
                }

                if (syncState.historyRuns.isEmpty()) {
                    item(key = "history_empty") {
                        EmptyStateCard(
                            icon = Icons.Default.History,
                            tint = TvSlate,
                            title = "No sync runs yet",
                            subtitle = "Completed device backups and channel imports will appear here as compact run summaries."
                        )
                    }
                } else {
                    items(syncState.historyRuns, key = { it.id }) { run ->
                        SyncRunHistoryCard(run = run, onClick = { onOpenRunDetail(run.id) })
                    }
                    if (syncState.historyHasMore) {
                        item(key = "history_more") {
                            OutlinedButton(
                                onClick = viewModel::loadMoreSyncRuns,
                                modifier = Modifier.fillMaxWidth().defaultMinSize(minHeight = 48.dp)
                            ) {
                                Text("Load older runs")
                            }
                        }
                    }
                }
            }
        }
    }

    if (showSettingsSheet) {
        BackupSettingsSheet(
            autoEnabled = autoEnabled,
            wifiOnly = wifiOnly,
            chargingOnly = chargingOnly,
            batteryNotLow = batteryNotLow,
            pauseOnRoaming = pauseOnRoaming,
            includePhotos = includePhotos,
            includeVideos = includeVideos,
            backupNewOnly = backupNewOnly,
            maxFileSizeMb = maxFileSizeMb,
            syncFrequency = syncFrequency,
            skipDuplicates = skipDuplicates,
            backupFolderName = backupFolderName,
            viewModel = viewModel,
            onDismiss = { showSettingsSheet = false }
        )
    }
}

@Composable
private fun MiniCounter(label: String, value: Int, color: Color, suffix: String = "") {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text("%,d$suffix".format(value), fontSize = 15.sp, fontWeight = FontWeight.Bold, color = color)
        Text(label, fontSize = 10.sp, color = TvSlate)
    }
}

@Composable
private fun ConstraintBadge(label: String, enabled: Boolean, isMet: Boolean) {
    val statusText = when {
        !enabled -> "$label: Any"
        isMet -> "$label: Met"
        else -> "$label: Waiting"
    }
    Surface(
        shape = RoundedCornerShape(8.dp),
        color = if (!enabled || isMet) TvFog else TvMarigold.copy(alpha = 0.14f)
    ) {
        Text(
            statusText,
            fontSize = 11.sp,
            color = if (!enabled || isMet) TvSlate else TvInk,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
        )
    }
}

@Composable
private fun ActiveSyncRow(item: SyncItemDto) {
    Surface(
        shape = RoundedCornerShape(10.dp),
        color = TvSheet,
        border = CardDefaults.outlinedCardBorder()
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(Icons.Default.CloudUpload, contentDescription = null, tint = TvMarigold)
            Spacer(Modifier.width(10.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(item.name, fontSize = 13.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis, color = TvInk)
                Text("${formatBytes(item.size)} • ${item.status.replaceFirstChar { it.uppercase() }}", fontSize = 11.sp, color = TvSlate)
            }
        }
    }
}

@Composable
private fun AttentionItemCard(
    item: SyncItemDto,
    onRetry: () -> Unit,
    onSkip: () -> Unit,
    onOpenSettings: () -> Unit
) {
    Surface(
        shape = RoundedCornerShape(10.dp),
        color = TvSheet,
        border = CardDefaults.outlinedCardBorder()
    ) {
        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Default.ErrorOutline, contentDescription = null, tint = TvFault)
                Spacer(Modifier.width(10.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(item.name, fontSize = 13.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis, color = TvInk)
                    Text(
                        "${item.errorLabel ?: "Error"}${item.errorMessage?.let { ": $it" } ?: ""}",
                        fontSize = 11.sp,
                        color = TvFault,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = onRetry, modifier = Modifier.defaultMinSize(minHeight = 48.dp)) {
                    Text("Retry", fontSize = 11.sp)
                }
                OutlinedButton(onClick = onSkip, modifier = Modifier.defaultMinSize(minHeight = 48.dp)) {
                    Text("Skip", fontSize = 11.sp)
                }
                TextButton(onClick = onOpenSettings, modifier = Modifier.defaultMinSize(minHeight = 48.dp)) {
                    Text("Settings", fontSize = 11.sp)
                }
            }
        }
    }
}

@Composable
private fun SyncRunHistoryCard(run: SyncRunDto, onClick: () -> Unit) {
    Surface(
        shape = RoundedCornerShape(10.dp),
        color = TvSheet,
        border = CardDefaults.outlinedCardBorder(),
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .semantics { contentDescription = "Open sync run details for ${run.source}" }
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(14.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = if (run.type == "device") Icons.Default.Smartphone else Icons.Default.Sensors,
                contentDescription = run.type,
                tint = TvSlate
            )
            Spacer(Modifier.width(10.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(run.source, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = TvInk, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(formatRunSummaryLine(run), fontSize = 11.sp, color = TvSlate, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            Icon(Icons.Default.ChevronRight, contentDescription = null, tint = TvSlate)
        }
    }
}

@Composable
private fun EmptyStateCard(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    tint: Color,
    title: String,
    subtitle: String
) {
    Card(
        shape = RoundedCornerShape(12.dp),
        colors = CardDefaults.cardColors(containerColor = TvSheet),
        border = CardDefaults.outlinedCardBorder()
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(32.dp))
            Text(title, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = TvInk)
            Text(subtitle, fontSize = 12.sp, color = TvSlate)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun BackupSettingsSheet(
    autoEnabled: Boolean,
    wifiOnly: Boolean,
    chargingOnly: Boolean,
    batteryNotLow: Boolean,
    pauseOnRoaming: Boolean,
    includePhotos: Boolean,
    includeVideos: Boolean,
    backupNewOnly: Boolean,
    maxFileSizeMb: Int,
    syncFrequency: String,
    skipDuplicates: Boolean,
    backupFolderName: String,
    viewModel: MainViewModel,
    onDismiss: () -> Unit
) {
    var destinationInput by remember(backupFolderName) { mutableStateOf(backupFolderName) }

    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = TvSheet) {
        LazyColumn(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
            contentPadding = PaddingValues(bottom = 32.dp)
        ) {
            item {
                Text("Backup & Sync Settings", fontSize = 16.sp, fontWeight = FontWeight.Bold, color = TvInk)
            }
            item {
                SettingSwitchRow(
                    title = "Automatic Background Backup",
                    subtitle = if (autoEnabled) "Active according to schedule below" else "Off — nothing uploads unless you tap Sync now",
                    checked = autoEnabled,
                    onCheckedChange = viewModel::setAutoBackupEnabled
                )
            }
            item {
                Text("Sync Frequency", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = TvInk)
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    val options = listOf(
                        SyncFrequency.INSTANT to "Instant",
                        SyncFrequency.EVERY_6_HOURS to "Every 6h",
                        SyncFrequency.DAILY to "Daily",
                        SyncFrequency.MANUAL to "Manual"
                    )
                    items(options, key = { it.first }) { (key, label) ->
                        FilterChip(
                            selected = syncFrequency == key,
                            onClick = { viewModel.setSyncFrequency(key) },
                            modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                            label = { Text(label, fontSize = 11.sp) }
                        )
                    }
                }
            }
            item {
                Text("Scope", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = TvInk)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(
                        selected = backupNewOnly,
                        onClick = { viewModel.setBackupNewOnly(true) },
                        modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                        label = { Text("New Only", fontSize = 11.sp) }
                    )
                    FilterChip(
                        selected = !backupNewOnly,
                        onClick = { viewModel.setBackupNewOnly(false) },
                        modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                        label = { Text("Entire Gallery", fontSize = 11.sp) }
                    )
                }
            }
            item {
                SettingSwitchRow("Back Up Photos", "Original quality JPEG/PNG/HEIC", includePhotos, viewModel::setIncludePhotos)
                SettingSwitchRow("Back Up Videos", "MP4/MOV videos", includeVideos, viewModel::setIncludeVideos)
                SettingSwitchRow("Wi-Fi Only", "Never use cellular data", wifiOnly, viewModel::setWifiOnly)
                SettingSwitchRow("Pause While Roaming", "Block uploads on roaming networks", pauseOnRoaming, viewModel::setPauseOnRoaming)
                SettingSwitchRow("While Charging Only", "Wait until plugged in", chargingOnly, viewModel::setChargingOnly)
                SettingSwitchRow("Pause When Battery Low", "Wait if battery is low", batteryNotLow, viewModel::setBatteryNotLow)
                SettingSwitchRow("Skip Duplicates (SHA-256)", "Check hash before uploading", skipDuplicates, viewModel::setSkipDuplicates)
            }
            item {
                Text("Max File Size per Item", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = TvInk)
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    val sizes = listOf(50 to "50 MB", 200 to "200 MB", 500 to "500 MB", 1500 to "1.5 GB", 0 to "No Limit")
                    items(sizes, key = { it.first }) { (mb, label) ->
                        FilterChip(
                            selected = maxFileSizeMb == mb,
                            onClick = { viewModel.setMaxFileSizeMb(mb) },
                            modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                            label = { Text(label, fontSize = 11.sp) }
                        )
                    }
                }
            }
            item {
                Text("Destination Folder in TeleVault", fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = TvInk)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(
                        value = destinationInput,
                        onValueChange = { destinationInput = it },
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                    Button(
                        onClick = { viewModel.setBackupFolderName(destinationInput) },
                        modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                    ) {
                        Text("Save")
                    }
                }
            }
        }
    }
}

@Composable
private fun SettingSwitchRow(
    title: String,
    subtitle: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit
) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(modifier = Modifier.weight(1f).padding(end = 8.dp)) {
            Text(title, fontSize = 13.sp, fontWeight = FontWeight.Medium, color = TvInk)
            Text(subtitle, fontSize = 11.sp, color = TvSlate)
        }
        Switch(checked = checked, onCheckedChange = onCheckedChange)
    }
}

fun formatRunSummaryLine(run: SyncRunDto): String {
    val whenStr = formatShortIso(run.startedAt)
    val parts = buildList {
        if (run.photoCount > 0) add("%,d photos".format(run.photoCount))
        if (run.videoCount > 0) add("%,d videos".format(run.videoCount))
        if (run.documentCount > 0) add("%,d docs".format(run.documentCount))
        if (run.audioCount > 0) add("%,d audio".format(run.audioCount))
    }.joinToString(", ")
    val partSuffix = if (parts.isNotEmpty()) " ($parts)" else ""
    val failSuffix = if (run.failedCount > 0) ", ${run.failedCount} failed" else ""
    val sizeSuffix = if (run.bytesTotal > 0) ", ${formatBytes(run.bytesTotal)}" else ""
    val durSuffix = run.durationSeconds?.let { sec ->
        val mins = (sec / 60).coerceAtLeast(1)
        ", $mins min"
    } ?: ""
    return "$whenStr - %,d files synced$partSuffix$failSuffix$sizeSuffix$durSuffix".format(run.syncedCount)
}

private fun formatShortIso(iso: String?): String {
    if (iso.isNullOrBlank()) return ""
    return try {
        val zdt = Instant.parse(iso).atZone(ZoneId.systemDefault())
        zdt.format(DateTimeFormatter.ofPattern("MMM d, HH:mm"))
    } catch (_: Exception) {
        ""
    }
}

private fun formatEpochShort(epochMs: Long): String {
    if (epochMs <= 0L) return "Never"
    val zdt = Instant.ofEpochMilli(epochMs).atZone(ZoneId.systemDefault())
    return zdt.format(DateTimeFormatter.ofPattern("MMM d, HH:mm"))
}
