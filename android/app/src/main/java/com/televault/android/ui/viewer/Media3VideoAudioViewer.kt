package com.televault.android.ui.viewer

import android.app.Activity
import android.app.PictureInPictureParams
import android.content.Context
import android.content.pm.ActivityInfo
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.util.Rational
import android.view.ViewGroup
import androidx.annotation.OptIn
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.*
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.MediaSession
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import com.televault.android.data.remote.model.FileDto
import com.televault.android.data.remote.model.SubtitleTrackDto
import com.televault.android.data.repository.DriveRepository
import com.televault.android.ui.theme.*
import kotlinx.coroutines.delay
import java.util.UUID
import kotlin.random.Random

/**
 * Clean extension point for future Google Cast SDK integration (out of scope in P4).
 */
interface CastExtensionPoint {
    fun isCastAvailable(): Boolean = false
    fun castMedia(file: FileDto) {}
}

enum class VideoAspectMode(val label: String, val resizeMode: Int) {
    FIT("Fit", AspectRatioFrameLayout.RESIZE_MODE_FIT),
    FILL("Fill", AspectRatioFrameLayout.RESIZE_MODE_FILL),
    ZOOM("Zoom", AspectRatioFrameLayout.RESIZE_MODE_ZOOM),
    RATIO_16_9("16:9", AspectRatioFrameLayout.RESIZE_MODE_FIXED_WIDTH),
    RATIO_4_3("4:3", AspectRatioFrameLayout.RESIZE_MODE_FIXED_HEIGHT)
}

