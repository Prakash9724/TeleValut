package com.televault.android.ui.viewer

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import coil.request.ImageRequest
import com.televault.android.data.remote.model.FileDto
import com.televault.android.data.repository.DriveRepository
import com.televault.android.ui.theme.TvInkLight
import com.televault.android.ui.theme.TvMarigold
import com.televault.android.ui.theme.TvSheetLight
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.io.File
import kotlin.random.Random

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun PhotoPagerViewer(
    initialFile: FileDto,
    items: List<FileDto>,
    repo: DriveRepository,
    barsVisible: Boolean,
    onToggleBars: () -> Unit,
    onActiveFileChanged: (FileDto) -> Unit
) {
    val photoItems = remember(items, initialFile.id) {
        val list = items.ifEmpty { listOf(initialFile) }
        if (list.any { it.id == initialFile.id }) list else listOf(initialFile) + list
    }
    val initialPage = remember(photoItems, initialFile.id) {
        photoItems.indexOfFirst { it.id == initialFile.id }.coerceAtLeast(0)
    }
    val pagerState = rememberPagerState(initialPage = initialPage, pageCount = { photoItems.size })

    var isSlideshow by remember { mutableStateOf(false) }
    var slideshowSeconds by remember { mutableIntStateOf(5) }
    var slideshowLoop by remember { mutableStateOf(true) }
    var slideshowShuffle by remember { mutableStateOf(false) }
    var activeScale by remember { mutableFloatStateOf(1f) }

    LaunchedEffect(pagerState.currentPage, photoItems) {
        photoItems.getOrNull(pagerState.currentPage)?.let(onActiveFileChanged)
    }

    LaunchedEffect(isSlideshow, slideshowSeconds, slideshowLoop, slideshowShuffle, pagerState.currentPage) {
        if (!isSlideshow || photoItems.size <= 1) return@LaunchedEffect
        delay(slideshowSeconds * 1000L)
        val next = when {
            slideshowShuffle -> Random.nextInt(photoItems.size)
            pagerState.currentPage + 1 < photoItems.size -> pagerState.currentPage + 1
            slideshowLoop -> 0
            else -> {
                isSlideshow = false
                return@LaunchedEffect
            }
        }
        pagerState.animateScrollToPage(next)
    }

    Box(modifier = Modifier.fillMaxSize().background(Color.Black)) {
        HorizontalPager(
            state = pagerState,
            userScrollEnabled = activeScale <= 1.05f,
            modifier = Modifier.fillMaxSize()
        ) { pageIdx ->
            val pageFile = photoItems[pageIdx]
            PhotoSingleCanvas(
                file = pageFile,
                repo = repo,
                isCurrentPage = pageIdx == pagerState.currentPage,
                barsVisible = barsVisible,
                isSlideshow = isSlideshow,
                slideshowSeconds = slideshowSeconds,
                slideshowLoop = slideshowLoop,
                slideshowShuffle = slideshowShuffle,
                onToggleSlideshow = { isSlideshow = !isSlideshow },
                onCycleInterval = {
                    slideshowSeconds = when (slideshowSeconds) {
                        3 -> 5
                        5 -> 10
                        else -> 3
                    }
                },
                onToggleLoop = { slideshowLoop = !slideshowLoop },
                onToggleShuffle = { slideshowShuffle = !slideshowShuffle },
                onToggleBars = onToggleBars,
                onZoomChanged = { z -> if (pageIdx == pagerState.currentPage) activeScale = z }
            )
        }
    }
}

