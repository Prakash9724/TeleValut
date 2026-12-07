package com.televault.android.sync

import android.content.ContentResolver
import android.content.ContentUris
import android.content.Context
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.provider.OpenableColumns
import com.televault.android.data.local.MediaBackupEntity
import java.security.MessageDigest

data class LocalFileMeta(
    val uri: Uri,
    val fileName: String,
    val mimeType: String,
    val sizeBytes: Long
)

data class DeviceAlbum(
    val bucketName: String,
    val itemCount: Int,
    val totalBytes: Long
)

object MediaStoreScanner {

    fun scanDeviceAlbums(
        context: Context,
        includePhotos: Boolean = true,
        includeVideos: Boolean = true
    ): List<DeviceAlbum> {
        val counts = linkedMapOf<String, Pair<Int, Long>>()
        val resolver = context.contentResolver

        fun collect(uri: Uri) {
            val projection = mutableListOf(
                MediaStore.MediaColumns.BUCKET_DISPLAY_NAME,
                MediaStore.MediaColumns.SIZE
            ).apply {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    add(MediaStore.MediaColumns.IS_PENDING)
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    add(MediaStore.MediaColumns.IS_TRASHED)
                }
            }.toTypedArray()

            resolver.query(uri, projection, null, null, null)?.use { cursor ->
                val bucketIdx = cursor.getColumnIndex(MediaStore.MediaColumns.BUCKET_DISPLAY_NAME)
                val sizeIdx = cursor.getColumnIndex(MediaStore.MediaColumns.SIZE)
                val pendingIdx = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    cursor.getColumnIndex(MediaStore.MediaColumns.IS_PENDING)
                } else -1
                val trashedIdx = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    cursor.getColumnIndex(MediaStore.MediaColumns.IS_TRASHED)
                } else -1

