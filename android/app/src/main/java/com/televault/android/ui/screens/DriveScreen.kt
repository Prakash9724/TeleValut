package com.televault.android.ui.screens

import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.activity.compose.PredictiveBackHandler
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.InsertDriveFile
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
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
import coil.compose.AsyncImage
import com.televault.android.data.remote.model.FileDto
import com.televault.android.data.remote.model.FolderDto
import com.televault.android.ui.theme.*
import com.televault.android.ui.viewer.UnifiedViewerOverlay
import com.televault.android.ui.viewmodel.FolderListingState
import com.televault.android.ui.viewmodel.MainViewModel
import kotlinx.coroutines.CancellationException

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DriveScreen(
    viewModel: MainViewModel,
    folderId: String?,
    onOpenFolder: (String) -> Unit,
    onNavigateUp: () -> Unit,
    onBreadcrumbClick: (String?) -> Unit,
    onOverlayBlockingBackChanged: (Boolean) -> Unit
) {
    val driveState by viewModel.driveState.collectAsState()
    val folderListings by viewModel.folderListings.collectAsState()
    val baseFolderKey = folderId?.takeIf { it.isNotBlank() } ?: "root"
    val activeCatKey = driveState.categoryFilter?.takeIf { it.isNotBlank() } ?: "all"
    val folderKey = "$baseFolderKey::$activeCatKey"
    val listing = folderListings[folderKey] ?: FolderListingState(folderId = folderId, isLoading = true)

    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val focusManager = LocalFocusManager.current

    val listState = rememberSaveable(folderKey, saver = LazyListState.Saver) { LazyListState() }

    var showCreateFolder by remember { mutableStateOf(false) }
    var newFolderName by remember { mutableStateOf("") }
    var shareLinkUrl by remember { mutableStateOf<String?>(null) }
    var activeMenuFileId by remember { mutableStateOf<String?>(null) }
    var detailsFile by remember { mutableStateOf<FileDto?>(null) }
    var previewFile by remember { mutableStateOf<FileDto?>(null) }
    var viewerSwipeProgress by remember { mutableFloatStateOf(0f) }

    LaunchedEffect(folderId, driveState.categoryFilter) {
        viewModel.loadFolder(folderId)
    }

    val isSearchOrFilterMode = driveState.searchQuery.isNotBlank() || driveState.showFavoritesOnly
    val hasDialogOverlay = showCreateFolder || shareLinkUrl != null || activeMenuFileId != null
    val hasViewer = !hasDialogOverlay && previewFile != null
    val hasSelection = !hasDialogOverlay && !hasViewer && driveState.selectedIds.isNotEmpty()
    val hasDetails = !hasDialogOverlay && !hasViewer && !hasSelection && detailsFile != null
    val hasSearchOrFilter = !hasDialogOverlay && !hasViewer && !hasSelection && !hasDetails &&
        (isSearchOrFilterMode || driveState.categoryFilter != null)

    LaunchedEffect(hasDialogOverlay, hasViewer, hasSelection, hasDetails, hasSearchOrFilter) {
        onOverlayBlockingBackChanged(
            hasDialogOverlay || hasViewer || hasSelection || hasDetails || hasSearchOrFilter
        )
    }

    // (a) Topmost popup menu / overlay
    BackHandler(enabled = activeMenuFileId != null) {
        activeMenuFileId = null
    }
    BackHandler(enabled = showCreateFolder) {
        showCreateFolder = false
    }
    BackHandler(enabled = shareLinkUrl != null) {
        shareLinkUrl = null
    }

    // (b) Predictive back on full-screen viewer overlay
    PredictiveBackHandler(enabled = hasViewer) { progress ->
        try {
            progress.collect { backEvent ->
                viewerSwipeProgress = backEvent.progress
            }
            viewerSwipeProgress = 0f
            previewFile = null
        } catch (_: CancellationException) {
            viewerSwipeProgress = 0f
        }
    }

    // (c) Exit selection mode
    BackHandler(enabled = hasSelection) {
        viewModel.clearDriveSelection()
    }

    // (d) Close details panel, then search / filters
    BackHandler(enabled = hasDetails) {
        detailsFile = null
    }
    BackHandler(enabled = hasSearchOrFilter) {
        focusManager.clearFocus()
        viewModel.clearSearchAndFilters()
    }

    val filePicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (uri != null) {
            viewModel.uploadSelectedDocument(uri, folderId)
        }
    }

    val displayedFolders = if (isSearchOrFilterMode) driveState.searchFolders else listing.folders
    val displayedFiles = if (isSearchOrFilterMode) driveState.searchFiles else listing.files
    val isLoading = if (isSearchOrFilterMode) driveState.isSearchLoading else listing.isLoading
    val errorMsg = if (isSearchOrFilterMode) driveState.searchError else listing.error

    Box(modifier = Modifier.fillMaxSize()) {
        Scaffold(
            containerColor = TvFog,
            contentWindowInsets = WindowInsets(0, 0, 0, 0),
            floatingActionButton = {
                FloatingActionButton(
                    onClick = { filePicker.launch(arrayOf("*/*")) },
                    containerColor = MaterialTheme.colorScheme.primary,
                    contentColor = MaterialTheme.colorScheme.onPrimary
                ) {
                    Icon(Icons.Default.UploadFile, contentDescription = "Upload file to vault")
                }
            }
        ) { padding ->
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding)
            ) {
                Surface(color = TvSheet, tonalElevation = 0.dp) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 12.dp, vertical = 10.dp)
                    ) {
                        if (driveState.selectedIds.isNotEmpty()) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    IconButton(
                                        onClick = viewModel::clearDriveSelection,
                                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    ) {
                                        Icon(Icons.Default.Close, contentDescription = "Clear selection", tint = TvInk)
                                    }
                                    Text(
                                        "${driveState.selectedIds.size} selected",
                                        fontSize = 16.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        color = TvInk
                                    )
                                }
                                IconButton(
                                    onClick = {
                                        val selectedSet = driveState.selectedIds.toSet()
                                        displayedFiles.filter { it.id in selectedSet }
                                            .forEach { viewModel.deleteFile(it.id) }
                                        displayedFolders.filter { it.id in selectedSet }
                                            .forEach { viewModel.deleteFolder(it.id) }
                                    },
                                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                ) {
                                    Icon(Icons.Default.Delete, contentDescription = "Delete selected items", tint = TvFault)
                                }
                            }
                        } else {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                                    if (!folderId.isNullOrBlank()) {
                                        IconButton(
                                            onClick = onNavigateUp,
                                            modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                        ) {
                                            Icon(
                                                Icons.AutoMirrored.Filled.ArrowBack,
                                                contentDescription = "Go up one folder",
                                                tint = TvInk
                                            )
                                        }
                                    }
                                    Text(
                                        text = if (driveState.showFavoritesOnly) "Starred"
                                        else listing.breadcrumbs.lastOrNull()?.name ?: "My Drive",
                                        fontSize = 18.sp,
                                        fontWeight = FontWeight.Bold,
                                        color = TvInk,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.padding(start = 4.dp).semantics { heading() }
                                    )
                                }
                                Row {
                                    IconButton(
                                        onClick = { viewModel.toggleFavoritesFilter() },
                                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    ) {
                                        Icon(
                                            imageVector = if (driveState.showFavoritesOnly) Icons.Default.Star else Icons.Default.StarOutline,
                                            contentDescription = "Toggle starred filter",
                                            tint = if (driveState.showFavoritesOnly) TvMarigold else TvSlate
                                        )
                                    }
                                    IconButton(
                                        onClick = { showCreateFolder = true },
                                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    ) {
                                        Icon(Icons.Default.CreateNewFolder, contentDescription = "Create new folder", tint = TvInk)
                                    }
                                    IconButton(
                                        onClick = { viewModel.loadFolder(folderId, forceRefresh = true) },
                                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    ) {
                                        Icon(Icons.Default.Refresh, contentDescription = "Refresh drive", tint = TvSlate)
                                    }
                                }
                            }
                        }

                        OutlinedTextField(
                            value = driveState.searchQuery,
                            onValueChange = viewModel::searchDrive,
                            placeholder = { Text("Search files & folders...", fontSize = 13.sp) },
                            leadingIcon = {
                                Icon(Icons.Default.Search, contentDescription = null, modifier = Modifier.size(18.dp))
                            },
                            trailingIcon = {
                                if (driveState.searchQuery.isNotEmpty()) {
                                    IconButton(
                                        onClick = {
                                            focusManager.clearFocus()
                                            viewModel.searchDrive("")
                                        },
                                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    ) {
                                        Icon(Icons.Default.Close, contentDescription = "Clear search", modifier = Modifier.size(18.dp))
                                    }
                                }
                            },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
                            shape = RoundedCornerShape(10.dp)
                        )

                        if (!driveState.showFavoritesOnly) {
                            val counts = driveState.categoryCounts?.counts
                            val driveCats = listOf(
                                null to ("All" to driveState.categoryCounts?.total),
                                "photo" to ("Photos" to counts?.get("photo")),
                                "video" to ("Videos" to counts?.get("video")),
                                "document" to ("Docs" to counts?.get("document")),
                                "audio" to ("Audio" to counts?.get("audio")),
                                "archive" to ("Archives" to counts?.get("archive")),
                                "other" to ("Other" to counts?.get("other"))
                            )
                            LazyRow(
                                modifier = Modifier.padding(top = 4.dp),
                                horizontalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                items(driveCats) { (catKey, labelAndCount) ->
                                    val (baseLabel, countVal) = labelAndCount
                                    val label = if (countVal != null) "$baseLabel ($countVal)" else baseLabel
                                    FilterChip(
                                        selected = driveState.categoryFilter == catKey,
                                        onClick = { viewModel.setDriveCategoryFilter(catKey, folderId) },
                                        modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                                        label = { Text(label) }
                                    )
                                }
                            }
                        }

                        if (!isSearchOrFilterMode) {
                            LazyRow(
                                modifier = Modifier.padding(top = 4.dp),
                                horizontalArrangement = Arrangement.spacedBy(2.dp)
                            ) {
                                items(listing.breadcrumbs) { crumb ->
                                    TextButton(
                                        onClick = { onBreadcrumbClick(crumb.id) },
                                        modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp)
                                    ) {
                                        Text(
                                            text = "${crumb.name} /",
                                            fontSize = 12.sp,
                                            color = if (crumb.id == folderId) TvInk else TvSlate,
                                            fontWeight = if (crumb.id == folderId) FontWeight.SemiBold else FontWeight.Normal
                                        )
                                    }
                                }
                            }
                        }
                    }
                }

                driveState.uploadProgress?.let { progress ->
                    LinearProgressIndicator(
                        progress = { progress },
                        modifier = Modifier.fillMaxWidth(),
                        color = TvInk
                    )
                }

                driveState.statusMessage?.let { msg ->
                    Surface(
                        color = MaterialTheme.colorScheme.primary,
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 48.dp)
                            .clickable(onClick = viewModel::clearDriveStatus)
                    ) {
                        Text(
                            text = msg,
                            color = MaterialTheme.colorScheme.onPrimary,
                            fontSize = 12.sp,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp)
                        )
                    }
                }

                when {
                    isLoading && displayedFolders.isEmpty() && displayedFiles.isEmpty() -> {
                        Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                            CircularProgressIndicator(color = TvInk)
                        }
                    }
                    errorMsg != null && displayedFolders.isEmpty() && displayedFiles.isEmpty() -> {
                        Box(modifier = Modifier.fillMaxSize().padding(32.dp), contentAlignment = Alignment.Center) {
                            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                Icon(Icons.Default.ErrorOutline, contentDescription = null, tint = TvFault, modifier = Modifier.size(44.dp))
                                Text(errorMsg, color = TvSlate, fontSize = 13.sp)
                                Button(
                                    onClick = {
                                        if (isSearchOrFilterMode) viewModel.searchDrive(driveState.searchQuery)
                                        else viewModel.loadFolder(folderId, forceRefresh = true)
                                    },
                                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                                ) {
                                    Text("Retry")
                                }
                            }
                        }
                    }
                    displayedFolders.isEmpty() && displayedFiles.isEmpty() -> {
                        Box(modifier = Modifier.fillMaxSize().padding(32.dp), contentAlignment = Alignment.Center) {
                            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                Icon(Icons.Default.FolderOpen, contentDescription = null, tint = TvSlate, modifier = Modifier.size(48.dp))
                                Spacer(Modifier.height(8.dp))
                                Text(
                                    text = if (driveState.searchQuery.isNotBlank()) "No matching results"
                                    else if (driveState.showFavoritesOnly) "No starred items yet"
                                    else "No items in this folder",
                                    color = TvSlate,
                                    fontSize = 14.sp
                                )
                            }
                        }
                    }
                    else -> {
                        LazyColumn(
                            state = listState,
                            modifier = Modifier.fillMaxSize(),
                            contentPadding = PaddingValues(12.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            items(displayedFolders, key = { "folder_${it.id}" }) { folder ->
                                FolderRow(
                                    folder = folder,
                                    isSelected = folder.id in driveState.selectedIds,
                                    onClick = {
                                        if (driveState.selectedIds.isNotEmpty()) {
                                            viewModel.toggleDriveSelection(folder.id)
                                        } else {
                                            onOpenFolder(folder.id)
                                        }
                                    },
                                    onLongClick = { viewModel.toggleDriveSelection(folder.id) },
                                    onFavorite = { viewModel.toggleFolderFavorite(folder.id) },
                                    onDelete = { viewModel.deleteFolder(folder.id) }
                                )
                            }

                            items(displayedFiles, key = { "file_${it.id}" }) { file ->
                                FileRow(
                                    file = file,
                                    isSelected = file.id in driveState.selectedIds,
                                    menuExpanded = activeMenuFileId == file.id,
                                    onMenuOpen = { activeMenuFileId = file.id },
                                    onMenuDismiss = { activeMenuFileId = null },
                                    thumbUrl = if (file.hasThumbnail) viewModel.repo.getThumbnailUrl(file.id) else null,
                                    onClick = {
                                        if (driveState.selectedIds.isNotEmpty()) {
                                            viewModel.toggleDriveSelection(file.id)
                                        } else {
                                            previewFile = file
                                        }
                                    },
                                    onLongClick = { viewModel.toggleDriveSelection(file.id) },
                                    onFavorite = { viewModel.toggleFileFavorite(file.id) },
                                    onDetails = { detailsFile = file },
                                    onDownload = { viewModel.downloadFile(file) },
                                    onShare = {
                                        viewModel.shareFile(file) { shareUrl ->
                                            shareLinkUrl = shareUrl
                                            clipboard.setText(AnnotatedString(shareUrl))
                                        }
                                    },
                                    onDelete = { viewModel.deleteFile(file.id) }
                                )
                            }
                        }
                    }
                }
            }
        }

        // Full-screen Viewer Overlay with Predictive Back gesture preview
        previewFile?.let { file ->
            UnifiedViewerOverlay(
                initialFile = file,
                items = displayedFiles,
                repo = viewModel.repo,
                swipeProgress = viewerSwipeProgress,
                onDownload = { viewModel.downloadFile(it) },
                onSaveToGallery = { viewModel.saveImageToGallery(it) },
                onOpenWith = { doc ->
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
                },
                onShare = { item ->
                    viewModel.shareFile(item) { shareUrl ->
                        shareLinkUrl = shareUrl
                        clipboard.setText(AnnotatedString(shareUrl))
                    }
                },
                onToggleFavorite = { viewModel.toggleFileFavorite(it.id) },
                onDelete = { viewModel.deleteFile(it.id) },
                onDismiss = { previewFile = null }
            )
        }
    }

    if (showCreateFolder) {
        AlertDialog(
            onDismissRequest = { showCreateFolder = false },
            title = { Text("New Folder") },
            text = {
                OutlinedTextField(
                    value = newFolderName,
                    onValueChange = { newFolderName = it },
                    label = { Text("Folder name") },
                    singleLine = true
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        viewModel.createFolder(newFolderName, folderId)
                        newFolderName = ""
                        showCreateFolder = false
                    },
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                ) {
                    Text("Create")
                }
            },
            dismissButton = {
                TextButton(
                    onClick = { showCreateFolder = false },
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                ) { Text("Cancel") }
            }
        )
    }

    shareLinkUrl?.let { url ->
        AlertDialog(
            onDismissRequest = { shareLinkUrl = null },
            title = { Text("Share Link Created") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Copied to clipboard:", fontSize = 12.sp, color = TvSlate)
                    Text(url, fontSize = 12.sp, color = TvInk)
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val sendIntent = Intent(Intent.ACTION_SEND).apply {
                            type = "text/plain"
                            putExtra(Intent.EXTRA_TEXT, url)
                        }
                        context.startActivity(Intent.createChooser(sendIntent, "Share TeleVault link"))
                        shareLinkUrl = null
                    },
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                ) { Text("Send via App") }
            },
            dismissButton = {
                TextButton(
                    onClick = { shareLinkUrl = null },
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                ) { Text("Close") }
            }
        )
    }

    detailsFile?.let { file ->
        ModalBottomSheet(onDismissRequest = { detailsFile = null }) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 20.dp, vertical = 12.dp)
                    .padding(bottom = 24.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Text(file.name, fontSize = 16.sp, fontWeight = FontWeight.Bold, color = TvInk)
                Text("Size: ${formatBytes(file.size)}", fontSize = 13.sp, color = TvSlate)
                Text("Type: ${file.mimeType}", fontSize = 13.sp, color = TvSlate)
                Text(
                    "Category: ${file.category}" +
                        if (file.subtype != file.category && file.subtype != "other") " (${file.subtype})" else "",
                    fontSize = 13.sp,
                    color = TvSlate
                )
                Text("Created: ${formatDateShort(file.createdAt)}", fontSize = 13.sp, color = TvSlate)
                file.sha256?.let {
                    Text("SHA-256: ${it.take(24)}...", fontSize = 12.sp, color = TvSlate)
                }
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun FolderRow(
    folder: FolderDto,
    isSelected: Boolean,
    onClick: () -> Unit,
    onLongClick: () -> Unit,
    onFavorite: () -> Unit,
    onDelete: () -> Unit
) {
    Surface(
        shape = RoundedCornerShape(10.dp),
        color = if (isSelected) MaterialTheme.colorScheme.primaryContainer else TvSheet,
        border = CardDefaults.outlinedCardBorder(),
        modifier = Modifier
            .fillMaxWidth()
            .defaultMinSize(minHeight = 56.dp)
            .combinedClickable(onClick = onClick, onLongClick = onLongClick)
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(Icons.Default.Folder, contentDescription = null, tint = TvInk, modifier = Modifier.size(28.dp))
            Spacer(Modifier.width(12.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(folder.name, fontSize = 14.sp, fontWeight = FontWeight.Medium, color = TvInk, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text("${folder.subfoldersCount} folders • ${folder.filesCount} files", fontSize = 11.sp, color = TvSlate)
            }
            IconButton(
                onClick = onFavorite,
                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
            ) {
                Icon(
                    if (folder.isFavorite) Icons.Default.Star else Icons.Default.StarOutline,
                    contentDescription = if (folder.isFavorite) "Remove folder from favorites" else "Add folder to favorites",
                    tint = if (folder.isFavorite) TvMarigold else TvSlate
                )
            }
            IconButton(
                onClick = onDelete,
                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
            ) {
                Icon(Icons.Default.DeleteOutline, contentDescription = "Delete folder", tint = TvSlate)
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun FileRow(
    file: FileDto,
    isSelected: Boolean,
    menuExpanded: Boolean,
    onMenuOpen: () -> Unit,
    onMenuDismiss: () -> Unit,
    thumbUrl: String?,
    onClick: () -> Unit,
    onLongClick: () -> Unit,
    onFavorite: () -> Unit,
    onDetails: () -> Unit,
    onDownload: () -> Unit,
    onShare: () -> Unit,
    onDelete: () -> Unit
) {
    Surface(
        shape = RoundedCornerShape(10.dp),
        color = if (isSelected) MaterialTheme.colorScheme.primaryContainer else TvSheet,
        border = CardDefaults.outlinedCardBorder(),
        modifier = Modifier
            .fillMaxWidth()
            .defaultMinSize(minHeight = 56.dp)
            .combinedClickable(onClick = onClick, onLongClick = onLongClick)
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .size(40.dp)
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
                    Icon(
                        imageVector = when (file.category) {
                            "video" -> Icons.Default.VideoFile
                            "photo" -> Icons.Default.Image
                            "audio" -> Icons.Default.AudioFile
                            "archive" -> Icons.Default.FolderZip
                            else -> if (file.mimeType.startsWith("video/")) Icons.Default.VideoFile else Icons.AutoMirrored.Filled.InsertDriveFile
                        },
                        contentDescription = file.name,
                        tint = TvSlate
                    )
                }
            }
            Spacer(Modifier.width(12.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(file.name, fontSize = 14.sp, fontWeight = FontWeight.Medium, color = TvInk, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text("${formatBytes(file.size)} • ${formatDateShort(file.createdAt)}", fontSize = 11.sp, color = TvSlate)
            }
            IconButton(
                onClick = onFavorite,
                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
            ) {
                Icon(
                    if (file.isFavorite) Icons.Default.Star else Icons.Default.StarOutline,
                    contentDescription = if (file.isFavorite) "Remove from favorites" else "Add to favorites",
                    tint = if (file.isFavorite) TvMarigold else TvSlate
                )
            }
            Box {
                IconButton(
                    onClick = onMenuOpen,
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                ) {
                    Icon(Icons.Default.MoreVert, contentDescription = "More actions for ${file.name}", tint = TvSlate)
                }
                DropdownMenu(expanded = menuExpanded, onDismissRequest = onMenuDismiss) {
                    DropdownMenuItem(
                        text = { Text("Details") },
                        leadingIcon = { Icon(Icons.Default.Info, null) },
                        onClick = { onMenuDismiss(); onDetails() }
                    )
                    DropdownMenuItem(
                        text = { Text("Download") },
                        leadingIcon = { Icon(Icons.Default.Download, null) },
                        onClick = { onMenuDismiss(); onDownload() }
                    )
                    DropdownMenuItem(
                        text = { Text("Share link") },
                        leadingIcon = { Icon(Icons.Default.Share, null) },
                        onClick = { onMenuDismiss(); onShare() }
                    )
                    DropdownMenuItem(
                        text = { Text("Move to Trash", color = TvFault) },
                        leadingIcon = { Icon(Icons.Default.Delete, null, tint = TvFault) },
                        onClick = { onMenuDismiss(); onDelete() }
                    )
                }
            }
        }
    }
}

@Composable
fun FileViewerOverlay(
    file: FileDto,
    streamUrl: String,
    swipeProgress: Float,
    onDownload: () -> Unit,
    onDetails: (() -> Unit)? = null,
    onDismiss: () -> Unit
) {
    val reducedMotion = rememberReducedMotion()
    val effectiveProgress = if (reducedMotion) 0f else swipeProgress.coerceIn(0f, 1f)
    val scale = 1f - (0.14f * effectiveProgress)
    val contentAlpha = 1f - (0.35f * effectiveProgress)

    Surface(
        modifier = Modifier
            .fillMaxSize()
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
                translationX = effectiveProgress * 64f
            }
            .alpha(contentAlpha),
        color = TvInkLight
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .windowInsetsPadding(WindowInsets.safeDrawing)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                IconButton(
                    onClick = onDismiss,
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                ) {
                    Icon(
                        Icons.AutoMirrored.Filled.ArrowBack,
                        contentDescription = "Close preview",
                        tint = TvSheetLight
                    )
                }
                Column(modifier = Modifier.weight(1f).padding(horizontal = 8.dp)) {
                    Text(file.name, color = TvSheetLight, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(formatBytes(file.size), color = TvRuleLight, fontSize = 12.sp)
                }
                Row {
                    if (onDetails != null) {
                        IconButton(
                            onClick = onDetails,
                            modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        ) {
                            Icon(Icons.Default.Info, contentDescription = "File details", tint = TvSheetLight)
                        }
                    }
                    IconButton(
                        onClick = onDownload,
                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    ) {
                        Icon(Icons.Default.Download, contentDescription = "Download file", tint = TvSheetLight)
                    }
                }
            }

            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .padding(horizontal = 24.dp),
                contentAlignment = Alignment.Center
            ) {
                if (file.category == "photo" || file.mimeType.startsWith("image/")) {
                    AsyncImage(
                        model = streamUrl,
                        contentDescription = file.name,
                        contentScale = ContentScale.Fit,
                        modifier = Modifier.fillMaxSize()
                    )
                } else {
                    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(24.dp)) {
                        Icon(Icons.AutoMirrored.Filled.InsertDriveFile, contentDescription = null, tint = TvSheetLight, modifier = Modifier.size(64.dp))
                        Spacer(Modifier.height(12.dp))
                        Text(file.mimeType, color = TvRuleLight, fontSize = 13.sp)
                        Spacer(Modifier.height(16.dp))
                        Button(
                            onClick = onDownload,
                            modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = TvSheetLight, contentColor = TvInkLight)
                        ) {
                            Text("Download Original")
                        }
                    }
                }
            }
        }
    }
}
