package com.televault.android.ui.viewer

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.televault.android.data.remote.model.FileDto
import com.televault.android.data.remote.model.MediaInfoDto
import com.televault.android.data.repository.DriveRepository
import com.televault.android.ui.theme.*
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun UnifiedViewerOverlay(
    initialFile: FileDto,
    items: List<FileDto> = emptyList(),
    repo: DriveRepository,
    swipeProgress: Float,
    onDownload: (FileDto) -> Unit,
    onSaveToGallery: ((FileDto) -> Unit)? = null,
    onOpenWith: ((FileDto) -> Unit)? = null,
    onShare: ((FileDto) -> Unit)? = null,
    onToggleFavorite: ((FileDto) -> Unit)? = null,
    onDelete: ((FileDto) -> Unit)? = null,
    onDismiss: () -> Unit
) {
    val reducedMotion = rememberReducedMotion()
    val scope = rememberCoroutineScope()

    var currentFile by remember(initialFile.id) { mutableStateOf(initialFile) }
    var barsVisible by remember { mutableStateOf(true) }
    var showInfoSheet by remember { mutableStateOf(false) }
    var showMoreMenu by remember { mutableStateOf(false) }
    var mediaInfo by remember(currentFile.id, showInfoSheet) { mutableStateOf<MediaInfoDto?>(null) }
    var hideGps by remember { mutableStateOf(repo.prefs.isHideGpsLocation()) }
    var verticalDragPx by remember { mutableFloatStateOf(0f) }

    LaunchedEffect(currentFile.id, showInfoSheet) {
        if (showInfoSheet) {
            repo.getMediaInfo(currentFile.id).onSuccess { mediaInfo = it }
        }
    }

    val effectiveProgress = if (reducedMotion) 0f else swipeProgress.coerceIn(0f, 1f)
    val dragDismissProgress = if (reducedMotion) 0f else (verticalDragPx / 450f).coerceIn(0f, 0.5f)
    val scale = 1f - (0.14f * (effectiveProgress + dragDismissProgress))
    val contentAlpha = 1f - (0.35f * effectiveProgress)

    val isTextFile = currentFile.subtype in setOf("text", "code") ||
        currentFile.mimeType.startsWith("text/") ||
        listOf(".txt", ".md", ".json", ".csv", ".log", ".py", ".kt", ".js", ".xml").any {
            currentFile.name.endsWith(it, ignoreCase = true)
        }
    val isPdf = currentFile.subtype == "pdf" ||
        currentFile.mimeType == "application/pdf" ||
        currentFile.name.endsWith(".pdf", ignoreCase = true)
    val isVideo = currentFile.category == "video" || currentFile.mimeType.startsWith("video/")
    val isAudio = currentFile.category == "audio" || currentFile.mimeType.startsWith("audio/")
    val isPhoto = currentFile.category == "photo" || currentFile.mimeType.startsWith("image/")

    Surface(
        modifier = Modifier
            .fillMaxSize()
            .pointerInput(currentFile.id) {
                detectVerticalDragGestures(
                    onVerticalDrag = { _, dy ->
                        if (dy > 0 || verticalDragPx > 0f) {
                            verticalDragPx = (verticalDragPx + dy).coerceAtLeast(0f)
                        }
                    },
                    onDragEnd = {
                        if (verticalDragPx > 220f) onDismiss()
                        else verticalDragPx = 0f
                    },
                    onDragCancel = { verticalDragPx = 0f }
                )
            }
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
                translationX = effectiveProgress * 64f
                translationY = verticalDragPx * 0.45f
            }
            .alpha(contentAlpha),
        color = TvInkLight
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .windowInsetsPadding(WindowInsets.safeDrawing)
        ) {
            // Viewer body
            val openValidation = SafeExternalOpener.validateRemoteFileForInAppOpen(currentFile)
            when {
                openValidation is OpenValidationResult.Fallback -> {
                    var showDetails by remember(currentFile.id) { mutableStateOf(false) }
                    Box(modifier = Modifier.fillMaxSize().background(TvFog).padding(24.dp), contentAlignment = Alignment.Center) {
                        Surface(shape = RoundedCornerShape(12.dp), color = TvSheet) {
                            Column(
                                modifier = Modifier.padding(22.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(10.dp)
                            ) {
                                Icon(Icons.Default.ErrorOutline, null, tint = TvFault, modifier = Modifier.size(44.dp))
                                Text("This file can't be previewed here", fontSize = 15.sp, fontWeight = FontWeight.Bold, color = TvInk)
                                Text(currentFile.name, fontSize = 13.sp, color = TvSlate, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                TextButton(onClick = { showDetails = !showDetails }, modifier = Modifier.defaultMinSize(minHeight = 40.dp)) {
                                    Text(if (showDetails) "Hide technical details" else "Technical details", fontSize = 12.sp)
                                }
                                if (showDetails) {
                                    Text(openValidation.reason, fontSize = 12.sp, color = TvFault)
                                }
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    OutlinedButton(onClick = { onDownload(currentFile) }, modifier = Modifier.defaultMinSize(minHeight = 48.dp)) {
                                        Text("Download")
                                    }
                                    if (openValidation.allowOpenWith && onOpenWith != null) {
                                        Button(onClick = { onOpenWith(currentFile) }, modifier = Modifier.defaultMinSize(minHeight = 48.dp)) {
                                            Text("Open with")
                                        }
                                    }
                                    if (onShare != null) {
                                        TextButton(onClick = { onShare(currentFile) }, modifier = Modifier.defaultMinSize(minHeight = 48.dp)) {
                                            Text("Share")
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                isPhoto -> PhotoPagerViewer(
                    initialFile = currentFile,
                    items = items,
                    repo = repo,
                    barsVisible = barsVisible,
                    onToggleBars = { barsVisible = !barsVisible },
                    onActiveFileChanged = { currentFile = it }
                )
                isVideo -> VideoMedia3Viewer(
                    file = currentFile,
                    repo = repo,
                    items = items,
                    onSelectItem = { currentFile = it },
                    onOpenExternal = { onOpenWith?.invoke(it) ?: onDownload(it) },
                    onDownload = onDownload,
                    barsVisible = barsVisible,
                    onToggleBars = { barsVisible = !barsVisible }
                )
                isAudio -> AudioMedia3Viewer(
                    file = currentFile,
                    repo = repo,
                    items = items,
                    onSelectItem = { currentFile = it }
                )
                isPdf -> PdfNativeViewer(
                    file = currentFile,
                    repo = repo,
                    onOpenExternal = { onOpenWith?.invoke(it) ?: onDownload(it) },
                    onDownload = onDownload
                )
                isTextFile -> TextNativeViewer(
                    file = currentFile,
                    repo = repo,
                    onDownload = onDownload
                )
                else -> OfficeOrArchiveNativeViewer(
                    file = currentFile,
                    repo = repo,
                    onOpenExternal = { onOpenWith?.invoke(it) ?: onDownload(it) },
                    onDownload = onDownload
                )
            }

            // Shared Top Action Bar
            if (barsVisible) {
                Surface(
                    color = TvInkLight.copy(alpha = 0.72f),
                    modifier = Modifier.align(Alignment.TopCenter).fillMaxWidth()
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 6.dp),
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
                        Column(modifier = Modifier.weight(1f).padding(horizontal = 6.dp)) {
                            Text(
                                currentFile.name,
                                color = TvSheetLight,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            Text(formatBytes(currentFile.size), color = TvRuleLight, fontSize = 11.sp)
                        }
                        Row {
                            if (onToggleFavorite != null) {
                                IconButton(
                                    onClick = { onToggleFavorite(currentFile) },
                                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                ) {
                                    Icon(
                                        if (currentFile.isFavorite) Icons.Default.Star else Icons.Default.StarOutline,
                                        contentDescription = "Favorite",
                                        tint = if (currentFile.isFavorite) TvMarigold else TvSheetLight
                                    )
                                }
                            }
                            IconButton(
                                onClick = { showInfoSheet = true },
                                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            ) {
                                Icon(Icons.Default.Info, contentDescription = "File details", tint = TvSheetLight)
                            }
                            Box {
                                IconButton(
                                    onClick = { showMoreMenu = true },
                                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                ) {
                                    Icon(Icons.Default.MoreVert, contentDescription = "More viewer actions", tint = TvSheetLight)
                                }
                                DropdownMenu(expanded = showMoreMenu, onDismissRequest = { showMoreMenu = false }) {
                                    DropdownMenuItem(
                                        text = { Text("Download") },
                                        leadingIcon = { Icon(Icons.Default.Download, null) },
                                        onClick = { showMoreMenu = false; onDownload(currentFile) }
                                    )
                                    if (isPhoto && onSaveToGallery != null) {
                                        DropdownMenuItem(
                                            text = { Text("Save to gallery") },
                                            leadingIcon = { Icon(Icons.Default.PhotoLibrary, null) },
                                            onClick = {
                                                showMoreMenu = false
                                                scope.launch { onSaveToGallery(currentFile) }
                                            }
                                        )
                                    }
                                    if (onOpenWith != null) {
                                        DropdownMenuItem(
                                            text = { Text("Open with...") },
                                            leadingIcon = { Icon(Icons.Default.OpenInNew, null) },
                                            onClick = { showMoreMenu = false; onOpenWith(currentFile) }
                                        )
                                    }
                                    if (onShare != null) {
                                        DropdownMenuItem(
                                            text = { Text("Share") },
                                            leadingIcon = { Icon(Icons.Default.Share, null) },
                                            onClick = { showMoreMenu = false; onShare(currentFile) }
                                        )
                                    }
                                    if (onDelete != null) {
                                        DropdownMenuItem(
                                            text = { Text("Delete", color = TvFault) },
                                            leadingIcon = { Icon(Icons.Default.Delete, null, tint = TvFault) },
                                            onClick = { showMoreMenu = false; onDelete(currentFile); onDismiss() }
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (showInfoSheet) {
        ModalBottomSheet(onDismissRequest = { showInfoSheet = false }) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 20.dp, vertical = 12.dp)
                    .padding(bottom = 28.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Text(currentFile.name, fontSize = 16.sp, fontWeight = FontWeight.Bold, color = TvInk)
                if (mediaInfo?.isMissing == true || mediaInfo?.isLost == true) {
                    Surface(color = TvFault.copy(alpha = 0.12f), shape = RoundedCornerShape(8.dp)) {
                        Text(
                            "Missing in Telegram: underlying message could not be verified.",
                            color = TvFault,
                            fontSize = 12.sp,
                            modifier = Modifier.padding(10.dp)
                        )
                    }
                }
                Text("Size: ${formatBytes(currentFile.size)} • Category: ${currentFile.category} (${currentFile.subtype})", fontSize = 13.sp, color = TvSlate)
                Text("Location: ${mediaInfo?.folderPath ?: currentFile.folderPath ?: "My Drive"}", fontSize = 13.sp, color = TvSlate)
                Text("Created: ${formatDateShort(currentFile.createdAt)}", fontSize = 13.sp, color = TvSlate)
                mediaInfo?.let { info ->
                    if (info.width != null && info.height != null) {
                        Text("Dimensions: ${info.width} × ${info.height}", fontSize = 13.sp, color = TvSlate)
                    }
                    if (!info.camera.isNullOrBlank()) {
                        Text("Camera: ${info.camera}" + (info.lens?.let { " • $it" } ?: ""), fontSize = 13.sp, color = TvSlate)
                    }
                    val exifLine = listOfNotNull(
                        info.focalLength,
                        info.fNumber,
                        info.exposureTime,
                        info.iso?.let { "ISO $it" }
                    ).joinToString(" • ")
                    if (exifLine.isNotEmpty()) {
                        Text(exifLine, fontSize = 12.sp, color = TvSlate)
                    }
                    if (!info.gpsLabel.isNullOrBlank()) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                "GPS: ${if (hideGps) "Hidden" else info.gpsLabel}",
                                fontSize = 13.sp,
                                color = TvSlate
                            )
                            TextButton(
                                onClick = {
                                    hideGps = !hideGps
                                    repo.prefs.setHideGpsLocation(hideGps)
                                },
                                modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                            ) {
                                Text(if (hideGps) "Show GPS" else "Hide location")
                            }
                        }
                    }
                    Text("Storage: ${info.partsCount} part(s) • Source: ${info.source}", fontSize = 13.sp, color = TvSlate)
                    info.sha256?.let {
                        Text("SHA-256: ${it.take(28)}...", fontSize = 12.sp, color = TvSlate)
                    }
                }
            }
        }
    }
}
