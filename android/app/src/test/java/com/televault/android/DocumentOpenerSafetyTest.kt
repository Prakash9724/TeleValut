package com.televault.android

import com.televault.android.data.remote.model.FileDto
import com.televault.android.sync.VideoThumbHelper
import com.televault.android.ui.viewer.OpenValidationResult
import com.televault.android.ui.viewer.SafeExternalOpener
import com.televault.android.util.LocalCrashLogger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DocumentOpenerSafetyTest {

    @Test
    fun all13DocumentTypesResolveValidMimeTypesWithoutCrash() {
        val cases = listOf(
            "report.pdf" to "application/octet-stream",
            "letter.docx" to "application/octet-stream",
            "sheet.xlsx" to "application/octet-stream",
            "deck.pptx" to "application/octet-stream",
            "notes.txt" to "application/octet-stream",
            "table.csv" to "application/octet-stream",
            "config.json" to "application/octet-stream",
            "readme.md" to "application/octet-stream",
            "archive.zip" to "application/octet-stream",
            "build.apk" to "application/octet-stream",
            "track.mp3" to "application/octet-stream",
            "book.epub" to "application/octet-stream",
            "blob_without_known_ext.xyz" to "application/octet-stream"
        )
        cases.forEach { (name, mime) ->
            val resolved = SafeExternalOpener.resolveSafeMimeType(name, mime)
            assertTrue("Expected non-blank MIME for $name", resolved.isNotBlank())
        }
        assertEquals("application/pdf", SafeExternalOpener.resolveSafeMimeType("report.pdf", "application/octet-stream"))
        assertEquals("text/csv", SafeExternalOpener.resolveSafeMimeType("table.csv", null))
        assertEquals("*/*", SafeExternalOpener.resolveSafeMimeType("no_extension", ""))
    }

    @Test
    fun edgeCaseValidationGuards0ByteAndMissingFiles() {
        val zeroByte = FileDto(id = "z1", name = "empty.pdf", size = 0L, mimeType = "application/pdf")
        assertTrue(SafeExternalOpener.validateRemoteFileForInAppOpen(zeroByte) is OpenValidationResult.Fallback)

        val missingFile = FileDto(id = "m1", name = "gone.docx", size = 12345L, isMissing = true)
        assertTrue(SafeExternalOpener.validateRemoteFileForInAppOpen(missingFile) is OpenValidationResult.Fallback)

        val normalDoc = FileDto(id = "d1", name = "valid.pdf", size = 4096L, mimeType = "application/pdf")
        assertEquals(OpenValidationResult.Ready, SafeExternalOpener.validateRemoteFileForInAppOpen(normalDoc))
    }

    @Test
    fun videoThumbHelperIdentifiesVideoContainersReliably() {
        assertTrue(VideoThumbHelper.isLikelyVideo("camera_clip.mp4", "application/octet-stream"))
        assertTrue(VideoThumbHelper.isLikelyVideo("movie.mkv", null))
        assertTrue(VideoThumbHelper.isLikelyVideo("stream", "video/quicktime"))
        assertFalse(VideoThumbHelper.isLikelyVideo("document.pdf", "application/pdf"))
        assertFalse(VideoThumbHelper.isLikelyVideo("notes.txt", "text/plain"))
    }

    @Test
    fun crashLoggerSanitizesUrlsTokensAndDevicePaths() {
        val raw = "Failed opening /storage/emulated/0/Download/secret.pdf from https://api.example.com/token?a=1 using Bearer eyJhbGciOi"
        val clean = LocalCrashLogger.sanitizeText(raw)
        assertFalse(clean.contains("/storage/"))
        assertFalse(clean.contains("api.example.com"))
        assertFalse(clean.contains("eyJhbGciOi"))
        assertTrue(clean.contains("<path>"))
        assertTrue(clean.contains("<url>"))
        assertTrue(clean.contains("Bearer <redacted>"))
    }
}
