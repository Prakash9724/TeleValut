package com.televault.android.sync

import android.content.Context
import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.net.Uri
import java.io.ByteArrayOutputStream
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Extracts a representative JPEG video frame locally on-device right after upload
 * so video thumbnails appear immediately even if server ffmpeg/tail-bytes take time.
 */
object VideoThumbHelper {

    private val VIDEO_EXTENSIONS = setOf(
        "mp4", "m4v", "mov", "mkv", "webm", "avi", "3gp", "mpeg", "mpg", "ts", "mts"
    )

    const val MAX_UPLOAD_BYTES = 512 * 1024

    fun isLikelyVideo(fileName: String, mimeType: String?): Boolean {
        val m = (mimeType ?: "").lowercase()
        if (m.startsWith("video/")) return true
        val ext = fileName.substringAfterLast('.', "").lowercase()
        return ext in VIDEO_EXTENSIONS
    }

    fun extractFrameJpeg(context: Context, uri: Uri, maxDimPx: Int = 720): ByteArray? {
        val retriever = MediaMetadataRetriever()
        var frame: Bitmap? = null
        var scaled: Bitmap? = null
        return try {
            retriever.setDataSource(context, uri)
            val durationMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
                ?.toLongOrNull()
                ?.coerceAtLeast(0L)
                ?: 0L

            val seekUs = if (durationMs > 200L) {
                (durationMs * 100L).coerceIn(200_000L, 3_000_000L)
            } else {
                0L
            }

            frame = retriever.getFrameAtTime(seekUs, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
                ?: retriever.getFrameAtTime(0L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
                ?: retriever.getFrameAtTime(-1L)
                ?: return null

            val w = frame.width
            val h = frame.height
            if (w <= 0 || h <= 0) return null

            val targetBitmap = if (max(w, h) > maxDimPx) {
                val scale = maxDimPx.toFloat() / max(w, h).toFloat()
                val nw = (w * scale).roundToInt().coerceAtLeast(1)
                val nh = (h * scale).roundToInt().coerceAtLeast(1)
                scaled = Bitmap.createScaledBitmap(frame, nw, nh, true)
                scaled
            } else {
                frame
            }

            var result: ByteArray? = null
            for (quality in intArrayOf(85, 70, 55, 42)) {
                val baos = ByteArrayOutputStream()
                if (targetBitmap.compress(Bitmap.CompressFormat.JPEG, quality, baos)) {
                    val bytes = baos.toByteArray()
                    if (bytes.size <= MAX_UPLOAD_BYTES) {
                        result = bytes
                        break
                    }
                    result = bytes
                }
            }
            if (result != null && result.size > MAX_UPLOAD_BYTES) null else result
        } catch (_: Throwable) {
            null
        } finally {
            runCatching { retriever.release() }
            if (scaled != null && scaled !== frame) {
                runCatching { scaled.recycle() }
            }
            if (frame != null) {
                runCatching { frame.recycle() }
            }
        }
    }
}
