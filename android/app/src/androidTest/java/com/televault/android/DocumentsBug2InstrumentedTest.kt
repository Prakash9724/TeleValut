package com.televault.android

import android.graphics.Color
import android.graphics.Paint
import android.graphics.pdf.PdfDocument
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import com.televault.android.data.remote.model.FileDto
import com.televault.android.ui.theme.TeleVaultTheme
import com.televault.android.ui.viewer.OpenValidationResult
import com.televault.android.ui.viewer.SafeExternalOpener
import com.televault.android.util.LocalCrashLogger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import java.io.File
import java.io.FileOutputStream

class DocumentsBug2InstrumentedTest {

    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun all13FileTypesEdgeCasesPdfRenderer20CyclesAndCrashLoggerPassWithoutCrash() {
        val ctx = rule.activity.applicationContext

        // 1. Real PdfRenderer stress test: create a 2-page PDF and render + reopen 20 cycles
        val pdfFile = File(ctx.cacheDir, "bug2_test_doc.pdf")
        val doc = PdfDocument()
        repeat(2) { pageNum ->
            val info = PdfDocument.PageInfo.Builder(400, 600, pageNum + 1).create()
            val page = doc.startPage(info)
            val paint = Paint().apply { color = Color.BLACK; textSize = 24f }
            page.canvas.drawText("TeleVault Page ${pageNum + 1}", 40f, 80f, paint)
            doc.finishPage(page)
        }
        FileOutputStream(pdfFile).use { doc.writeTo(it) }
        doc.close()

        repeat(20) { cycle ->
            val pfd = ParcelFileDescriptor.open(pdfFile, ParcelFileDescriptor.MODE_READ_ONLY)
            val renderer = PdfRenderer(pfd)
            assertEquals(2, renderer.pageCount)
            renderer.openPage(cycle % 2).use { p ->
                val bmp = android.graphics.Bitmap.createBitmap(400, 600, android.graphics.Bitmap.Config.ARGB_8888)
                p.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                assertTrue(!bmp.isRecycled)
            }
            renderer.close()
            pfd.close()
        }
        pdfFile.delete()

        // 2. Corrupt PDF safely returns error without uncaught crash
        val corruptPdf = File(ctx.cacheDir, "bug2_corrupt.pdf").apply {
            writeBytes("NOT_A_PDF_HEADER".toByteArray())
        }
        val corruptFailed = runCatching {
            ParcelFileDescriptor.open(corruptPdf, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
                PdfRenderer(pfd).close()
            }
        }.isFailure
        assertTrue(corruptFailed)
        corruptPdf.delete()

        // 3. Test all 13 file types + edge cases through validation & Compose fallback UI
        val types = listOf(
            FileDto(id = "t1", name = "a.pdf", size = 1024L, mimeType = "application/pdf", subtype = "pdf"),
            FileDto(id = "t2", name = "b.docx", size = 1024L, mimeType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
            FileDto(id = "t3", name = "c.xlsx", size = 1024L, mimeType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
            FileDto(id = "t4", name = "d.pptx", size = 1024L, mimeType = "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
            FileDto(id = "t5", name = "e.txt", size = 1024L, mimeType = "text/plain", subtype = "text"),
            FileDto(id = "t6", name = "f.csv", size = 1024L, mimeType = "text/csv", subtype = "text"),
            FileDto(id = "t7", name = "g.json", size = 1024L, mimeType = "application/json", subtype = "code"),
            FileDto(id = "t8", name = "h.md", size = 1024L, mimeType = "text/markdown", subtype = "text"),
            FileDto(id = "t9", name = "i.zip", size = 1024L, mimeType = "application/zip", category = "archive"),
            FileDto(id = "t10", name = "j.apk", size = 1024L, mimeType = "application/vnd.android.package-archive"),
            FileDto(id = "t11", name = "k.mp3", size = 1024L, mimeType = "audio/mpeg", category = "audio"),
            FileDto(id = "t12", name = "l.epub", size = 1024L, mimeType = "application/epub+zip"),
            FileDto(id = "t13", name = "noext_unknown", size = 1024L, mimeType = "application/octet-stream"),
            FileDto(id = "e1", name = "zero.pdf", size = 0L, mimeType = "application/pdf"),
            FileDto(id = "e2", name = "missing.docx", size = 500L, isMissing = true),
            FileDto(id = "e3", name = "huge_300mb.log", size = 300_000_000L, mimeType = "text/plain"),
            FileDto(id = "e4", name = "huge_500mb.zip", size = 500_000_000L, mimeType = "application/zip")
        )

        var activeIdx by mutableIntStateOf(0)
        rule.setContent {
            TeleVaultTheme {
                val f = types[activeIdx]
                val v = SafeExternalOpener.validateRemoteFileForInAppOpen(f)
                Column(modifier = Modifier.fillMaxSize().padding(16.dp)) {
                    Text(f.name)
                    Text(if (v is OpenValidationResult.Fallback) v.reason else "Ready:${SafeExternalOpener.resolveSafeMimeType(f.name, f.mimeType)}")
                }
            }
        }

        types.indices.forEach { idx ->
            rule.runOnUiThread { activeIdx = idx }
            rule.waitForIdle()
            rule.onNodeWithText(types[idx].name).assertIsDisplayed()
        }

        // 4. LocalCrashLogger records, sanitizes, reads and clears cleanly
        LocalCrashLogger.recordCrash(ctx, RuntimeException("Canvas error on /storage/emulated/0/foo.pdf"))
        val recorded = LocalCrashLogger.readLastCrash(ctx)
        assertNotNull(recorded)
        assertTrue(recorded!!.summary.contains("<path>"))
        LocalCrashLogger.clearLastCrash(ctx)
    }
}
