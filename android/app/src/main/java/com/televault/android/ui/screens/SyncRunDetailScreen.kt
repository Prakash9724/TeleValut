package com.televault.android.ui.screens

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.televault.android.data.remote.model.SyncItemDto
import com.televault.android.ui.theme.*
import com.televault.android.ui.viewmodel.MainViewModel
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter

@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun SyncRunDetailScreen(
    runId: String,
    viewModel: MainViewModel,
    onBack: () -> Unit,
    onShowInDrive: (String?) -> Unit
) {
    val state by viewModel.runDetailState.collectAsState()
    val listState = rememberLazyListState()

    LaunchedEffect(runId) {
        viewModel.openRunDetail(runId)
    }

    // Trigger cursor pagination cleanly as user scrolls near bottom
    val shouldLoadMore by remember {
        derivedStateOf {
            val lastVisible = listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0
            val total = listState.layoutInfo.totalItemsCount
            state.hasMore && !state.isLoading && total > 0 && lastVisible >= total - 5
        }
    }
    LaunchedEffect(shouldLoadMore) {
        if (shouldLoadMore) {
            viewModel.loadRunDetailItems(reset = false)
        }
    }

    val groupedByDay = remember(state.items) {
        state.items.groupBy { formatDayLabel(it.processedAt) }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text(
                            state.detail?.source ?: "Sync Run Details",
                            fontSize = 16.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        if (state.isOfflineFallback) {
                            Text("Offline cached run history", fontSize = 11.sp, color = TvMarigold)
                        }
                    }
                },
                navigationIcon = {
                    IconButton(
                        onClick = onBack,
                        modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                    ) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back to Sync")
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = TvSheet)
            )
        },
        containerColor = TvFog
    ) { innerPadding ->
        LazyColumn(
            state = listState,
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
            contentPadding = PaddingValues(bottom = 24.dp)
        ) {
            // Summary header card
            item(key = "run_summary_header") {
                state.detail?.let { detail ->
                    Card(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(16.dp),
                        shape = RoundedCornerShape(12.dp),
                        colors = CardDefaults.cardColors(containerColor = TvSheet),
                        border = CardDefaults.outlinedCardBorder()
                    ) {
                        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                Text(
                                    "${detail.type.uppercase()} • ${detail.status.uppercase()}",
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = TvSlate
                                )
                                Text(formatBytes(detail.bytesTotal), fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = TvInk)
                            }
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
                                SummaryBadge("Synced", detail.syncedCount, TvEmerald)
                                SummaryBadge("Failed", detail.failedCount, TvFault)
                                SummaryBadge("Skipped", detail.skippedCount, TvSlate)
                            }
                        }
                    }
                }
            }

            // Search & Filter controls
            item(key = "run_filters") {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 4.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    OutlinedTextField(
                        value = state.query,
                        onValueChange = { viewModel.updateRunDetailFilters(query = it) },
                        singleLine = true,
                        leadingIcon = { Icon(Icons.Default.Search, contentDescription = null) },
                        placeholder = { Text("Search files in this run...", fontSize = 13.sp) },
                        modifier = Modifier.fillMaxWidth()
                    )

                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        val kinds = listOf("all" to "All types", "photo" to "Photos", "video" to "Videos", "document" to "Docs", "audio" to "Audio")
                        items(kinds, key = { "k_${it.first}" }) { (key, label) ->
                            FilterChip(
                                selected = state.kindFilter == key,
                                onClick = { viewModel.updateRunDetailFilters(kind = key) },
                                modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                                label = { Text(label, fontSize = 12.sp) }
                            )
                        }
                    }

                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        val statuses = listOf("all" to "All status", "synced" to "Synced", "failed" to "Failed", "skipped" to "Skipped")
                        items(statuses, key = { "s_${it.first}" }) { (key, label) ->
                            FilterChip(
                                selected = state.statusFilter == key,
                                onClick = { viewModel.updateRunDetailFilters(status = key) },
                                modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                                label = { Text(label, fontSize = 12.sp) }
                            )
                        }
                    }

                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        val sorts = listOf(
                            Triple("processed_at", "desc", "Newest"),
                            Triple("processed_at", "asc", "Oldest"),
                            Triple("size", "desc", "Largest"),
                            Triple("name", "asc", "Name A-Z")
                        )
                        items(sorts, key = { "${it.first}_${it.second}" }) { (s, o, label) ->
                            FilterChip(
                                selected = state.sort == s && state.order == o,
                                onClick = { viewModel.updateRunDetailFilters(sort = s, order = o) },
                                modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                                label = { Text(label, fontSize = 12.sp) }
                            )
                        }
                    }
                }
            }

            if (state.isLoading && state.items.isEmpty()) {
                items(5, key = { "skel_$it" }) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 6.dp)
                            .height(54.dp)
                            .background(TvSheet, RoundedCornerShape(10.dp))
                    )
                }
            } else if (state.error != null && state.items.isEmpty()) {
                item(key = "run_error") {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(24.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Text(state.error ?: "Error loading run items", color = TvFault, fontSize = 13.sp)
                        Button(
                            onClick = { viewModel.loadRunDetailItems(reset = true) },
                            modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                        ) {
                            Text("Retry")
                        }
                    }
                }
            } else if (state.items.isEmpty()) {
                item(key = "run_empty") {
                    Text(
                        "No files match these filters.",
                        color = TvSlate,
                        fontSize = 13.sp,
                        modifier = Modifier.padding(24.dp)
                    )
                }
            } else {
                groupedByDay.forEach { (dayLabel, dayItems) ->
                    stickyHeader(key = "hdr_$dayLabel") {
                        Surface(
                            color = TvFog,
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Text(
                                text = dayLabel,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold,
                                color = TvSlate,
                                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp)
                            )
                        }
                    }
                    items(dayItems, key = { it.id }) { item ->
                        RunItemRow(item = item, onShowInDrive = onShowInDrive)
                    }
                }

                if (state.hasMore) {
                    item(key = "run_loading_more") {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(16.dp),
                            contentAlignment = Alignment.Center
                        ) {
                            CircularProgressIndicator(modifier = Modifier.size(24.dp), strokeWidth = 2.dp)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SummaryBadge(label: String, value: Int, color: androidx.compose.ui.graphics.Color) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text("%,d".format(value), fontSize = 18.sp, fontWeight = FontWeight.Bold, color = color)
        Text(label, fontSize = 11.sp, color = TvSlate)
    }
}