                while (cursor.moveToNext()) {
                    if (pendingIdx >= 0 && cursor.getInt(pendingIdx) == 1) continue
                    if (trashedIdx >= 0 && cursor.getInt(trashedIdx) == 1) continue
                    val size = if (sizeIdx >= 0) cursor.getLong(sizeIdx) else 0L
                    if (size <= 0L) continue
                    val bucket = (if (bucketIdx >= 0) cursor.getString(bucketIdx) else null)
                        ?.takeIf { it.isNotBlank() } ?: "Other"
                    val prev = counts[bucket] ?: (0 to 0L)
                    counts[bucket] = (prev.first + 1) to (prev.second + size)
                }
            }
        }

        if (includePhotos) collect(MediaStore.Images.Media.EXTERNAL_CONTENT_URI)
        if (includeVideos) collect(MediaStore.Video.Media.EXTERNAL_CONTENT_URI)

        return counts.entries
            .map { (name, pair) -> DeviceAlbum(name, pair.first, pair.second) }
            .sortedWith(
                compareByDescending<DeviceAlbum> { it.bucketName.equals("Camera", ignoreCase = true) }
                    .thenByDescending { it.itemCount }
            )
    }

    fun scanGalleryMedia(
        context: Context,
        includePhotos: Boolean = true,
        includeVideos: Boolean = true,
        allowedBuckets: Set<String>? = null,
        minDateAddedSec: Long = 0L,
        maxFileSizeBytes: Long = 0L
    ): List<MediaBackupEntity> {
        val items = mutableListOf<MediaBackupEntity>()
        val resolver = context.contentResolver

        if (includePhotos) {
            items += queryCollection(
                resolver = resolver,
                collectionUri = MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
                fallbackMime = "image/jpeg",
                defaultExt = ".jpg",
                allowedBuckets = allowedBuckets,
                minDateAddedSec = minDateAddedSec,
                maxFileSizeBytes = maxFileSizeBytes
            )
        }

        if (includeVideos) {
            items += queryCollection(
                resolver = resolver,
                collectionUri = MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
                fallbackMime = "video/mp4",
                defaultExt = ".mp4",
                allowedBuckets = allowedBuckets,
                minDateAddedSec = minDateAddedSec,
                maxFileSizeBytes = maxFileSizeBytes
            )
        }

        return items.sortedByDescending { it.dateAddedSec }
    }

    private fun queryCollection(
        resolver: ContentResolver,
        collectionUri: Uri,
        fallbackMime: String,
        defaultExt: String,
        allowedBuckets: Set<String>?,
        minDateAddedSec: Long,
        maxFileSizeBytes: Long
    ): List<MediaBackupEntity> {
        val result = mutableListOf<MediaBackupEntity>()
        val projection = mutableListOf(
            MediaStore.MediaColumns._ID,
            MediaStore.MediaColumns.DISPLAY_NAME,
            MediaStore.MediaColumns.MIME_TYPE,
            MediaStore.MediaColumns.SIZE,
            MediaStore.MediaColumns.DATE_ADDED,
            MediaStore.MediaColumns.BUCKET_DISPLAY_NAME
        ).apply {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                add(MediaStore.MediaColumns.IS_PENDING)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                add(MediaStore.MediaColumns.IS_TRASHED)
            }
        }.toTypedArray()

        val selectionParts = mutableListOf<String>()
        val selectionArgs = mutableListOf<String>()
        if (minDateAddedSec > 0L) {
            selectionParts.add("${MediaStore.MediaColumns.DATE_ADDED} >= ?")
            selectionArgs.add(minDateAddedSec.toString())
        }
        val selection = if (selectionParts.isNotEmpty()) selectionParts.joinToString(" AND ") else null
        val args = if (selectionArgs.isNotEmpty()) selectionArgs.toTypedArray() else null

        val sortOrder = "${MediaStore.MediaColumns.DATE_ADDED} DESC"
        resolver.query(collectionUri, projection, selection, args, sortOrder)?.use { cursor ->
            val idIdx = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns._ID)
            val nameIdx = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DISPLAY_NAME)
            val mimeIdx = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.MIME_TYPE)
            val sizeIdx = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.SIZE)
            val dateIdx = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DATE_ADDED)
            val bucketIdx = cursor.getColumnIndex(MediaStore.MediaColumns.BUCKET_DISPLAY_NAME)
            val pendingIdx = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                cursor.getColumnIndex(MediaStore.MediaColumns.IS_PENDING)
            } else -1
            val trashedIdx = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                cursor.getColumnIndex(MediaStore.MediaColumns.IS_TRASHED)
            } else -1

            val normalizedBuckets = allowedBuckets?.map { it.lowercase() }?.toSet()

            while (cursor.moveToNext()) {
                if (pendingIdx >= 0 && cursor.getInt(pendingIdx) == 1) continue
                if (trashedIdx >= 0 && cursor.getInt(trashedIdx) == 1) continue

                val size = cursor.getLong(sizeIdx)
                if (size <= 0L) continue
                if (maxFileSizeBytes > 0L && size > maxFileSizeBytes) continue

                val bucketName = (if (bucketIdx >= 0) cursor.getString(bucketIdx) else null) ?: "Other"
                if (!normalizedBuckets.isNullOrEmpty() && bucketName.lowercase() !in normalizedBuckets) {
                    continue
                }

                val id = cursor.getLong(idIdx)
                val name = cursor.getString(nameIdx) ?: "media_${id}$defaultExt"
                val mime = cursor.getString(mimeIdx) ?: fallbackMime
                val dateAdded = cursor.getLong(dateIdx)
                val itemUri = ContentUris.withAppendedId(collectionUri, id)

                result.add(
                    MediaBackupEntity(
                        localUri = itemUri.toString(),
                        mediaStoreId = id,
                        fileName = name,
                        mimeType = mime,
                        sizeBytes = size,
                        dateAddedSec = dateAdded,
                        bucketName = bucketName
                    )
                )
            }
        }
        return result
    }

    fun inspectOpenableUri(context: Context, uri: Uri): LocalFileMeta? {
        val resolver = context.contentResolver
        val mime = resolver.getType(uri) ?: "application/octet-stream"
        var name = "upload_${System.currentTimeMillis()}"
        var size = 0L

        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)
            ?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (nameIdx >= 0) {
                        cursor.getString(nameIdx)?.takeIf { it.isNotBlank() }?.let { name = it }
                    }
                    if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                        size = cursor.getLong(sizeIdx)
                    }
                }
            }

        if (size <= 0L) {
            resolver.openAssetFileDescriptor(uri, "r")?.use { afd ->
                if (afd.length > 0) size = afd.length
            }
        }

        return if (size > 0L) LocalFileMeta(uri, name, mime, size) else null
    }

    fun computeSha256(resolver: ContentResolver, uri: Uri): String? {
        return try {
            val digest = MessageDigest.getInstance("SHA-256")
            val buffer = ByteArray(64 * 1024)
            resolver.openInputStream(uri)?.use { input ->
                var read = input.read(buffer)
                while (read != -1) {
                    digest.update(buffer, 0, read)
                    read = input.read(buffer)
                }
            } ?: return null
            digest.digest().joinToString("") { "%02x".format(it) }
        } catch (_: Exception) {
            null
        }
    }
}
