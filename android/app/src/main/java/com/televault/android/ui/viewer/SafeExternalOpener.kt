package com.televault.android.ui.viewer

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import com.televault.android.data.remote.model.FileDto
import java.io.File

sealed class OpenValidationResult {
    data object Ready : OpenValidationResult()
    data class Fallback(val reason: String, val allowOpenWith: Boolean = true) : OpenValidationResult()
}

object SafeExternalOpener {

    private val EXT_MIME_MAP = mapOf(
        "pdf" to "application/pdf",
        "doc" to "application/msword",
        "docx" to "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" to "application/vnd.ms-excel",
        "xlsx" to "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" to "application/vnd.ms-powerpoint",
        "pptx" to "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "txt" to "text/plain",
        "log" to "text/plain",
        "md" to "text/markdown",
        "csv" to "text/csv",
        "json" to "application/json",
        "xml" to "application/xml",
        "yaml" to "text/yaml",
        "yml" to "text/yaml",
        "epub" to "application/epub+zip",
        "zip" to "application/zip",
        "rar" to "application/vnd.rar",
        "7z" to "application/x-7z-compressed",
        "tar" to "application/x-tar",
        "gz" to "application/gzip",
        "apk" to "application/vnd.android.package-archive",
        "mp3" to "audio/mpeg",
        "m4a" to "audio/mp4",
        "wav" to "audio/wav",
        "ogg" to "audio/ogg",
        "mp4" to "video/mp4",
        "mkv" to "video/x-matroska",
        "webm" to "video/webm"
    )

    fun resolveSafeMimeType(fileName: String, declaredMime: String?): String {
        val cleaned = declaredMime?.trim()?.lowercase().orEmpty()
        if (cleaned.isNotEmpty() && cleaned != "application/octet-stream" && cleaned != "*/*") {
            return cleaned
        }
        val ext = fileName.substringAfterLast('.', "").lowercase()
        if (ext.isNotEmpty()) {
            EXT_MIME_MAP[ext]?.let { return it }
            runCatching {
                MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)
            }.getOrNull()?.takeIf { it.isNotBlank() }?.let { return it }
        }
        return "*/*"
    }

    fun validateRemoteFileForInAppOpen(file: FileDto): OpenValidationResult {
        if (file.isMissing) {
            return OpenValidationResult.Fallback(
                reason = "This file is missing or was removed from Telegram.",
                allowOpenWith = false
            )
        }
        if (file.size <= 0L) {
            return OpenValidationResult.Fallback(
                reason = "This file is empty (0 bytes) and has no readable content.",
                allowOpenWith = false
            )
        }
        return OpenValidationResult.Ready
    }

    fun openLocalFile(
        context: Context,
        file: FileDto,
        localFile: File
    ): Result<Unit> {
        return try {
            if (!localFile.exists() || localFile.length() <= 0L) {
                return Result.failure(IllegalStateException("Downloaded file is empty or missing on device."))
            }
            val uri = FileProvider.getUriForFile(
                context,
                "${context.packageName}.fileprovider",
                localFile
            )
            val resolvedMime = resolveSafeMimeType(file.name, file.mimeType)
            val viewIntent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, resolvedMime)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                if (context !is android.app.Activity) {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
            }
            val chooser = Intent.createChooser(viewIntent, "Open ${file.name} with").apply {
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                if (context !is android.app.Activity) {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
            }
            context.startActivity(chooser)
            Result.success(Unit)
        } catch (_: ActivityNotFoundException) {
            Result.failure(IllegalStateException("No app installed on this device can open ${file.name}."))
        } catch (e: IllegalArgumentException) {
            Result.failure(IllegalStateException("Cannot share file URI safely (${e.message ?: "FileProvider error"})."))
        } catch (t: Throwable) {
            Result.failure(IllegalStateException(t.localizedMessage ?: "Failed to open external app."))
        }
    }
}