@OptIn(UnstableApi::class)
@Composable
fun VideoMedia3Viewer(
    file: FileDto,
    repo: DriveRepository,
    items: List<FileDto>,
    onSelectItem: (FileDto) -> Unit,
    onOpenExternal: (FileDto) -> Unit,
    onDownload: (FileDto) -> Unit,
    barsVisible: Boolean,
    onToggleBars: () -> Unit
) {
    val context = LocalContext.current
    val activity = context as? Activity
    val prefs = repo.prefs

    var isPlaying by remember(file.id) { mutableStateOf(true) }
    var isBuffering by remember(file.id) { mutableStateOf(true) }
    var isSlowLoading by remember(file.id) { mutableStateOf(false) }
    var currentMs by remember(file.id) { mutableLongStateOf(0L) }
    var durationMs by remember(file.id) { mutableLongStateOf(0L) }
    var bufferedPct by remember(file.id) { mutableFloatStateOf(0f) }
    var speed by remember(file.id) { mutableFloatStateOf(1f) }
    var isLooping by remember(file.id) { mutableStateOf(false) }
    var isMuted by remember(file.id) { mutableStateOf(false) }
    var isControlsLocked by remember(file.id) { mutableStateOf(false) }
    var backgroundAudio by remember(file.id) { mutableStateOf(false) }
    var orientationLocked by remember(file.id) { mutableStateOf(false) }
    var aspectMode by remember(file.id) { mutableStateOf(VideoAspectMode.FIT) }
    var codecError by remember(file.id) { mutableStateOf<String?>(null) }
    var hasRenderedFirstFrame by remember(file.id) { mutableStateOf(false) }
    var seekFeedbackText by remember { mutableStateOf<String?>(null) }
    var longPress2x by remember { mutableStateOf(false) }
    var subtitles by remember(file.id) { mutableStateOf<List<SubtitleTrackDto>>(emptyList()) }
    var selectedSubId by remember(file.id) { mutableStateOf<String?>(null) }
    var showSubtitleMenu by remember { mutableStateOf(false) }
    var showSpeedMenu by remember { mutableStateOf(false) }
    var resumePromptSec by remember(file.id) {
        mutableLongStateOf(prefs.getVideoResumeSec(file.id).takeIf { it > 5L } ?: 0L)
    }

    LaunchedEffect(file.id) {
        repo.getSubtitles(file.id).onSuccess { list ->
            subtitles = list
        }
    }

    val exoPlayer = remember(file.id) {
        val dataSourceFactory = Media3CacheProvider.buildCacheDataSourceFactory(
            context = context,
            okHttpClient = repo.getOkHttpClient(),
            maxCacheMb = prefs.getOfflineCacheLimitMb()
        )
        ExoPlayer.Builder(context)
            .setMediaSourceFactory(DefaultMediaSourceFactory(dataSourceFactory))
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
                    .setUsage(C.USAGE_MEDIA)
                    .build(),
                /* handleAudioFocus = */ true
            )
            .setHandleAudioBecomingNoisy(true)
            .build()
    }

    // Attach subtitles + stream source cleanly
    LaunchedEffect(file.id, subtitles, selectedSubId) {
        val subtitleConfigs = subtitles
            .filter { selectedSubId == null || it.id == selectedSubId }
            .map { track ->
                MediaItem.SubtitleConfiguration.Builder(Uri.parse(repo.getSubtitleVttUrl(track.id)))
                    .setMimeType(MimeTypes.TEXT_VTT)
                    .setLanguage(track.lang)
                    .setLabel(track.name)
                    .setSelectionFlags(if (track.id == selectedSubId) C.SELECTION_FLAG_DEFAULT else 0)
                    .build()
            }
        val mediaItem = MediaItem.Builder()
            .setMediaId(file.id)
            .setUri(repo.getStreamUrl(file.id))
            .setMediaMetadata(MediaMetadata.Builder().setTitle(file.name).build())
            .setSubtitleConfigurations(subtitleConfigs)
            .build()
        val prevPos = exoPlayer.currentPosition
        exoPlayer.setMediaItem(mediaItem)
        exoPlayer.prepare()
        if (prevPos > 0) exoPlayer.seekTo(prevPos)
        exoPlayer.playWhenReady = true
    }

    val mediaSession = remember(file.id) {
        MediaSession.Builder(context, exoPlayer)
            .setId("tv_video_${UUID.randomUUID()}")
            .build()
    }

    // Listener for playback state & codec/network errors
    DisposableEffect(exoPlayer) {
        val listener = object : Player.Listener {
            override fun onPlaybackStateChanged(state: Int) {
                isBuffering = state == Player.STATE_BUFFERING
                if (state == Player.STATE_READY) {
                    durationMs = exoPlayer.duration.coerceAtLeast(0L)
                }
            }

            override fun onIsPlayingChanged(playing: Boolean) {
                isPlaying = playing
            }

            override fun onRenderedFirstFrame() {
                hasRenderedFirstFrame = true
            }

            override fun onPlayerError(error: PlaybackException) {
                codecError = error.localizedMessage ?: "Unsupported video format or network error"
            }
        }
        exoPlayer.addListener(listener)
        onDispose {
            prefs.setVideoResumeSec(file.id, exoPlayer.currentPosition / 1000L)
            exoPlayer.removeListener(listener)
            mediaSession.release()
            exoPlayer.release()
            if (orientationLocked) {
                activity?.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            }
        }
    }

    // Position ticker & slow-loading stall detector
    LaunchedEffect(exoPlayer, isBuffering) {
        var stallMs = 0L
        while (true) {
            currentMs = exoPlayer.currentPosition.coerceAtLeast(0L)
            durationMs = exoPlayer.duration.coerceAtLeast(0L)
            bufferedPct = if (durationMs > 0) (exoPlayer.bufferedPosition.toFloat() / durationMs).coerceIn(0f, 1f) else 0f
            if (isPlaying && currentMs > 0) {
                prefs.setVideoResumeSec(file.id, currentMs / 1000L)
            }
            if (isBuffering) {
                stallMs += 500L
                if (stallMs >= 6000L) isSlowLoading = true
            } else {
                stallMs = 0L
                isSlowLoading = false
            }
            delay(500L)
        }
    }

    LaunchedEffect(seekFeedbackText) {
        if (seekFeedbackText != null) {
            delay(900L)
            seekFeedbackText = null
        }
    }

    if (codecError != null) {
        Box(modifier = Modifier.fillMaxSize().background(Color.Black), contentAlignment = Alignment.Center) {
            Surface(shape = RoundedCornerShape(12.dp), color = TvSheet, modifier = Modifier.padding(24.dp)) {
                Column(
                    modifier = Modifier.padding(20.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Icon(Icons.Default.ErrorOutline, contentDescription = null, tint = TvFault, modifier = Modifier.size(40.dp))
                    Text("Cannot play video in app", fontSize = 15.sp, fontWeight = FontWeight.Bold, color = TvInk)
                    Text(codecError ?: "Unsupported codec", fontSize = 12.sp, color = TvSlate)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            onClick = { onOpenExternal(file) },
                            modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                        ) { Text("Open with") }
                        OutlinedButton(
                            onClick = { onDownload(file) },
                            modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                        ) { Text("Download") }
                    }
                }
            }
        }
        return
    }

    val videoQueue = remember(items) { items.filter { it.category == "video" || it.mimeType.startsWith("video/") } }
    val queueIdx = videoQueue.indexOfFirst { it.id == file.id }
    val audioManager = remember { context.getSystemService(Context.AUDIO_SERVICE) as AudioManager }

    Box(modifier = Modifier.fillMaxSize().background(Color.Black)) {
        AndroidView(
            factory = { ctx ->
                PlayerView(ctx).apply {
                    player = exoPlayer
                    useController = false
                    keepScreenOn = true
                    layoutParams = ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    )
                }
            },
            update = { view ->
                view.player = exoPlayer
                view.resizeMode = aspectMode.resizeMode
                view.keepScreenOn = isPlaying
            },
            modifier = Modifier.fillMaxSize()
        )
        if (!hasRenderedFirstFrame) {
            coil.compose.AsyncImage(
                model = repo.getThumbnailUrl(file.id, size = "lg"),
                contentDescription = null,
                contentScale = androidx.compose.ui.layout.ContentScale.Fit,
                modifier = Modifier.fillMaxSize()
            )
        }

        // Gesture Layer: Left/Right double-tap seek -/+10s, Long press 2x speed, Brightness/Volume vertical drag
        Box(
            modifier = Modifier
                .fillMaxSize()
                .pointerInput(isControlsLocked, durationMs) {
                    detectTapGestures(
                        onTap = { onToggleBars() },
                        onDoubleTap = { offset ->
                            if (isControlsLocked) return@detectTapGestures
                            val isRight = offset.x > size.width / 2f
                            val delta = if (isRight) 10_000L else -10_000L
                            val target = (exoPlayer.currentPosition + delta).coerceIn(0L, durationMs.coerceAtLeast(1L))
                            exoPlayer.seekTo(target)
                            seekFeedbackText = if (isRight) "+10s" else "-10s"
                        },
                        onLongPress = {
                            if (!isControlsLocked) {
                                longPress2x = true
                                exoPlayer.setPlaybackSpeed(2.0f)
                            }
                        },
                        onPress = {
                            tryAwaitRelease()
                            if (longPress2x) {
                                longPress2x = false
                                exoPlayer.setPlaybackSpeed(speed)
                            }
                        }
                    )
                }
                .pointerInput(isControlsLocked) {
                    detectVerticalDragGestures { change, dragAmount ->
                        if (isControlsLocked) return@detectVerticalDragGestures
                        val onRightHalf = change.position.x > size.width / 2f
                        if (onRightHalf) {
                            val dir = if (dragAmount < -18f) AudioManager.ADJUST_RAISE else if (dragAmount > 18f) AudioManager.ADJUST_LOWER else 0
                            if (dir != 0) audioManager.adjustStreamVolume(AudioManager.STREAM_MUSIC, dir, AudioManager.FLAG_SHOW_UI)
                        } else if (activity != null) {
                            val lp = activity.window.attributes
                            val cur = if (lp.screenBrightness < 0f) 0.5f else lp.screenBrightness
                            lp.screenBrightness = (cur - dragAmount / 1200f).coerceIn(0.05f, 1f)
                            activity.window.attributes = lp
                        }
                    }
                }
        )

        // Resume Prompt
        if (resumePromptSec > 0L) {
            Surface(
                color = TvSheet,
                shape = RoundedCornerShape(10.dp),
                modifier = Modifier.align(Alignment.TopCenter).padding(top = 64.dp)
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Text("Resume from ${formatMediaTime(resumePromptSec * 1000L)}?", fontSize = 12.sp, color = TvInk)
                    TextButton(
                        onClick = {
                            exoPlayer.seekTo(resumePromptSec * 1000L)
                            resumePromptSec = 0L
                        },
                        modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                    ) { Text("Resume") }
                    TextButton(
                        onClick = { resumePromptSec = 0L },
                        modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                    ) { Text("Start over") }
                }
            }
        }

        // Buffering + Telegram Slow Hint
        if (isBuffering) {
            Column(
                modifier = Modifier.align(Alignment.Center),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                CircularProgressIndicator(color = TvSheetLight)
                if (isSlowLoading) {
                    Surface(color = TvInkLight.copy(alpha = 0.8f), shape = RoundedCornerShape(8.dp)) {
                        Text(
                            "Telegram is slow, still loading...",
                            color = TvSheetLight,
                            fontSize = 12.sp,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp)
                        )
                    }
                }
            }
        }

        // Double-tap / 2x Speed Pill
        val activeOverlayHint = if (longPress2x) "2x speed" else seekFeedbackText
        if (activeOverlayHint != null) {
            Surface(
                color = TvInkLight.copy(alpha = 0.82f),
                shape = RoundedCornerShape(16.dp),
                modifier = Modifier.align(Alignment.TopCenter).padding(top = 110.dp)
            ) {
                Text(
                    activeOverlayHint,
                    color = TvMarigold,
                    fontWeight = FontWeight.Bold,
                    fontSize = 13.sp,
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 6.dp)
                )
            }
        }

        // Video Player Controls HUD
        if (barsVisible) {
            Surface(
                color = TvInkLight.copy(alpha = 0.78f),
                modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth()
            ) {
                Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
                    if (!isControlsLocked) {
                        val sliderMax = durationMs.coerceAtLeast(1L).toFloat()
                        Box(modifier = Modifier.fillMaxWidth()) {
                            LinearProgressIndicator(
                                progress = { bufferedPct },
                                color = TvSheetLight.copy(alpha = 0.35f),
                                trackColor = Color.Transparent,
                                modifier = Modifier.align(Alignment.Center).fillMaxWidth().padding(horizontal = 8.dp)
                            )
                            Slider(
                                value = currentMs.toFloat().coerceIn(0f, sliderMax),
                                onValueChange = { exoPlayer.seekTo(it.toLong()) },
                                valueRange = 0f..sliderMax,
                                modifier = Modifier.semantics {
                                    contentDescription = "Seek video position ${formatMediaTime(currentMs)} of ${formatMediaTime(durationMs)}"
                                }
                            )
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                "${formatMediaTime(currentMs)} / ${formatMediaTime(durationMs)}",
                                color = TvSheetLight,
                                fontSize = 11.sp
                            )
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                if (queueIdx > 0) {
                                    IconButton(
                                        onClick = { onSelectItem(videoQueue[queueIdx - 1]) },
                                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    ) { Icon(Icons.Default.SkipPrevious, "Previous video", tint = TvSheetLight) }
                                }
                                IconButton(
                                    onClick = {
                                        if (exoPlayer.isPlaying) exoPlayer.pause() else exoPlayer.play()
                                    },
                                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                ) {
                                    Icon(
                                        if (isPlaying) Icons.Default.Pause else Icons.Default.PlayArrow,
                                        contentDescription = if (isPlaying) "Pause" else "Play",
                                        tint = TvSheetLight
                                    )
                                }
                                if (queueIdx >= 0 && queueIdx + 1 < videoQueue.size) {
                                    IconButton(
                                        onClick = { onSelectItem(videoQueue[queueIdx + 1]) },
                                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    ) { Icon(Icons.Default.SkipNext, "Next video", tint = TvSheetLight) }
                                }
                            }
                            Text(aspectMode.label, color = TvMarigold, fontSize = 11.sp)
                        }

                        // Secondary controls row
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Box {
                                TextButton(
                                    onClick = { showSpeedMenu = true },
                                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                                ) { Text("${speed}x", color = TvSheetLight, fontSize = 11.sp) }
                                DropdownMenu(expanded = showSpeedMenu, onDismissRequest = { showSpeedMenu = false }) {
                                    listOf(0.25f, 0.5f, 0.75f, 1f, 1.25f, 1.5f, 2f, 3f).forEach { s ->
                                        DropdownMenuItem(
                                            text = { Text("${s}x") },
                                            onClick = {
                                                speed = s
                                                exoPlayer.setPlaybackSpeed(s)
                                                showSpeedMenu = false
                                            }
                                        )
                                    }
                                }
                            }
                            IconButton(
                                onClick = {
                                    isLooping = !isLooping
                                    exoPlayer.repeatMode = if (isLooping) Player.REPEAT_MODE_ONE else Player.REPEAT_MODE_OFF
                                },
                                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            ) { Icon(Icons.Default.Repeat, "Loop video", tint = if (isLooping) TvMarigold else TvSheetLight) }

                            IconButton(
                                onClick = {
                                    isMuted = !isMuted
                                    exoPlayer.volume = if (isMuted) 0f else 1f
                                },
                                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            ) { Icon(if (isMuted) Icons.Default.VolumeOff else Icons.Default.VolumeUp, "Mute", tint = TvSheetLight) }

                            IconButton(
                                onClick = {
                                    val all = VideoAspectMode.entries
                                    aspectMode = all[(all.indexOf(aspectMode) + 1) % all.size]
                                },
                                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            ) { Icon(Icons.Default.AspectRatio, "Cycle aspect ratio", tint = TvSheetLight) }

                            if (subtitles.isNotEmpty()) {
                                Box {
                                    IconButton(
                                        onClick = { showSubtitleMenu = true },
                                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    ) { Icon(Icons.Default.Subtitles, "Subtitles", tint = if (selectedSubId != null) TvMarigold else TvSheetLight) }
                                    DropdownMenu(expanded = showSubtitleMenu, onDismissRequest = { showSubtitleMenu = false }) {
                                        DropdownMenuItem(text = { Text("Subtitles Off") }, onClick = { selectedSubId = null; showSubtitleMenu = false })
                                        subtitles.forEach { tr ->
                                            DropdownMenuItem(
                                                text = { Text(tr.name) },
                                                onClick = { selectedSubId = tr.id; showSubtitleMenu = false }
                                            )
                                        }
                                    }
                                }
                            }

                            IconButton(
                                onClick = {
                                    orientationLocked = !orientationLocked
                                    activity?.requestedOrientation = if (orientationLocked) {
                                        ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                                    } else {
                                        ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                                    }
                                },
                                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            ) { Icon(Icons.Default.ScreenRotation, "Lock landscape orientation", tint = if (orientationLocked) TvMarigold else TvSheetLight) }

                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && activity != null) {
                                IconButton(
                                    onClick = {
                                        val params = PictureInPictureParams.Builder()
                                            .setAspectRatio(Rational(16, 9))
                                            .build()
                                        activity.enterPictureInPictureMode(params)
                                    },
                                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                ) { Icon(Icons.Default.PictureInPictureAlt, "Picture in Picture", tint = TvSheetLight) }
                            }

                            IconButton(
                                onClick = { isControlsLocked = true },
                                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            ) { Icon(Icons.Default.LockOpen, "Lock controls", tint = TvSheetLight) }
                        }
                    } else {
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
                            IconButton(
                                onClick = { isControlsLocked = false },
                                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            ) {
                                Icon(Icons.Default.Lock, "Unlock controls", tint = TvMarigold)
                            }
                        }
                    }
                }
            }
        }
    }
}

