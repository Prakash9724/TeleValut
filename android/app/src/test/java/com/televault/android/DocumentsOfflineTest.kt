package com.televault.android

import com.google.gson.Gson
import com.televault.android.data.local.OfflineDocumentEntity
import com.televault.android.data.remote.model.FileDto
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class DocumentsOfflineTest {

    private val gson = Gson()

    @Test
    fun offlineEntityPreservesCanonicalDocumentMetadata() {
        val dto = FileDto(
            id = "doc-1",
            name = "architecture.pdf",
            size = 4096L,
            mimeType = "application/pdf",
            category = "document",
            subtype = "pdf",
            folderPath = "My Drive / Specs",
            isShared = true,
            partsCount = 2,
            source = "imported"
        )
        val json = gson.toJson(dto)
        val entity = OfflineDocumentEntity(
            fileId = dto.id,
            name = dto.name,
            mimeType = dto.mimeType,
            category = dto.category,
            subtype = dto.subtype,
            size = dto.size,
            localPath = "/data/user/0/com.televault.android/files/offline_docs/doc-1_architecture.pdf",
            savedAtMs = 1000L,
            lastAccessedMs = 1000L,
            jsonPayload = json
        )

        val restored = gson.fromJson(entity.jsonPayload, FileDto::class.java)
        assertEquals("document", restored.category)
        assertEquals("pdf", restored.subtype)
        assertEquals("My Drive / Specs", restored.folderPath)
        assertTrue(restored.isShared)
        assertEquals(2, restored.partsCount)
        assertEquals("imported", restored.source)
    }

    @Test
    fun offlineDocumentListFilterExcludesNonMatchingSubtypes() {
        val docs = listOf(
            FileDto(id = "1", name = "a.pdf", mimeType = "application/pdf", category = "document", subtype = "pdf"),
            FileDto(id = "2", name = "b.docx", mimeType = "application/msword", category = "document", subtype = "word"),
            FileDto(id = "3", name = "c.zip", mimeType = "application/zip", category = "archive", subtype = "archive")
        )
        val pdfOnly = docs.filter { it.category == "document" && it.subtype == "pdf" }
        assertEquals(listOf("a.pdf"), pdfOnly.map { it.name })
    }
}
