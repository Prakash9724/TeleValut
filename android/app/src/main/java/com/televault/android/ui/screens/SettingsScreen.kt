package com.televault.android.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.filled.Logout
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.televault.android.ui.theme.*
import com.televault.android.ui.viewmodel.MainViewModel

enum class SettingsDetailSection {
    STORAGE,
    DEVICES,
    SESSIONS,
    DIAGNOSTICS
}

@Composable
fun SettingsScreen(
    viewModel: MainViewModel,
    onOpenStorageDetails: () -> Unit,
    onOpenDevicesDetails: () -> Unit,
    onOpenSessionsDetails: () -> Unit,
    onOpenDiagnosticsDetails: () -> Unit = {}
) {
    val state by viewModel.settingsState.collectAsState()
    val offlineUsageBytes by viewModel.offlineCacheUsageBytes.collectAsState()
    val viewerCacheBytes by viewModel.viewerMediaCacheBytes.collectAsState()
    val offlineLimitMb by viewModel.offlineCacheLimitMb.collectAsState()
    var serverUrlInput by remember { mutableStateOf(viewModel.prefs.getBaseUrl()) }

    LaunchedEffect(Unit) {
        viewModel.refreshViewerCacheSize()
    }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .background(TvFog),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Text(
                    "Account & Vault Settings",
                    fontSize = 18.sp,
                    fontWeight = FontWeight.Bold,
                    color = TvInk,
                    modifier = Modifier.semantics { heading() }
                )
                IconButton(
                    onClick = viewModel::loadSettingsData,
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                ) {
                    Icon(Icons.Default.Refresh, contentDescription = "Refresh settings", tint = TvSlate)
                }
            }
        }

        if (state.isLoading && state.user == null) {
            item {
                Box(modifier = Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(color = TvInk)
                }
            }
        }

        state.error?.let { err ->
            item {
                Card(
                    colors = CardDefaults.cardColors(containerColor = TvSheet),
                    border = CardDefaults.outlinedCardBorder()
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(14.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(err, color = TvFault, fontSize = 12.sp, modifier = Modifier.weight(1f))
                        TextButton(
                            onClick = viewModel::loadSettingsData,
                            modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                        ) { Text("Retry") }
                    }
                }
            }
        }

        // User Profile Card
        item {
            Card(
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = TvSheet),
                border = CardDefaults.outlinedCardBorder()
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(
                        state.user?.firstName ?: "Telegram User",
                        fontSize = 16.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = TvInk
                    )
                    Text(
                        listOfNotNull(
                            state.user?.username?.let { "@$it" },
                            state.user?.phoneNumber
                        ).joinToString(" • ").ifEmpty { "Connected account" },
                        fontSize = 12.sp,
                        color = TvSlate
                    )
                    state.user?.storageChannelId?.let { ch ->
                        Text("Channel ID: $ch", fontSize = 11.sp, color = TvSlate)
                    }
                }
            }
        }

        // Sub-screen navigation cards (each opens a real NavHost route with up + predictive back)
        item {
            Card(
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = TvSheet),
                border = CardDefaults.outlinedCardBorder()
            ) {
                Column {
                    SettingsNavRow(
                        icon = Icons.Default.Storage,
                        title = "Storage Breakdown",
                        subtitle = state.storageStats?.let {
                            "${formatBytes(it.totalBytes)} across ${it.filesCount} files"
                        } ?: "Inspect storage by media type",
                        onClick = onOpenStorageDetails
                    )
                    HorizontalDivider(color = TvRule)
                    SettingsNavRow(
                        icon = Icons.Default.Smartphone,
                        title = "Synced Mobile Devices",
                        subtitle = "${state.devices.size} connected device(s)",
                        onClick = onOpenDevicesDetails
                    )
                    HorizontalDivider(color = TvRule)
                    SettingsNavRow(
                        icon = Icons.Default.Laptop,
                        title = "Active Sessions",
                        subtitle = "${state.sessions.size} active session(s)",
                        onClick = onOpenSessionsDetails
                    )
                    HorizontalDivider(color = TvRule)
                    SettingsNavRow(
                        icon = Icons.Default.BugReport,
                        title = "Diagnostics",
                        subtitle = "Last crash report & copy",
                        onClick = onOpenDiagnosticsDetails
                    )
                }
            }
        }

        // Offline Documents Cache Management
        item {
            Card(
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = TvSheet),
                border = CardDefaults.outlinedCardBorder()
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("Offline & Viewer Cache", fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = TvInk)
                    Text(
                        "Offline Docs: ${formatBytes(offlineUsageBytes)} • Viewer/Media Cache: ${formatBytes(viewerCacheBytes)} (Limit: ${offlineLimitMb} MB)",
                        fontSize = 12.sp,
                        color = TvSlate
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf(100, 250, 500, 1024).forEach { limitOption ->
                            FilterChip(
                                selected = offlineLimitMb == limitOption,
                                onClick = { viewModel.setOfflineCacheLimitMb(limitOption) },
                                modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                                label = { Text(if (limitOption == 1024) "1 GB" else "$limitOption MB") }
                            )
                        }
                    }
                    OutlinedButton(
                        onClick = viewModel::clearOfflineCache,
                        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = TvFault)
                    ) {
                        Icon(Icons.Default.DeleteSweep, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("Clear offline files")
                    }
                }
            }
        }

        // Server Endpoint Config & Logout
        item {
            Card(
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = TvSheet),
                border = CardDefaults.outlinedCardBorder()
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = serverUrlInput,
                        onValueChange = { serverUrlInput = it },
                        label = { Text("Backend URL") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    Button(
                        onClick = { viewModel.prefs.setBaseUrl(serverUrlInput) },
                        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = MaterialTheme.colorScheme.primary,
                            contentColor = MaterialTheme.colorScheme.onPrimary
                        )
                    ) {
                        Text("Save Backend URL")
                    }
                    OutlinedButton(
                        onClick = viewModel::signOut,
                        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = TvFault)
                    ) {
                        Icon(Icons.AutoMirrored.Filled.Logout, null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("Sign Out")
                    }
                }
            }
        }
    }
}

