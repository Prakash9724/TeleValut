package com.televault.android.ui.screens

import androidx.activity.compose.BackHandler
import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.televault.android.data.remote.model.FileDto
import com.televault.android.ui.theme.*
import com.televault.android.ui.viewer.UnifiedViewerOverlay
import com.televault.android.ui.viewmodel.MainViewModel
import kotlinx.coroutines.CancellationException

@OptIn(ExperimentalFoundationApi::class, ExperimentalMaterial3Api::class)
@Composable
fun PhotosScreen(
    viewModel: MainViewModel,
    onOverlayBlockingBackChanged: (Boolean) -> Unit
) {
    val state by viewModel.photosState.collectAsState()
    val tabKey = state.mediaFilter ?: "all"
    val gridState = rememberSaveable(tabKey, saver = LazyGridState.Saver) { LazyGridState() }
    val clipboard = LocalClipboardManager.current
    var reportedFileId by remember { mutableStateOf<String?>(null) }

    var selectedPhoto by remember { mutableStateOf<FileDto?>(null) }
    var detailsPhoto by remember { mutableStateOf<FileDto?>(null) }
    var viewerSwipeProgress by remember { mutableFloatStateOf(0f) }

    val hasViewer = selectedPhoto != null && detailsPhoto == null
    val hasSelection = selectedPhoto == null && detailsPhoto == null && state.selectedIds.isNotEmpty()
    val hasDetails = detailsPhoto != null
    val hasFilter = selectedPhoto == null && detailsPhoto == null && state.selectedIds.isEmpty() && state.mediaFilter != null

    LaunchedEffect(selectedPhoto, detailsPhoto, state.selectedIds, state.mediaFilter) {
        onOverlayBlockingBackChanged(
            selectedPhoto != null || detailsPhoto != null || state.selectedIds.isNotEmpty() || state.mediaFilter != null
        )
    }

    // (a/d) Details bottom sheet closes cleanly
    BackHandler(enabled = hasDetails) {
        detailsPhoto = null
    }

    // (b) Predictive back on photo lightbox restores exact tile & scroll position
    PredictiveBackHandler(enabled = hasViewer) { progress ->
        try {
            progress.collect { backEvent ->
                viewerSwipeProgress = backEvent.progress
            }
            viewerSwipeProgress = 0f
            selectedPhoto = null
        } catch (_: CancellationException) {
            viewerSwipeProgress = 0f
        }
    }

    // (c) Exit multi-selection mode
    BackHandler(enabled = hasSelection) {
        viewModel.clearPhotoSelection()
    }

    // (d) Reset media filter back to "All"
    BackHandler(enabled = hasFilter) {
        viewModel.loadPhotos(reset = true, filter = null)
    }

    // Cursor pagination trigger near end of grid
    val shouldLoadMore by remember {
        derivedStateOf {
            val lastVisible = gridState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0
            state.hasMore && !state.isLoading && lastVisible >= (state.photos.size - 12).coerceAtLeast(0)
        }
    }
    LaunchedEffect(shouldLoadMore) {
        if (shouldLoadMore) {
            viewModel.loadPhotos(reset = false)
        }
    }

    Box(modifier = Modifier.fillMaxSize()) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .background(TvFog)
        ) {
            Surface(color = TvSheet) {
                Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp)) {
                    if (state.selectedIds.isNotEmpty()) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                IconButton(
                                    onClick = viewModel::clearPhotoSelection,
                                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                ) {
                                    Icon(Icons.Default.Close, contentDescription = "Clear photo selection", tint = TvInk)
                                }
                                Text("${state.selectedIds.size} selected", fontSize = 16.sp, fontWeight = FontWeight.SemiBold, color = TvInk)
                            }
                            IconButton(
                                onClick = {
                                    val ids = state.selectedIds.toSet()
                                    state.photos.filter { it.id in ids }.forEach { viewModel.deleteFile(it.id) }
                                },
                                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            ) {
                                Icon(Icons.Default.Delete, contentDescription = "Delete selected photos", tint = TvFault)
                            }
                        }
                    } else {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Text(
                                "Photos & Videos",
                                fontSize = 18.sp,
                                fontWeight = FontWeight.Bold,
                                color = TvInk,
                                modifier = Modifier.semantics { heading() }
                            )
                            IconButton(
                                onClick = { viewModel.loadPhotos(reset = true) },
                                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            ) {
                                Icon(Icons.Default.Refresh, contentDescription = "Refresh photos", tint = TvSlate)
                            }
                        }

                        val counts = state.categoryCounts
                        val allLabel = counts?.mediaTotal?.let { "All ($it)" } ?: "All"
                        val photosLabel = counts?.counts?.get("photo")?.let { "Photos ($it)" } ?: "Photos"
                        val videosLabel = counts?.counts?.get("video")?.let { "Videos ($it)" } ?: "Videos"
                        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            item {
                                FilterChip(
                                    selected = state.mediaFilter == null,
                                    onClick = { viewModel.loadPhotos(reset = true, filter = null) },
                                    modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                                    label = { Text(allLabel) }
                                )
                            }
                            item {
                                FilterChip(
                                    selected = state.mediaFilter == "photo",
                                    onClick = { viewModel.loadPhotos(reset = true, filter = "photo") },
                                    modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                                    label = { Text(photosLabel) }
                                )
                            }
                            item {
                                FilterChip(
                                    selected = state.mediaFilter == "video",
                                    onClick = { viewModel.loadPhotos(reset = true, filter = "video") },
                                    modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                                    label = { Text(videosLabel) }
                                )
                            }
                            item {
                                FilterChip(
                                    selected = state.mediaFilter == "favorites",
                                    onClick = { viewModel.loadPhotos(reset = true, filter = "favorites") },
                                    modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                                    label = { Text("Favorites") }
                                )
                            }
                        }
                    }
                }
            }

            when {
                state.isLoading && state.photos.isEmpty() -> {
                    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(color = TvInk)
                    }
                }
                state.error != null && state.photos.isEmpty() -> {
                    Box(modifier = Modifier.fillMaxSize().padding(32.dp), contentAlignment = Alignment.Center) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Icon(Icons.Default.ErrorOutline, contentDescription = null, tint = TvFault, modifier = Modifier.size(44.dp))
                            Text(state.error ?: "Failed to load photos", color = TvSlate, fontSize = 13.sp)
                            Button(
                                onClick = { viewModel.loadPhotos(reset = true) },
                                modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                            ) {
                                Text("Retry")
                            }
                        }
                    }
                }
                state.photos.isEmpty() -> {
                    Box(modifier = Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            Icon(Icons.Default.PhotoLibrary, contentDescription = null, tint = TvSlate, modifier = Modifier.size(48.dp))
                            Spacer(Modifier.height(8.dp))
                            Text(
                                text = when (state.mediaFilter) {
                                    "video" -> "No videos in your library yet"
                                    "favorites" -> "No favorite photos or videos"
                                    "photo" -> "No backed-up photos yet"
                                    else -> "No backed-up photos or videos yet"
                                },
                                color = TvSlate,
                                fontSize = 14.sp
                            )
                        }
                    }
                }
                else -> {
                    LazyVerticalGrid(
                        state = gridState,
                        columns = GridCells.Fixed(3),
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(2.dp),
                        horizontalArrangement = Arrangement.spacedBy(2.dp),
                        verticalArrangement = Arrangement.spacedBy(2.dp)
                    ) {
                        items(state.photos, key = { it.id }) { media ->
                            val isSelected = media.id in state.selectedIds
                            Box(
                                modifier = Modifier
                                    .aspectRatio(1f)
                                    .background(TvRule)
                                    .combinedClickable(
                                        onClick = {
                                            if (state.selectedIds.isNotEmpty()) {
                                                viewModel.togglePhotoSelection(media.id)
                                            } else {
                                                selectedPhoto = media
                                            }
                                        },
                                        onLongClick = { viewModel.togglePhotoSelection(media.id) }
                                    )
                            ) {
                                val isVideo = media.category == "video" ||
                                    (media.category == "other" && media.mimeType.startsWith("video/"))
                                var thumbRetryCount by remember(media.id) { mutableIntStateOf(0) }
                                var thumbLoadState by remember(media.id, thumbRetryCount) {
                                    mutableStateOf(
                                        if (isVideo && media.thumbnailStatus == "failed" && thumbRetryCount == 0) {
                                            "failed"
                                        } else {
                                            "loading"
                                        }
                                    )
                                }
                                AsyncImage(
                                    model = viewModel.repo.getThumbnailUrl(media.id, size = "md", retryNonce = thumbRetryCount),
                                    contentDescription = media.name,
                                    contentScale = ContentScale.Crop,
                                    onSuccess = { thumbLoadState = "ready" },
                                    onError = { thumbLoadState = "failed" },
                                    modifier = Modifier.fillMaxSize()
                                )
                                val isGif = !isVideo && (media.subtype.equals("gif", ignoreCase = true) ||
                                    media.mimeType.equals("image/gif", ignoreCase = true))
                                val isRaw = !isVideo && media.subtype.equals("raw", ignoreCase = true)
                                if (isVideo && thumbLoadState != "ready") {
                                    Box(
                                        modifier = Modifier.fillMaxSize().background(TvFog),
                                        contentAlignment = Alignment.Center
                                    ) {
                                        Column(
                                            horizontalAlignment = Alignment.CenterHorizontally,
                                            verticalArrangement = Arrangement.spacedBy(4.dp)
                                        ) {
                                            Icon(
                                                imageVector = Icons.Default.Movie,
                                                contentDescription = "Video thumbnail ${thumbLoadState}",
                                                tint = TvSlate,
                                                modifier = Modifier.size(28.dp)
                                            )
                                            if (thumbLoadState == "failed" || media.thumbnailStatus == "failed") {
                                                TextButton(
                                                    onClick = {
                                                        viewModel.prioritizeVideoThumbnail(media.id)
                                                        thumbRetryCount += 1
                                                    },
                                                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                                                    modifier = Modifier.defaultMinSize(minHeight = 36.dp)
                                                ) {
                                                    Text("Retry", fontSize = 11.sp, color = TvInk)
                                                }
                                            }
                                        }
                                    }
                                }
                                if (isVideo) {
                                    Surface(
                                        color = TvInkLight.copy(alpha = 0.72f),
                                        shape = RoundedCornerShape(4.dp),
                                        modifier = Modifier.align(Alignment.BottomStart).padding(4.dp)
                                    ) {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            modifier = Modifier.padding(horizontal = 5.dp, vertical = 2.dp),
                                            horizontalArrangement = Arrangement.spacedBy(3.dp)
                                        ) {
                                            Icon(
                                                imageVector = Icons.Default.PlayArrow,
                                                contentDescription = "Video",
                                                tint = TvSheetLight,
                                                modifier = Modifier.size(12.dp)
                                            )
                                            Text(
                                                text = formatPhotoDuration(media.durationSeconds)
                                                    ?: if (media.subtype == "video_note") "Note" else "Video",
                                                color = TvSheetLight,
                                                fontSize = 10.sp,
                                                fontWeight = FontWeight.Medium
                                            )
                                        }
                                    }
                                } else if (isGif || isRaw) {
                                    Surface(
                                        color = TvInkLight.copy(alpha = 0.72f),
                                        shape = RoundedCornerShape(4.dp),
                                        modifier = Modifier.align(Alignment.BottomStart).padding(4.dp)
                                    ) {
                                        Text(
                                            text = if (isGif) "GIF" else "RAW",
                                            color = TvSheetLight,
                                            fontSize = 10.sp,
                                            fontWeight = FontWeight.SemiBold,
                                            modifier = Modifier.padding(horizontal = 5.dp, vertical = 2.dp)
                                        )
                                    }
                                }
                                if (isSelected) {
                                    Icon(
                                        imageVector = Icons.Default.CheckCircle,
                                        contentDescription = "Selected",
                                        tint = TvEmerald,
                                        modifier = Modifier.align(Alignment.TopEnd).padding(6.dp).size(22.dp)
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        selectedPhoto?.let { media ->
            UnifiedViewerOverlay(
                initialFile = media,
                items = state.photos,
                repo = viewModel.repo,
                swipeProgress = viewerSwipeProgress,
                onDownload = { viewModel.downloadFile(it) },
                onSaveToGallery = { viewModel.saveImageToGallery(it) },
                onToggleFavorite = { viewModel.toggleFileFavorite(it.id) },
                onDelete = { viewModel.deleteFile(it.id) },
                onDismiss = { selectedPhoto = null }
            )
        }
    }

    detailsPhoto?.let { media ->
        ModalBottomSheet(onDismissRequest = { detailsPhoto = null }) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 20.dp, vertical = 12.dp)
                    .padding(bottom = 24.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Text(media.name, fontSize = 16.sp, fontWeight = FontWeight.Bold, color = TvInk)
                Text("Size: ${formatBytes(media.size)}", fontSize = 13.sp, color = TvSlate)
                Text("Type: ${media.mimeType}", fontSize = 13.sp, color = TvSlate)
                Text(
                    "Category: ${media.category}" +
                        if (media.subtype != media.category && media.subtype != "other") " (${media.subtype})" else "",
                    fontSize = 13.sp,
                    color = TvSlate
                )
                Text("Taken/Created: ${formatDateShort(media.createdAt)}", fontSize = 13.sp, color = TvSlate)
                TextButton(
                    onClick = {
                        val payload = """{"file_id":"${media.id}","name":"${media.name}","mime":"${media.mimeType}","category":"${media.category}","subtype":"${media.subtype}"}"""
                        android.util.Log.i("TeleVaultCategory", "Report wrong category: $payload")
                        clipboard.setText(AnnotatedString(payload))
                        reportedFileId = media.id
                    },
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                ) {
                    Text(if (reportedFileId == media.id) "Diagnostic copied to clipboard" else "Report wrong category")
                }
            }
        }
    }
}

private fun formatPhotoDuration(durationSeconds: Double?): String? {
    if (durationSeconds == null || durationSeconds <= 0.0) return null
    val total = durationSeconds.toInt()
    val mins = total / 60
    val secs = total % 60
    val hrs = mins / 60
    return if (hrs > 0) String.format("%d:%02d:%02d", hrs, mins % 60, secs)
    else String.format("%d:%02d", mins, secs)
}
