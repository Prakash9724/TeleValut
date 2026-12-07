package com.televault.android.ui.screens

import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.InsertDriveFile
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import coil.compose.AsyncImage
import com.televault.android.data.remote.model.FileDto
import com.televault.android.ui.theme.*
import com.televault.android.ui.viewer.UnifiedViewerOverlay
import com.televault.android.ui.viewmodel.MainViewModel
import kotlinx.coroutines.CancellationException

private val DOC_FILTER_CHIPS = listOf(
    "all" to "All",
    "pdf" to "PDF",
    "word" to "Word",
    "excel" to "Excel",
    "powerpoint" to "PowerPoint",
    "text_code" to "Text & code",
    "ebook" to "Ebooks",
    "archive" to "Archives",
    "audio" to "Audio",
    "other" to "Other"
)

@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun DocumentsScreen(
    viewModel: MainViewModel,
    onOpenFolderInDrive: (String?) -> Unit,
    onOverlayBlockingBackChanged: (Boolean) -> Unit
) {
    val state by viewModel.documentsState.collectAsState()
    val offlineIds by viewModel.offlineDocumentIds.collectAsState()
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val focusManager = LocalFocusManager.current

    val filterKey = "${state.subtypeFilter}::${state.sort}::${state.order}"
    val listState = rememberSaveable(filterKey, saver = LazyListState.Saver) { LazyListState() }
    val gridState = rememberSaveable(filterKey, saver = LazyGridState.Saver) { LazyGridState() }

    var previewFile by remember { mutableStateOf<FileDto?>(null) }
    var viewerSwipeProgress by remember { mutableFloatStateOf(0f) }
    var detailsFile by remember { mutableStateOf<FileDto?>(null) }
    var activeMenuFileId by remember { mutableStateOf<String?>(null) }
    var showFiltersSheet by remember { mutableStateOf(false) }
    var showSortMenu by remember { mutableStateOf(false) }
    var showGroupMenu by remember { mutableStateOf(false) }
    var renameTarget by remember { mutableStateOf<FileDto?>(null) }
    var renameText by remember { mutableStateOf("") }
    var moveTargetIds by remember { mutableStateOf<List<String>?>(null) }
    var collapsedGroups by remember { mutableStateOf<Set<String>>(emptySet()) }
    var shareLinkUrl by remember { mutableStateOf<String?>(null) }
    var reportedCategoryId by remember { mutableStateOf<String?>(null) }

    // Filter sheet draft states
    var draftDateFrom by remember(showFiltersSheet) { mutableStateOf(state.dateFrom) }
    var draftDateTo by remember(showFiltersSheet) { mutableStateOf(state.dateTo) }
    var draftMinSize by remember(showFiltersSheet) { mutableStateOf(state.minSize?.toString() ?: "") }
    var draftMaxSize by remember(showFiltersSheet) { mutableStateOf(state.maxSize?.toString() ?: "") }
    var draftFolderId by remember(showFiltersSheet) { mutableStateOf(state.folderId) }
    var draftFavOnly by remember(showFiltersSheet) { mutableStateOf(state.favouritesOnly) }

    val hasDialogOverlay = activeMenuFileId != null || showSortMenu || showGroupMenu ||
        renameTarget != null || moveTargetIds != null || shareLinkUrl != null || showFiltersSheet
    val hasViewer = !hasDialogOverlay && previewFile != null
    val hasSelection = !hasDialogOverlay && !hasViewer && state.selectedIds.isNotEmpty()
    val hasDetails = !hasDialogOverlay && !hasViewer && !hasSelection && detailsFile != null
    val hasSearchOrFilter = !hasDialogOverlay && !hasViewer && !hasSelection && !hasDetails &&
        (state.searchQuery.isNotBlank() || state.subtypeFilter != "all" || state.favouritesOnly || state.folderId != null)

    LaunchedEffect(hasDialogOverlay, hasViewer, hasSelection, hasDetails, hasSearchOrFilter) {
        onOverlayBlockingBackChanged(
            hasDialogOverlay || hasViewer || hasSelection || hasDetails || hasSearchOrFilter
        )
    }

    // Back Policy (a) -> (b) -> (c) -> (d)
    BackHandler(enabled = hasDialogOverlay) {
        activeMenuFileId = null
        showSortMenu = false
        showGroupMenu = false
        renameTarget = null
        moveTargetIds = null
        shareLinkUrl = null
        showFiltersSheet = false
    }
    PredictiveBackHandler(enabled = hasViewer) { progress ->
        try {
            progress.collect { backEvent -> viewerSwipeProgress = backEvent.progress }
            viewerSwipeProgress = 0f
            previewFile = null
        } catch (_: CancellationException) {
            viewerSwipeProgress = 0f
        }
    }
    BackHandler(enabled = hasSelection) { viewModel.clearDocumentSelection() }
    BackHandler(enabled = hasDetails) { detailsFile = null }
    BackHandler(enabled = hasSearchOrFilter) {
        focusManager.clearFocus()
        viewModel.clearDocumentsSearchAndFilters()
    }

    // Pagination near bottom of list or grid
    val shouldLoadMore by remember(state.viewMode) {
        derivedStateOf {
            if (!state.hasMore || state.isLoading) false
            else if (state.viewMode == "grid") {
                val last = gridState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0
                last >= (state.documents.size - 10).coerceAtLeast(0)
            } else {
                val last = listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0
                last >= (state.documents.size - 10).coerceAtLeast(0)
            }
        }
    }
    LaunchedEffect(shouldLoadMore) {
        if (shouldLoadMore && !state.isOfflineMode) {
            viewModel.loadDocuments(reset = false)
        }
    }

    val openWithExternal: (FileDto) -> Unit = { doc ->
        viewModel.openWithExternalApp(doc) { localFile ->
            com.televault.android.ui.viewer.SafeExternalOpener.openLocalFile(context, doc, localFile)
                .onFailure { err ->
                    android.widget.Toast.makeText(
                        context,
                        err.message ?: "Unable to open externally",
                        android.widget.Toast.LENGTH_LONG
                    ).show()
                }
        }
    }

    val shareExternalLink: (FileDto, Boolean) -> Unit = { doc, copyOnly ->
        viewModel.shareFile(doc) { url ->
            clipboard.setText(AnnotatedString(url))
            if (!copyOnly) {
                val sendIntent = Intent(Intent.ACTION_SEND).apply {
                    type = "text/plain"
                    putExtra(Intent.EXTRA_TEXT, url)
                }
                context.startActivity(Intent.createChooser(sendIntent, "Share TeleVault document"))
            }
            shareLinkUrl = url
        }
    }

    Box(modifier = Modifier.fillMaxSize()) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .background(TvFog)
        ) {
            // Top Header & Controls
            Surface(color = TvSheet, tonalElevation = 0.dp) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 8.dp)
                ) {
                    if (state.selectedIds.isNotEmpty()) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                IconButton(
                                    onClick = viewModel::clearDocumentSelection,
                                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                ) {
                                    Icon(Icons.Default.Close, contentDescription = "Clear selection", tint = TvInk)
                                }
                                Text(
                                    "${state.selectedIds.size} selected",
                                    fontSize = 15.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = TvInk
                                )
                            }
                            val selectedDocs = state.documents.filter { it.id in state.selectedIds }
                            Row {
                                IconButton(
                                    onClick = { selectedDocs.forEach { viewModel.downloadFile(it) } },
                                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                ) {
                                    Icon(Icons.Default.Download, contentDescription = "Download selected", tint = TvInk)
                                }
                                IconButton(
                                    onClick = {
                                        selectedDocs.firstOrNull()?.let { shareExternalLink(it, false) }
                                    },
                                    enabled = !state.isOfflineMode,
                                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                ) {
                                    Icon(Icons.Default.Share, contentDescription = "Share selected", tint = TvInk)
                                }
                                IconButton(
                                    onClick = { selectedDocs.forEach { viewModel.toggleDocumentFavorite(it.id) } },
                                    enabled = !state.isOfflineMode,
                                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                ) {
                                    Icon(Icons.Default.Star, contentDescription = "Favorite selected", tint = TvMarigold)
                                }
                                IconButton(
                                    onClick = { moveTargetIds = selectedDocs.map { it.id } },
                                    enabled = !state.isOfflineMode,
                                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                ) {
                                    Icon(Icons.Default.DriveFileMove, contentDescription = "Move selected", tint = TvInk)
                                }
                                IconButton(
                                    onClick = { viewModel.deleteDocumentsWithUndo(selectedDocs.map { it.id }) },
                                    enabled = !state.isOfflineMode,
                                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                ) {
                                    Icon(Icons.Default.Delete, contentDescription = "Delete selected", tint = TvFault)
                                }
                            }
                        }
                    } else {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(
                                    "Documents",
                                    fontSize = 18.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = TvInk,
                                    modifier = Modifier.semantics { heading() }
                                )
                                state.subtypeCounts["all"]?.let { totalCnt ->
                                    Spacer(Modifier.width(8.dp))
                                    Text("$totalCnt", fontSize = 13.sp, color = TvSlate)
                                }
                            }

                            Row(verticalAlignment = Alignment.CenterVertically) {
                                // Sort Menu
                                Box {
                                    IconButton(
                                        onClick = { showSortMenu = true },
                                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    ) {
                                        Icon(Icons.Default.SwapVert, contentDescription = "Sort documents", tint = TvInk)
                                    }
                                    DropdownMenu(expanded = showSortMenu, onDismissRequest = { showSortMenu = false }) {
                                        listOf(
                                            "modified" to "Modified",
                                            "name" to "Name",
                                            "size" to "Size",
                                            "type" to "Type"
                                        ).forEach { (sortKey, sortLabel) ->
                                            val isCur = state.sort == sortKey
                                            DropdownMenuItem(
                                                text = {
                                                    Text(
                                                        if (isCur) "$sortLabel (${if (state.order == "asc") "↑" else "↓"})" else sortLabel
                                                    )
                                                },
                                                onClick = {
                                                    showSortMenu = false
                                                    val nextOrder = if (isCur) {
                                                        if (state.order == "asc") "desc" else "asc"
                                                    } else if (sortKey == "name" || sortKey == "type") "asc" else "desc"
                                                    viewModel.setDocumentsSort(sortKey, nextOrder)
                                                }
                                            )
                                        }
                                    }
                                }

                                // Group Menu
                                Box {
                                    IconButton(
                                        onClick = { showGroupMenu = true },
                                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    ) {
                                        Icon(Icons.Default.ViewAgenda, contentDescription = "Group documents", tint = TvInk)
                                    }
                                    DropdownMenu(expanded = showGroupMenu, onDismissRequest = { showGroupMenu = false }) {
                                        listOf(
                                            "none" to "No grouping",
                                            "type" to "Group by type",
                                            "month" to "Group by month"
                                        ).forEach { (gKey, gLabel) ->
                                            DropdownMenuItem(
                                                text = { Text(gLabel) },
                                                leadingIcon = {
                                                    if (state.groupBy == gKey) {
                                                        Icon(Icons.Default.Check, contentDescription = null)
                                                    }
                                                },
                                                onClick = {
                                                    showGroupMenu = false
                                                    viewModel.setDocumentsGroupBy(gKey)
                                                }
                                            )
                                        }
                                    }
                                }

                                // Filters Sheet Button
                                IconButton(
                                    onClick = { showFiltersSheet = true },
                                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                ) {
                                    Icon(
                                        Icons.Default.Tune,
                                        contentDescription = "Document filters",
                                        tint = if (state.favouritesOnly || state.folderId != null || state.minSize != null) TvMarigold else TvInk
                                    )
                                }

                                // List/Grid Toggle
                                IconButton(
                                    onClick = {
                                        viewModel.setDocumentsViewMode(if (state.viewMode == "list") "grid" else "list")
                                    },
                                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                ) {
                                    Icon(
                                        if (state.viewMode == "list") Icons.Default.GridView else Icons.Default.ViewList,
                                        contentDescription = if (state.viewMode == "list") "Switch to grid view" else "Switch to list view",
                                        tint = TvSlate
                                    )
                                }
                            }
                        }

                        // Search inside Documents
                        OutlinedTextField(
                            value = state.searchQuery,
                            onValueChange = viewModel::setDocumentsSearch,
                            placeholder = { Text("Search documents by name or type...", fontSize = 13.sp) },
                            leadingIcon = {
                                Icon(Icons.Default.Search, contentDescription = null, modifier = Modifier.size(18.dp))
                            },
                            trailingIcon = {
                                if (state.searchQuery.isNotEmpty()) {
                                    IconButton(
                                        onClick = {
                                            focusManager.clearFocus()
                                            viewModel.setDocumentsSearch("")
                                        },
                                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    ) {
                                        Icon(Icons.Default.Close, contentDescription = "Clear document search")
                                    }
                                }
                            },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
                            shape = RoundedCornerShape(10.dp)
                        )

                        // Horizontally Scrollable Type Chips with Counts
                        LazyRow(
                            modifier = Modifier.padding(top = 6.dp),
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            items(DOC_FILTER_CHIPS) { (chipKey, chipTitle) ->
                                val count = state.subtypeCounts[chipKey]
                                val label = if (count != null) "$chipTitle ($count)" else chipTitle
                                FilterChip(
                                    selected = state.subtypeFilter == chipKey,
                                    onClick = { viewModel.setDocumentsSubtype(chipKey) },
                                    modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                                    label = { Text(label) }
                                )
                            }
                        }
                    }
                }
            }

            if (state.isOfflineMode) {
                Surface(color = TvMarigold.copy(alpha = 0.16f), modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Icon(Icons.Default.WifiOff, contentDescription = null, tint = TvInk, modifier = Modifier.size(16.dp))
                        Text(
                            "Offline — showing saved documents",
                            color = TvInk,
                            fontSize = 12.sp
                        )
                    }
                }
            }

            state.statusMessage?.let { msg ->
                Surface(
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Text(
                            msg,
                            color = MaterialTheme.colorScheme.onPrimary,
                            fontSize = 12.sp,
                            modifier = Modifier.weight(1f)
                        )
                        if (state.lastDeletedIds.isNotEmpty()) {
                            TextButton(
                                onClick = viewModel::undoLastDocumentDelete,
                                modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                            ) {
                                Text("UNDO", color = TvMarigold, fontWeight = FontWeight.Bold)
                            }
                        } else {
                            TextButton(
                                onClick = viewModel::clearDocumentsStatus,
                                modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                            ) {
                                Text("OK", color = MaterialTheme.colorScheme.onPrimary)
                            }
                        }
                    }
                }
            }

            // Content with Pull-To-Refresh
            PullToRefreshBox(
                isRefreshing = state.isRefreshing,
                onRefresh = { viewModel.loadDocuments(reset = true, pullToRefresh = true) },
                modifier = Modifier.weight(1f).fillMaxWidth()
            ) {
                when {
                    state.isLoading && state.documents.isEmpty() -> {
                        LazyColumn(
                            modifier = Modifier.fillMaxSize(),
                            contentPadding = PaddingValues(12.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            items(8) {
                                Surface(
                                    shape = RoundedCornerShape(10.dp),
                                    color = TvSheet,
                                    modifier = Modifier.fillMaxWidth().height(64.dp)
                                ) {}
                            }
                        }
                    }
                    state.error != null && state.documents.isEmpty() -> {
                        Box(modifier = Modifier.fillMaxSize().padding(32.dp), contentAlignment = Alignment.Center) {
                            Column(
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(10.dp)
                            ) {
                                Icon(Icons.Default.ErrorOutline, contentDescription = null, tint = TvFault, modifier = Modifier.size(44.dp))
                                Text(state.error ?: "Failed to load documents", color = TvSlate, fontSize = 13.sp)
                                Button(
                                    onClick = { viewModel.loadDocuments(reset = true) },
                                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                                ) {
                                    Text("Retry")
                                }
                            }
                        }
                    }
                    state.documents.isEmpty() -> {
                        Box(modifier = Modifier.fillMaxSize().padding(32.dp), contentAlignment = Alignment.Center) {
                            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                Icon(Icons.Default.Description, contentDescription = null, tint = TvSlate, modifier = Modifier.size(48.dp))
                                Spacer(Modifier.height(10.dp))
                                Text(
                                    "No documents yet. PDFs, Office files and other files you upload will appear here.",
                                    color = TvSlate,
                                    fontSize = 14.sp
                                )
                            }
                        }
                    }
                    state.viewMode == "grid" -> {
                        LazyVerticalGrid(
                            state = gridState,
                            columns = GridCells.Fixed(2),
                            modifier = Modifier.fillMaxSize(),
                            contentPadding = PaddingValues(12.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                            horizontalArrangement = Arrangement.spacedBy(10.dp)
                        ) {
                            items(state.documents, key = { it.id }) { doc ->
                                DocumentMobileGridCard(
                                    file = doc,
                                    isSelected = doc.id in state.selectedIds,
                                    isOfflineSaved = doc.id in offlineIds,
                                    thumbUrl = if (doc.subtype == "pdf" || doc.hasThumbnail) viewModel.repo.getThumbnailUrl(doc.id, "sm") else null,
                                    menuExpanded = activeMenuFileId == doc.id,
                                    onMenuOpen = { activeMenuFileId = doc.id },
                                    onMenuDismiss = { activeMenuFileId = null },
                                    isOfflineMode = state.isOfflineMode,
                                    onClick = {
                                        if (state.selectedIds.isNotEmpty()) viewModel.toggleDocumentSelection(doc.id)
                                        else previewFile = doc
                                    },
                                    onLongClick = { viewModel.toggleDocumentSelection(doc.id) },
                                    onOpenWith = { openWithExternal(doc) },
                                    onDownload = { viewModel.downloadFile(doc) },
                                    onToggleOffline = { viewModel.toggleSaveDocumentOffline(doc) },
                                    onShare = { shareExternalLink(doc, false) },
                                    onCopyLink = { shareExternalLink(doc, true) },
                                    onRename = { renameTarget = doc; renameText = doc.name },
                                    onMove = { moveTargetIds = listOf(doc.id) },
                                    onFavorite = { viewModel.toggleDocumentFavorite(doc.id) },
                                    onDetails = { detailsFile = doc },
                                    onShowInFolder = { onOpenFolderInDrive(doc.folderId) },
                                    onDelete = { viewModel.deleteDocumentsWithUndo(listOf(doc.id)) }
                                )
                            }
                        }
                    }
                    else -> {
                        val grouped: Map<String, List<FileDto>> = remember(state.documents, state.groupBy) {
                            when (state.groupBy) {
                                "type" -> state.documents.groupBy { docSubtypeLabel(it) }
                                "month" -> state.documents.groupBy { docMonthHeader(it.updatedAt ?: it.createdAt) }
                                else -> mapOf("" to state.documents)
                            }
                        }

                        LazyColumn(
                            state = listState,
                            modifier = Modifier.fillMaxSize(),
                            contentPadding = PaddingValues(12.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            grouped.forEach { (header, groupItems) ->
                                if (header.isNotEmpty()) {
                                    val isCollapsed = header in collapsedGroups
                                    stickyHeader(key = "hdr_$header") {
                                        Surface(
                                            color = TvFog,
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .clickable {
                                                    collapsedGroups = if (isCollapsed) collapsedGroups - header
                                                    else collapsedGroups + header
                                                }
                                        ) {
                                            Row(
                                                modifier = Modifier
                                                    .fillMaxWidth()
                                                    .defaultMinSize(minHeight = 48.dp)
                                                    .padding(horizontal = 6.dp, vertical = 6.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.SpaceBetween
                                            ) {
                                                Text("$header (${groupItems.size})", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = TvInk)
                                                Icon(
                                                    if (isCollapsed) Icons.Default.ExpandMore else Icons.Default.ExpandLess,
                                                    contentDescription = null,
                                                    tint = TvSlate
                                                )
                                            }
                                        }
                                    }
                                    if (isCollapsed) return@forEach
                                }

                                items(groupItems, key = { it.id }) { doc ->
                                    DocumentMobileRow(
                                        file = doc,
                                        isSelected = doc.id in state.selectedIds,
                                        isOfflineSaved = doc.id in offlineIds,
                                        thumbUrl = if (doc.subtype == "pdf" || doc.hasThumbnail) viewModel.repo.getThumbnailUrl(doc.id, "sm") else null,
                                        menuExpanded = activeMenuFileId == doc.id,
                                        onMenuOpen = { activeMenuFileId = doc.id },
                                        onMenuDismiss = { activeMenuFileId = null },
                                        isOfflineMode = state.isOfflineMode,
                                        onClick = {
                                            if (state.selectedIds.isNotEmpty()) viewModel.toggleDocumentSelection(doc.id)
                                            else previewFile = doc
                                        },
                                        onLongClick = { viewModel.toggleDocumentSelection(doc.id) },
                                        onOpenWith = { openWithExternal(doc) },
                                        onDownload = { viewModel.downloadFile(doc) },
                                        onToggleOffline = { viewModel.toggleSaveDocumentOffline(doc) },
                                        onShare = { shareExternalLink(doc, false) },
                                        onCopyLink = { shareExternalLink(doc, true) },
                                        onRename = { renameTarget = doc; renameText = doc.name },
                                        onMove = { moveTargetIds = listOf(doc.id) },
                                        onFavorite = { viewModel.toggleDocumentFavorite(doc.id) },
                                        onDetails = { detailsFile = doc },
                                        onShowInFolder = { onOpenFolderInDrive(doc.folderId) },
                                        onDelete = { viewModel.deleteDocumentsWithUndo(listOf(doc.id)) }
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        // Full-Screen Preview Overlay
        previewFile?.let { doc ->
            UnifiedViewerOverlay(
                initialFile = doc,
                items = state.documents,
                repo = viewModel.repo,
                swipeProgress = viewerSwipeProgress,
                onDownload = { viewModel.downloadFile(it) },
                onOpenWith = { openWithExternal(it) },
                onShare = { shareExternalLink(it, false) },
                onToggleFavorite = { viewModel.toggleDocumentFavorite(it.id) },
                onDelete = { viewModel.deleteDocumentsWithUndo(listOf(it.id)) },
                onDismiss = { previewFile = null }
            )
        }
    }

    // Filters Bottom Sheet
    if (showFiltersSheet) {
        ModalBottomSheet(onDismissRequest = { showFiltersSheet = false }) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 20.dp, vertical = 10.dp)
                    .padding(bottom = 28.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Text("Filter Documents", fontSize = 16.sp, fontWeight = FontWeight.Bold, color = TvInk)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = draftDateFrom,
                        onValueChange = { draftDateFrom = it },
                        label = { Text("From (YYYY-MM-DD)") },
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                    OutlinedTextField(
                        value = draftDateTo,
                        onValueChange = { draftDateTo = it },
                        label = { Text("To (YYYY-MM-DD)") },
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = draftMinSize,
                        onValueChange = { draftMinSize = it.filter { ch -> ch.isDigit() } },
                        label = { Text("Min size (bytes)") },
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                    OutlinedTextField(
                        value = draftMaxSize,
                        onValueChange = { draftMaxSize = it.filter { ch -> ch.isDigit() } },
                        label = { Text("Max size (bytes)") },
                        singleLine = true,
                        modifier = Modifier.weight(1f)
                    )
                }
                if (state.availableFolders.isNotEmpty()) {
                    Text("Folder", fontSize = 12.sp, color = TvSlate)
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        item {
                            FilterChip(
                                selected = draftFolderId == null,
                                onClick = { draftFolderId = null },
                                modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                                label = { Text("All") }
                            )
                        }
                        item {
                            FilterChip(
                                selected = draftFolderId == "root",
                                onClick = { draftFolderId = "root" },
                                modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                                label = { Text("My Drive") }
                            )
                        }
                        items(state.availableFolders) { folder ->
                            FilterChip(
                                selected = draftFolderId == folder.id,
                                onClick = { draftFolderId = folder.id },
                                modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                                label = { Text(folder.name) }
                            )
                        }
                    }
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text("Favourites only", fontSize = 14.sp, color = TvInk)
                    Switch(checked = draftFavOnly, onCheckedChange = { draftFavOnly = it })
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                    OutlinedButton(
                        onClick = {
                            showFiltersSheet = false
                            viewModel.clearDocumentsSearchAndFilters()
                        },
                        modifier = Modifier.weight(1f).defaultMinSize(minHeight = 48.dp)
                    ) { Text("Reset") }
                    Button(
                        onClick = {
                            showFiltersSheet = false
                            viewModel.setDocumentsFilters(
                                dateFrom = draftDateFrom,
                                dateTo = draftDateTo,
                                minSize = draftMinSize.toLongOrNull(),
                                maxSize = draftMaxSize.toLongOrNull(),
                                folderId = draftFolderId,
                                favouritesOnly = draftFavOnly
                            )
                        },
                        modifier = Modifier.weight(1f).defaultMinSize(minHeight = 48.dp)
                    ) { Text("Apply") }
                }
            }
        }
    }

    // Rename Dialog
    renameTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { renameTarget = null },
            title = { Text("Rename Document") },
            text = {
                OutlinedTextField(
                    value = renameText,
                    onValueChange = { renameText = it },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        viewModel.renameDocument(target.id, renameText)
                        renameTarget = null
                    },
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                ) { Text("Save") }
            },
            dismissButton = {
                TextButton(
                    onClick = { renameTarget = null },
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                ) { Text("Cancel") }
            }
        )
    }

    // Move Dialog
    moveTargetIds?.let { ids ->
        AlertDialog(
            onDismissRequest = { moveTargetIds = null },
            title = { Text("Move to Folder") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    TextButton(
                        onClick = {
                            viewModel.moveDocuments(ids, null)
                            moveTargetIds = null
                        },
                        modifier = Modifier.fillMaxWidth().defaultMinSize(minHeight = 48.dp)
                    ) { Text("My Drive (Root)") }
                    state.availableFolders.forEach { folder ->
                        TextButton(
                            onClick = {
                                viewModel.moveDocuments(ids, folder.id)
                                moveTargetIds = null
                            },
                            modifier = Modifier.fillMaxWidth().defaultMinSize(minHeight = 48.dp)
                        ) { Text(folder.name) }
                    }
                }
            },
            confirmButton = {
                TextButton(
                    onClick = { moveTargetIds = null },
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                ) { Text("Cancel") }
            }
        )
    }

    // Share Link Dialog
    shareLinkUrl?.let { url ->
        AlertDialog(
            onDismissRequest = { shareLinkUrl = null },
            title = { Text("Share Link Ready") },
            text = { Text("Copied to clipboard:\n$url", fontSize = 12.sp, color = TvSlate) },
            confirmButton = {
                TextButton(
                    onClick = { shareLinkUrl = null },
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                ) { Text("Done") }
            }
        )
    }

    // Details Sheet
    detailsFile?.let { doc ->
        ModalBottomSheet(onDismissRequest = { detailsFile = null }) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 20.dp, vertical = 12.dp)
                    .padding(bottom = 28.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Text(doc.name, fontSize = 16.sp, fontWeight = FontWeight.Bold, color = TvInk)
                Text("Type: ${docSubtypeLabel(doc)} (${doc.mimeType})", fontSize = 13.sp, color = TvSlate)
                Text("Size: ${formatBytes(doc.size)}", fontSize = 13.sp, color = TvSlate)
                Text("Location: ${doc.folderPath ?: "My Drive"}", fontSize = 13.sp, color = TvSlate)
                Text("Created: ${formatDateShort(doc.createdAt)}", fontSize = 13.sp, color = TvSlate)
                Text("Modified: ${formatDateShort(doc.updatedAt ?: doc.createdAt)}", fontSize = 13.sp, color = TvSlate)
                Text("Storage: Stored in ${doc.partsCount ?: 1} part(s) • Source: ${doc.source}", fontSize = 13.sp, color = TvSlate)
                Text("Share status: ${if (doc.isShared) "Shared via link" else "Private"}", fontSize = 13.sp, color = TvSlate)
                doc.sha256?.let {
                    Text("SHA-256: ${it.take(28)}...", fontSize = 12.sp, color = TvSlate)
                }
                TextButton(
                    onClick = {
                        val payload = """{"file_id":"${doc.id}","name":"${doc.name}","mime":"${doc.mimeType}","category":"${doc.category}","subtype":"${doc.subtype}"}"""
                        android.util.Log.i("TeleVaultCategory", "Report wrong category: $payload")
                        clipboard.setText(AnnotatedString(payload))
                        reportedCategoryId = doc.id
                    },
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                ) {
                    Text(if (reportedCategoryId == doc.id) "Diagnostic copied" else "Report wrong category")
                }
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun DocumentMobileRow(
    file: FileDto,
    isSelected: Boolean,
    isOfflineSaved: Boolean,
    thumbUrl: String?,
    menuExpanded: Boolean,
    onMenuOpen: () -> Unit,
    onMenuDismiss: () -> Unit,
    isOfflineMode: Boolean,
    onClick: () -> Unit,
    onLongClick: () -> Unit,
    onOpenWith: () -> Unit,
    onDownload: () -> Unit,
    onToggleOffline: () -> Unit,
    onShare: () -> Unit,
    onCopyLink: () -> Unit,
    onRename: () -> Unit,
    onMove: () -> Unit,
    onFavorite: () -> Unit,
    onDetails: () -> Unit,
    onShowInFolder: () -> Unit,
    onDelete: () -> Unit
) {
    Surface(
        shape = RoundedCornerShape(10.dp),
        color = if (isSelected) MaterialTheme.colorScheme.primaryContainer else TvSheet,
        border = CardDefaults.outlinedCardBorder(),
        modifier = Modifier
            .fillMaxWidth()
            .defaultMinSize(minHeight = 64.dp)
            .combinedClickable(onClick = onClick, onLongClick = onLongClick)
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .size(44.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .background(TvFog),
                contentAlignment = Alignment.Center
            ) {
                if (thumbUrl != null) {
                    AsyncImage(
                        model = thumbUrl,
                        contentDescription = file.name,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize()
                    )
                } else {
                    Icon(docIconFor(file), contentDescription = file.name, tint = TvSlate)
                }
            }

            Spacer(Modifier.width(12.dp))

            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = middleTruncateDoc(file.name, 34),
                    fontSize = 14.sp,
                    fontWeight = FontWeight.Medium,
                    color = TvInk,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Text(
                    text = "${docSubtypeLabel(file)} • ${formatBytes(file.size)} • ${formatDateShort(file.updatedAt ?: file.createdAt)}",
                    fontSize = 11.sp,
                    color = TvSlate,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Text(
                        text = file.folderPath ?: "My Drive",
                        fontSize = 11.sp,
                        color = TvSlate,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false)
                    )
                    if (isOfflineSaved) {
                        Icon(
                            Icons.Default.OfflinePin,
                            contentDescription = "Saved offline",
                            tint = TvEmerald,
                            modifier = Modifier.size(13.dp)
                        )
                    }
                    if (file.isShared) {
                        Icon(Icons.Default.Link, contentDescription = "Shared", tint = TvSlate, modifier = Modifier.size(13.dp))
                    }
                    if (file.source == "imported") {
                        Text("Imported", fontSize = 10.sp, color = TvSlate)
                    }
                }
            }

            IconButton(
                onClick = onFavorite,
                enabled = !isOfflineMode,
                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
            ) {
                Icon(
                    if (file.isFavorite) Icons.Default.Star else Icons.Default.StarOutline,
                    contentDescription = if (file.isFavorite) "Remove favorite" else "Favorite",
                    tint = if (file.isFavorite) TvMarigold else TvSlate
                )
            }

            Box {
                IconButton(
                    onClick = onMenuOpen,
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                ) {
                    Icon(Icons.Default.MoreVert, contentDescription = "Actions for ${file.name}", tint = TvSlate)
                }
                DocumentOverflowMenu(
                    expanded = menuExpanded,
                    isOfflineSaved = isOfflineSaved,
                    isOfflineMode = isOfflineMode,
                    isFavorite = file.isFavorite,
                    onDismiss = onMenuDismiss,
                    onOpen = onClick,
                    onOpenWith = onOpenWith,
                    onDownload = onDownload,
                    onToggleOffline = onToggleOffline,
                    onShare = onShare,
                    onCopyLink = onCopyLink,
                    onRename = onRename,
                    onMove = onMove,
                    onFavorite = onFavorite,
                    onDetails = onDetails,
                    onShowInFolder = onShowInFolder,
                    onDelete = onDelete
                )
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun DocumentMobileGridCard(
    file: FileDto,
    isSelected: Boolean,
    isOfflineSaved: Boolean,
    thumbUrl: String?,
    menuExpanded: Boolean,
    onMenuOpen: () -> Unit,
    onMenuDismiss: () -> Unit,
    isOfflineMode: Boolean,
    onClick: () -> Unit,
    onLongClick: () -> Unit,
    onOpenWith: () -> Unit,
    onDownload: () -> Unit,
    onToggleOffline: () -> Unit,
    onShare: () -> Unit,
    onCopyLink: () -> Unit,
    onRename: () -> Unit,
    onMove: () -> Unit,
    onFavorite: () -> Unit,
    onDetails: () -> Unit,
    onShowInFolder: () -> Unit,
    onDelete: () -> Unit
) {
    Surface(
        shape = RoundedCornerShape(10.dp),
        color = if (isSelected) MaterialTheme.colorScheme.primaryContainer else TvSheet,
        border = CardDefaults.outlinedCardBorder(),
        modifier = Modifier
            .fillMaxWidth()
            .combinedClickable(onClick = onClick, onLongClick = onLongClick)
    ) {
        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(92.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .background(TvFog),
                contentAlignment = Alignment.Center
            ) {
                if (thumbUrl != null) {
                    AsyncImage(
                        model = thumbUrl,
                        contentDescription = file.name,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize()
                    )
                } else {
                    Icon(docIconFor(file), contentDescription = file.name, tint = TvSlate, modifier = Modifier.size(34.dp))
                }
                if (isOfflineSaved) {
                    Icon(
                        Icons.Default.OfflinePin,
                        contentDescription = "Saved offline",
                        tint = TvEmerald,
                        modifier = Modifier.align(Alignment.TopEnd).padding(6.dp).size(18.dp)
                    )
                }
            }
            Text(
                text = middleTruncateDoc(file.name, 26),
                fontSize = 13.sp,
                fontWeight = FontWeight.Medium,
                color = TvInk,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Text("${docSubtypeLabel(file)} • ${formatBytes(file.size)}", fontSize = 11.sp, color = TvSlate)
                Box {
                    IconButton(
                        onClick = onMenuOpen,
                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    ) {
                        Icon(Icons.Default.MoreVert, contentDescription = "Actions", tint = TvSlate)
                    }
                    DocumentOverflowMenu(
                        expanded = menuExpanded,
                        isOfflineSaved = isOfflineSaved,
                        isOfflineMode = isOfflineMode,
                        isFavorite = file.isFavorite,
                        onDismiss = onMenuDismiss,
                        onOpen = onClick,
                        onOpenWith = onOpenWith,
                        onDownload = onDownload,
                        onToggleOffline = onToggleOffline,
                        onShare = onShare,
                        onCopyLink = onCopyLink,
                        onRename = onRename,
                        onMove = onMove,
                        onFavorite = onFavorite,
                        onDetails = onDetails,
                        onShowInFolder = onShowInFolder,
                        onDelete = onDelete
                    )
                }
            }
        }
    }
}

@Composable
private fun DocumentOverflowMenu(
    expanded: Boolean,
    isOfflineSaved: Boolean,
    isOfflineMode: Boolean,
    isFavorite: Boolean,
    onDismiss: () -> Unit,
    onOpen: () -> Unit,
    onOpenWith: () -> Unit,
    onDownload: () -> Unit,
    onToggleOffline: () -> Unit,
    onShare: () -> Unit,
    onCopyLink: () -> Unit,
    onRename: () -> Unit,
    onMove: () -> Unit,
    onFavorite: () -> Unit,
    onDetails: () -> Unit,
    onShowInFolder: () -> Unit,
    onDelete: () -> Unit
) {
    DropdownMenu(expanded = expanded, onDismissRequest = onDismiss) {
        DropdownMenuItem(text = { Text("Open") }, leadingIcon = { Icon(Icons.Default.Visibility, null) }, onClick = { onDismiss(); onOpen() })
        DropdownMenuItem(text = { Text("Open with...") }, leadingIcon = { Icon(Icons.Default.OpenInNew, null) }, onClick = { onDismiss(); onOpenWith() })
        DropdownMenuItem(text = { Text("Download to device") }, leadingIcon = { Icon(Icons.Default.Download, null) }, enabled = !isOfflineMode, onClick = { onDismiss(); onDownload() })
        DropdownMenuItem(
            text = { Text(if (isOfflineSaved) "Remove offline copy" else "Save for offline") },
            leadingIcon = { Icon(if (isOfflineSaved) Icons.Default.OfflinePin else Icons.Default.DownloadForOffline, null) },
            onClick = { onDismiss(); onToggleOffline() }
        )
        DropdownMenuItem(text = { Text("Share link") }, leadingIcon = { Icon(Icons.Default.Share, null) }, enabled = !isOfflineMode, onClick = { onDismiss(); onShare() })
        DropdownMenuItem(text = { Text("Copy link") }, leadingIcon = { Icon(Icons.Default.Link, null) }, enabled = !isOfflineMode, onClick = { onDismiss(); onCopyLink() })
        DropdownMenuItem(text = { Text("Rename") }, leadingIcon = { Icon(Icons.Default.Edit, null) }, enabled = !isOfflineMode, onClick = { onDismiss(); onRename() })
        DropdownMenuItem(text = { Text("Move to...") }, leadingIcon = { Icon(Icons.Default.DriveFileMove, null) }, enabled = !isOfflineMode, onClick = { onDismiss(); onMove() })
        DropdownMenuItem(
            text = { Text(if (isFavorite) "Remove favorite" else "Favorite") },
            leadingIcon = { Icon(Icons.Default.Star, null) },
            enabled = !isOfflineMode,
            onClick = { onDismiss(); onFavorite() }
        )
        DropdownMenuItem(text = { Text("Details") }, leadingIcon = { Icon(Icons.Default.Info, null) }, onClick = { onDismiss(); onDetails() })
        DropdownMenuItem(text = { Text("Show in folder") }, leadingIcon = { Icon(Icons.Default.FolderOpen, null) }, onClick = { onDismiss(); onShowInFolder() })
        DropdownMenuItem(text = { Text("Delete", color = TvFault) }, leadingIcon = { Icon(Icons.Default.Delete, null, tint = TvFault) }, enabled = !isOfflineMode, onClick = { onDismiss(); onDelete() })
    }
}

private fun docIconFor(file: FileDto): ImageVector = when (file.subtype.lowercase()) {
    "pdf" -> Icons.Default.PictureAsPdf
    "word", "text", "ebook" -> Icons.Default.Description
    "excel" -> Icons.Default.TableChart
    "powerpoint" -> Icons.Default.Slideshow
    "code" -> Icons.Default.Code
    "archive", "apk" -> Icons.Default.FolderZip
    "audio", "voice_note" -> Icons.Default.AudioFile
    else -> Icons.AutoMirrored.Filled.InsertDriveFile
}

private fun docSubtypeLabel(file: FileDto): String = when (file.subtype.lowercase()) {
    "pdf" -> "PDF"
    "word" -> "Word"
    "excel" -> "Excel"
    "powerpoint" -> "PowerPoint"
    "text" -> "Text"
    "code" -> "Code"
    "ebook" -> "Ebook"
    "archive" -> "Archive"
    "apk" -> "APK"
    "audio" -> "Audio"
    "voice_note" -> "Voice note"
    else -> if (file.category == "audio") "Audio" else if (file.category == "archive") "Archive" else "Document"
}

private fun middleTruncateDoc(name: String, maxLen: Int): String {
    if (name.length <= maxLen) return name
    val keep = (maxLen - 3) / 2
    return "${name.take(keep)}...${name.takeLast(keep)}"
}

private fun docMonthHeader(iso: String?): String {
    if (iso.isNullOrBlank()) return "Unknown date"
    return if (iso.length >= 7) iso.take(7) else iso
}