@Composable
private fun SettingsNavRow(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    title: String,
    subtitle: String,
    onClick: () -> Unit
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .defaultMinSize(minHeight = 56.dp)
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(icon, contentDescription = null, tint = TvInk, modifier = Modifier.size(22.dp))
        Spacer(Modifier.width(12.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(title, fontSize = 14.sp, fontWeight = FontWeight.Medium, color = TvInk)
            Text(subtitle, fontSize = 12.sp, color = TvSlate)
        }
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = TvSlate)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsDetailScreen(
    title: String,
    section: SettingsDetailSection,
    viewModel: MainViewModel,
    onBack: () -> Unit
) {
    val state by viewModel.settingsState.collectAsState()

    Scaffold(
        containerColor = TvFog,
        contentWindowInsets = WindowInsets(0, 0, 0, 0),
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = TvSheet),
                title = {
                    Text(
                        title,
                        fontSize = 17.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = TvInk,
                        modifier = Modifier.semantics { heading() }
                    )
                },
                navigationIcon = {
                    IconButton(
                        onClick = onBack,
                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    ) {
                        Icon(
                            Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = "Back to Settings",
                            tint = TvInk
                        )
                    }
                },
                actions = {
                    IconButton(
                        onClick = viewModel::loadSettingsData,
                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    ) {
                        Icon(Icons.Default.Refresh, contentDescription = "Refresh", tint = TvSlate)
                    }
                }
            )
        }
    ) { padding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            when (section) {
                SettingsDetailSection.STORAGE -> {
                    val stats = state.storageStats
                    if (state.isLoading && stats == null) {
                        item { CircularProgressIndicator(color = TvInk) }
                    } else if (stats == null) {
                        item { Text("No storage data loaded yet. Tap refresh.", color = TvSlate, fontSize = 13.sp) }
                    } else {
                        item {
                            Card(
                                shape = RoundedCornerShape(12.dp),
                                colors = CardDefaults.cardColors(containerColor = TvSheet),
                                border = CardDefaults.outlinedCardBorder()
                            ) {
                                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Text(
                                        "${formatBytes(stats.totalBytes)} across ${stats.filesCount} files",
                                        fontSize = 15.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        color = TvInk
                                    )
                                    stats.categories.forEach { (cat, bucket) ->
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            horizontalArrangement = Arrangement.SpaceBetween
                                        ) {
                                            Text(cat.replaceFirstChar { it.uppercase() }, fontSize = 13.sp, color = TvSlate)
                                            Text("${formatBytes(bucket.bytes)} (${bucket.count})", fontSize = 13.sp, color = TvInk)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                SettingsDetailSection.DEVICES -> {
                    if (state.devices.isEmpty()) {
                        item { Text("No mobile devices registered yet.", color = TvSlate, fontSize = 13.sp) }
                    } else {
                        items(state.devices.size) { idx ->
                            val dev = state.devices[idx]
                            Card(
                                shape = RoundedCornerShape(10.dp),
                                colors = CardDefaults.cardColors(containerColor = TvSheet),
                                border = CardDefaults.outlinedCardBorder()
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth().padding(14.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Icon(Icons.Default.Smartphone, null, tint = TvSlate, modifier = Modifier.size(22.dp))
                                    Spacer(Modifier.width(12.dp))
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(dev.name, fontSize = 14.sp, fontWeight = FontWeight.Medium, color = TvInk)
                                        Text(
                                            "Last sync: ${formatDateShort(dev.lastSyncAt)} • Pending: ${dev.pendingSyncCount}",
                                            fontSize = 12.sp,
                                            color = TvSlate
                                        )
                                    }
                                    TextButton(
                                        onClick = { viewModel.disconnectDevice(dev.id) },
                                        modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                                    ) {
                                        Text("Remove", color = TvFault, fontSize = 12.sp)
                                    }
                                }
                            }
                        }
                    }
                }
                SettingsDetailSection.SESSIONS -> {
                    item {
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                            OutlinedButton(
                                onClick = viewModel::revokeOtherSessions,
                                modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                            ) {
                                Text("Sign out all other devices")
                            }
                        }
                    }
                    if (state.sessions.isEmpty()) {
                        item { Text("No active sessions found.", color = TvSlate, fontSize = 13.sp) }
                    } else {
                        items(state.sessions.size) { idx ->
                            val session = state.sessions[idx]
                            Card(
                                shape = RoundedCornerShape(10.dp),
                                colors = CardDefaults.cardColors(containerColor = TvSheet),
                                border = CardDefaults.outlinedCardBorder()
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth().padding(14.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Icon(Icons.Default.Laptop, null, tint = TvSlate, modifier = Modifier.size(20.dp))
                                    Spacer(Modifier.width(12.dp))
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            session.device + if (session.isCurrent) " (This device)" else "",
                                            fontSize = 13.sp,
                                            fontWeight = FontWeight.Medium,
                                            color = TvInk
                                        )
                                        Text(session.ipAddress, fontSize = 12.sp, color = TvSlate)
                                    }
                                    if (!session.isCurrent) {
                                        TextButton(
                                            onClick = { viewModel.revokeSession(session.id) },
                                            modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                                        ) {
                                            Text("Revoke", color = TvFault, fontSize = 12.sp)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                SettingsDetailSection.DIAGNOSTICS -> {
                    item {
                        val ctx = androidx.compose.ui.platform.LocalContext.current
                        val clipboard = androidx.compose.ui.platform.LocalClipboardManager.current
                        var crashEntry by remember {
                            mutableStateOf(com.televault.android.util.LocalCrashLogger.readLastCrash(ctx))
                        }
                        Card(
                            shape = RoundedCornerShape(12.dp),
                            colors = CardDefaults.cardColors(containerColor = TvSheet),
                            border = CardDefaults.outlinedCardBorder()
                        ) {
                            Column(
                                modifier = Modifier.fillMaxWidth().padding(16.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                Text("Last crash", fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = TvInk)
                                val entry = crashEntry
                                if (entry == null) {
                                    Text("No uncaught crashes recorded on this device.", fontSize = 13.sp, color = TvSlate)
                                } else {
                                    Text("${entry.timestampIso} • ${entry.appVersion}", fontSize = 12.sp, color = TvSlate)
                                    Text("${entry.deviceModel} (${entry.androidVersion})", fontSize = 12.sp, color = TvSlate)
                                    Text(entry.exceptionClass, fontSize = 13.sp, fontWeight = FontWeight.Medium, color = TvFault)
                                    Text(entry.summary, fontSize = 12.sp, color = TvInk)
                                    if (entry.stackTrace.isNotBlank()) {
                                        Surface(color = TvFog, shape = RoundedCornerShape(8.dp)) {
                                            Text(
                                                text = entry.stackTrace,
                                                fontSize = 10.sp,
                                                fontFamily = androidx.compose.ui.text.font.FontFamily.Monospace,
                                                color = TvInk,
                                                modifier = Modifier.fillMaxWidth().padding(10.dp)
                                            )
                                        }
                                    }
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        Button(
                                            onClick = {
                                                clipboard.setText(
                                                    androidx.compose.ui.text.AnnotatedString(
                                                        com.televault.android.util.LocalCrashLogger.formatReport(entry)
                                                    )
                                                )
                                                android.widget.Toast.makeText(ctx, "Crash report copied", android.widget.Toast.LENGTH_SHORT).show()
                                            },
                                            modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                                        ) { Text("Copy report") }
                                        OutlinedButton(
                                            onClick = {
                                                com.televault.android.util.LocalCrashLogger.clearLastCrash(ctx)
                                                crashEntry = null
                                            },
                                            modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                                        ) { Text("Clear") }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