@Composable
private fun RunItemRow(item: SyncItemDto, onShowInDrive: (String?) -> Unit) {
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp),
        shape = RoundedCornerShape(10.dp),
        color = TvSheet,
        border = CardDefaults.outlinedCardBorder()
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = when (item.kind) {
                    "video" -> Icons.Default.Videocam
                    "audio" -> Icons.Default.AudioFile
                    "document" -> Icons.Default.Description
                    else -> Icons.Default.Image
                },
                contentDescription = item.kind,
                tint = when (item.status) {
                    "failed" -> TvFault
                    "skipped" -> TvSlate
                    else -> TvEmerald
                }
            )
            Spacer(Modifier.width(10.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(item.name, fontSize = 13.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis, color = TvInk)
                Text(
                    "${formatBytes(item.size)} • ${item.status.replaceFirstChar { it.uppercase() }}" +
                        (item.errorMessage?.let { " ($it)" } ?: ""),
                    fontSize = 11.sp,
                    color = if (item.status == "failed") TvFault else TvSlate,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
            if (!item.fileId.isNullOrBlank()) {
                TextButton(
                    onClick = { onShowInDrive(item.folderId) },
                    modifier = Modifier
                        .defaultMinSize(minHeight = 48.dp)
                        .semantics { contentDescription = "Show ${item.name} in Drive" }
                ) {
                    Text("Show in Drive", fontSize = 11.sp)
                }
            }
        }
    }
}

private fun formatDayLabel(iso: String?): String {
    if (iso.isNullOrBlank()) return "Recent"
    return try {
        val date = Instant.parse(iso).atZone(ZoneId.systemDefault()).toLocalDate()
        val today = LocalDate.now()
        when (date) {
            today -> "Today"
            today.minusDays(1) -> "Yesterday"
            else -> date.format(DateTimeFormatter.ofPattern("MMM d, yyyy"))
        }
    } catch (_: Exception) {
        "Recent"
    }
}