@OptIn(UnstableApi::class)
@Composable
fun AudioMedia3Viewer(
    file: FileDto,
    repo: DriveRepository,
    items: List<FileDto>,
    onSelectItem: (FileDto) -> Unit
) {
    val context = LocalContext.current
    val audioQueue = remember(items, file.id) {
        val q = items.filter { it.category == "audio" || it.mimeType.startsWith("audio/") }
        if (q.any { it.id == file.id }) q else listOf(file) + q
    }
    val curIdx = audioQueue.indexOfFirst { it.id == file.id }.coerceAtLeast(0)

    var isPlaying by remember(file.id) { mutableStateOf(true) }
    var currentMs by remember(file.id) { mutableLongStateOf(0L) }
    var durationMs by remember(file.id) { mutableLongStateOf(0L) }
    var speed by remember(file.id) { mutableFloatStateOf(1f) }
    var shuffle by remember { mutableStateOf(false) }
    var repeatMode by remember { mutableIntStateOf(Player.REPEAT_MODE_OFF) }
    var sleepMinutes by remember { mutableIntStateOf(0) }

    val exoPlayer = remember(file.id) {
        val dataSourceFactory = Media3CacheProvider.buildCacheDataSourceFactory(
            context = context,
            okHttpClient = repo.getOkHttpClient(),
            maxCacheMb = repo.prefs.getOfflineCacheLimitMb()
        )
        ExoPlayer.Builder(context)
            .setMediaSourceFactory(DefaultMediaSourceFactory(dataSourceFactory))
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                    .setUsage(C.USAGE_MEDIA)
                    .build(),
                /* handleAudioFocus = */ true
            )
            .setHandleAudioBecomingNoisy(true)
            .build().apply {
                setMediaItem(
                    MediaItem.Builder()
                        .setMediaId(file.id)
                        .setUri(repo.getStreamUrl(file.id))
                        .setMediaMetadata(MediaMetadata.Builder().setTitle(file.name).build())
                        .build()
                )
                prepare()
                playWhenReady = true
            }
    }

    val mediaSession = remember(file.id) {
        MediaSession.Builder(context, exoPlayer)
            .setId("tv_audio_${UUID.randomUUID()}")
            .build()
    }

    DisposableEffect(exoPlayer) {
        val listener = object : Player.Listener {
            override fun onPlaybackStateChanged(state: Int) {
                if (state == Player.STATE_READY) {
                    durationMs = exoPlayer.duration.coerceAtLeast(0L)
                } else if (state == Player.STATE_ENDED) {
                    when {
                        shuffle && audioQueue.size > 1 -> onSelectItem(audioQueue[Random.nextInt(audioQueue.size)])
                        curIdx + 1 < audioQueue.size -> onSelectItem(audioQueue[curIdx + 1])
                        repeatMode == Player.REPEAT_MODE_ALL && audioQueue.isNotEmpty() -> onSelectItem(audioQueue[0])
                    }
                }
            }

            override fun onIsPlayingChanged(playing: Boolean) {
                isPlaying = playing
            }
        }
        exoPlayer.addListener(listener)
        onDispose {
            exoPlayer.removeListener(listener)
            mediaSession.release()
            exoPlayer.release()
        }
    }

    LaunchedEffect(exoPlayer) {
        while (true) {
            currentMs = exoPlayer.currentPosition.coerceAtLeast(0L)
            durationMs = exoPlayer.duration.coerceAtLeast(0L)
            delay(400L)
        }
    }

    LaunchedEffect(sleepMinutes) {
        if (sleepMinutes <= 0) return@LaunchedEffect
        delay(sleepMinutes * 60_000L)
        exoPlayer.pause()
        sleepMinutes = 0
    }

    Box(modifier = Modifier.fillMaxSize().background(Color.Black).padding(24.dp), contentAlignment = Alignment.Center) {
        Surface(shape = RoundedCornerShape(16.dp), color = TvSheet, modifier = Modifier.fillMaxWidth()) {
            Column(modifier = Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Surface(shape = RoundedCornerShape(10.dp), color = TvFog, modifier = Modifier.size(56.dp)) {
                        Box(contentAlignment = Alignment.Center) {
                            Icon(Icons.Default.AudioFile, contentDescription = null, tint = TvInk, modifier = Modifier.size(30.dp))
                        }
                    }
                    Column(modifier = Modifier.weight(1f)) {
                        Text(file.name, fontSize = 15.sp, fontWeight = FontWeight.Bold, color = TvInk)
                        Text("${formatBytes(file.size)} • Track ${curIdx + 1} of ${audioQueue.size}", fontSize = 12.sp, color = TvSlate)
                    }
                }

                val sliderMax = durationMs.coerceAtLeast(1L).toFloat()
                Slider(
                    value = currentMs.toFloat().coerceIn(0f, sliderMax),
                    onValueChange = { exoPlayer.seekTo(it.toLong()) },
                    valueRange = 0f..sliderMax,
                    modifier = Modifier.semantics {
                        contentDescription = "Audio seek bar ${formatMediaTime(currentMs)} of ${formatMediaTime(durationMs)}"
                    }
                )
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(formatMediaTime(currentMs), fontSize = 11.sp, color = TvSlate)
                    Text(formatMediaTime(durationMs), fontSize = 11.sp, color = TvSlate)
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceEvenly,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    IconButton(
                        onClick = { shuffle = !shuffle },
                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    ) { Icon(Icons.Default.Shuffle, "Shuffle audio", tint = if (shuffle) TvMarigold else TvSlate) }

                    IconButton(
                        onClick = { if (curIdx > 0) onSelectItem(audioQueue[curIdx - 1]) },
                        enabled = curIdx > 0,
                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    ) { Icon(Icons.Default.SkipPrevious, "Previous track", tint = TvInk) }

                    FilledIconButton(
                        onClick = { if (exoPlayer.isPlaying) exoPlayer.pause() else exoPlayer.play() },
                        modifier = Modifier.size(56.dp)
                    ) {
                        Icon(
                            if (isPlaying) Icons.Default.Pause else Icons.Default.PlayArrow,
                            contentDescription = if (isPlaying) "Pause" else "Play"
                        )
                    }

                    IconButton(
                        onClick = { if (curIdx + 1 < audioQueue.size) onSelectItem(audioQueue[curIdx + 1]) },
                        enabled = curIdx + 1 < audioQueue.size,
                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    ) { Icon(Icons.Default.SkipNext, "Next track", tint = TvInk) }

                    IconButton(
                        onClick = {
                            repeatMode = when (repeatMode) {
                                Player.REPEAT_MODE_OFF -> Player.REPEAT_MODE_ALL
                                Player.REPEAT_MODE_ALL -> Player.REPEAT_MODE_ONE
                                else -> Player.REPEAT_MODE_OFF
                            }
                            exoPlayer.repeatMode = repeatMode
                        },
                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    ) {
                        Icon(
                            if (repeatMode == Player.REPEAT_MODE_ONE) Icons.Default.RepeatOne else Icons.Default.Repeat,
                            contentDescription = "Repeat mode",
                            tint = if (repeatMode != Player.REPEAT_MODE_OFF) TvMarigold else TvSlate
                        )
                    }
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    TextButton(
                        onClick = {
                            speed = when (speed) {
                                1f -> 1.25f
                                1.25f -> 1.5f
                                1.5f -> 2f
                                else -> 1f
                            }
                            exoPlayer.setPlaybackSpeed(speed)
                        },
                        modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                    ) { Text("Speed: ${speed}x", fontSize = 12.sp) }

                    TextButton(
                        onClick = {
                            sleepMinutes = when (sleepMinutes) {
                                0 -> 15
                                15 -> 30
                                30 -> 60
                                else -> 0
                            }
                        },
                        modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                    ) {
                        Text(if (sleepMinutes == 0) "Sleep: Off" else "Sleep: ${sleepMinutes}m", fontSize = 12.sp)
                    }
                }
            }
        }
    }
}

fun formatMediaTime(ms: Long): String {
    val totalSec = (ms / 1000L).coerceAtLeast(0L)
    val hrs = totalSec / 3600L
    val mins = (totalSec % 3600L) / 60L
    val secs = totalSec % 60L
    return if (hrs > 0) String.format("%d:%02d:%02d", hrs, mins, secs)
    else String.format("%d:%02d", mins, secs)
}