@Composable
private fun PhotoSingleCanvas(
    file: FileDto,
    repo: DriveRepository,
    isCurrentPage: Boolean,
    barsVisible: Boolean,
    isSlideshow: Boolean,
    slideshowSeconds: Int,
    slideshowLoop: Boolean,
    slideshowShuffle: Boolean,
    onToggleSlideshow: () -> Unit,
    onCycleInterval: () -> Unit,
    onToggleLoop: () -> Unit,
    onToggleShuffle: () -> Unit,
    onToggleBars: () -> Unit,
    onZoomChanged: (Float) -> Unit
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var zoom by remember(file.id) { mutableFloatStateOf(1f) }
    var panX by remember(file.id) { mutableFloatStateOf(0f) }
    var panY by remember(file.id) { mutableFloatStateOf(0f) }
    var rotation by remember(file.id) { mutableFloatStateOf(0f) }
    var fillMode by remember(file.id) { mutableStateOf(false) }

    var originalLocalFile by remember(file.id) { mutableStateOf<File?>(null) }
    var isLoadingOriginal by remember(file.id) { mutableStateOf(false) }
    var origLoadedBytes by remember(file.id) { mutableLongStateOf(0L) }
    var origTotalBytes by remember(file.id) { mutableLongStateOf(file.size) }
    var origSpeedBps by remember(file.id) { mutableLongStateOf(0L) }
    var originalError by remember(file.id) { mutableStateOf<String?>(null) }
    var downloadJob by remember(file.id) { mutableStateOf<Job?>(null) }

    LaunchedEffect(zoom, isCurrentPage) {
        if (isCurrentPage) onZoomChanged(zoom)
    }

    DisposableEffect(file.id) {
        onDispose {
            downloadJob?.cancel()
        }
    }

    val isAnimatedGif = file.subtype.equals("gif", true) || file.mimeType.equals("image/gif", true)
    val modelToRender: Any = when {
        originalLocalFile != null -> originalLocalFile!!
        isAnimatedGif -> repo.getStreamUrl(file.id)
        else -> repo.getThumbnailUrl(file.id, "preview")
    }

    Box(modifier = Modifier.fillMaxSize()) {
        // Low-res thumbnail underlay for < 150ms instant first paint
        AsyncImage(
            model = ImageRequest.Builder(context)
                .data(repo.getThumbnailUrl(file.id, "sm"))
                .crossfade(false)
                .build(),
            contentDescription = null,
            contentScale = if (fillMode) ContentScale.Crop else ContentScale.Fit,
            modifier = Modifier
                .fillMaxSize()
                .graphicsLayer {
                    scaleX = zoom
                    scaleY = zoom
                    translationX = panX
                    translationY = panY
                    rotationZ = rotation
                }
        )

        // High-res preview or animated GIF or downloaded original
        AsyncImage(
            model = ImageRequest.Builder(context)
                .data(modelToRender)
                .crossfade(true)
                .build(),
            contentDescription = file.name,
            contentScale = if (fillMode) ContentScale.Crop else ContentScale.Fit,
            modifier = Modifier
                .fillMaxSize()
                .pointerInput(file.id) {
                    detectTapGestures(
                        onTap = { onToggleBars() },
                        onDoubleTap = {
                            if (zoom > 1.2f) {
                                zoom = 1f
                                panX = 0f
                                panY = 0f
                            } else {
                                zoom = 2.5f
                            }
                        }
                    )
                }
                .pointerInput(file.id) {
                    detectTransformGestures { _, pan, gestureZoom, _ ->
                        val nextZoom = (zoom * gestureZoom).coerceIn(1f, 8f)
                        zoom = nextZoom
                        if (nextZoom > 1.02f) {
                            val maxPan = (nextZoom - 1f) * 600f
                            panX = (panX + pan.x).coerceIn(-maxPan, maxPan)
                            panY = (panY + pan.y).coerceIn(-maxPan, maxPan)
                        } else {
                            panX = 0f
                            panY = 0f
                        }
                    }
                }
                .graphicsLayer {
                    scaleX = zoom
                    scaleY = zoom
                    translationX = panX
                    translationY = panY
                    rotationZ = rotation
                }
        )

        if (barsVisible && isCurrentPage) {
            Surface(
                color = TvInkLight.copy(alpha = 0.78f),
                shape = RoundedCornerShape(14.dp),
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(horizontal = 12.dp, vertical = 12.dp)
            ) {
                Column(
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    if (isLoadingOriginal) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            val pct = if (origTotalBytes > 0) (origLoadedBytes.toFloat() / origTotalBytes).coerceIn(0f, 1f) else 0f
                            LinearProgressIndicator(
                                progress = { pct },
                                modifier = Modifier.width(120.dp),
                                color = TvMarigold
                            )
                            Text(
                                "${(pct * 100).toInt()}% • ${origSpeedBps / 1024} KB/s",
                                color = TvSheetLight,
                                fontSize = 11.sp
                            )
                            TextButton(
                                onClick = {
                                    downloadJob?.cancel()
                                    isLoadingOriginal = false
                                },
                                modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                            ) {
                                Text("Cancel", color = TvMarigold, fontSize = 11.sp)
                            }
                        }
                    } else if (originalError != null) {
                        Text(originalError ?: "Download error", color = TvMarigold, fontSize = 11.sp)
                    }

                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(2.dp)
                    ) {
                        IconButton(
                            onClick = { rotation = (rotation + 90f) % 360f },
                            modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        ) {
                            Icon(Icons.Default.RotateRight, contentDescription = "Rotate 90 degrees", tint = TvSheetLight)
                        }
                        IconButton(
                            onClick = { fillMode = !fillMode },
                            modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        ) {
                            Icon(
                                if (fillMode) Icons.Default.FullscreenExit else Icons.Default.FitScreen,
                                contentDescription = if (fillMode) "Fit to screen" else "Fill screen",
                                tint = TvSheetLight
                            )
                        }
                        IconButton(
                            onClick = onToggleSlideshow,
                            modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        ) {
                            Icon(
                                if (isSlideshow) Icons.Default.Pause else Icons.Default.Slideshow,
                                contentDescription = if (isSlideshow) "Pause slideshow" else "Start slideshow",
                                tint = if (isSlideshow) TvMarigold else TvSheetLight
                            )
                        }
                        if (isSlideshow) {
                            TextButton(
                                onClick = onCycleInterval,
                                modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                            ) { Text("${slideshowSeconds}s", color = TvSheetLight, fontSize = 11.sp) }
                            IconButton(
                                onClick = onToggleLoop,
                                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            ) {
                                Icon(Icons.Default.Repeat, contentDescription = "Toggle loop", tint = if (slideshowLoop) TvMarigold else TvSheetLight)
                            }
                            IconButton(
                                onClick = onToggleShuffle,
                                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            ) {
                                Icon(Icons.Default.Shuffle, contentDescription = "Toggle shuffle", tint = if (slideshowShuffle) TvMarigold else TvSheetLight)
                            }
                        }
                        if (originalLocalFile == null && !isLoadingOriginal && !isAnimatedGif) {
                            TextButton(
                                onClick = {
                                    originalError = null
                                    isLoadingOriginal = true
                                    downloadJob = scope.launch {
                                        val res = repo.downloadToViewerCacheWithProgress(file) { d, t, spd ->
                                            origLoadedBytes = d
                                            origTotalBytes = t
                                            origSpeedBps = spd
                                        }
                                        res.onSuccess { local ->
                                            originalLocalFile = local
                                        }.onFailure { err ->
                                            if (err !is CancellationException) {
                                                originalError = err.message ?: "Failed to load original"
                                            }
                                        }
                                        isLoadingOriginal = false
                                    }
                                },
                                modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                            ) {
                                Text("Original", color = TvSheetLight, fontSize = 12.sp)
                            }
                        } else if (originalLocalFile != null) {
                            Text("Original", color = TvMarigold, fontSize = 11.sp, modifier = Modifier.padding(horizontal = 8.dp))
                        }
                    }
                }
            }
        }
    }
}
