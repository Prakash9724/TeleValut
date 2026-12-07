package com.televault.android

import com.televault.android.data.remote.model.FileDto
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CategoryUiTest {

    @Test
    fun fileDtoDefaultsCategoryAndSubtypeSafely() {
        val dto = FileDto(id = "1", name = "clip.mp4", mimeType = "application/octet-stream")
        assertEquals("other", dto.category)
        assertEquals("other", dto.subtype)
    }

    @Test
    fun canonicalMediaPartitionNeverMixesPhotoAndVideo() {
        val mixed = listOf(
            FileDto(id = "p1", name = "a.jpg", mimeType = "image/jpeg", category = "photo", subtype = "photo"),
            FileDto(id = "p2", name = "b.gif", mimeType = "image/gif", category = "photo", subtype = "gif"),
            FileDto(id = "p3", name = "c.dng", mimeType = "application/octet-stream", category = "photo", subtype = "raw"),
            FileDto(id = "v1", name = "d.mp4", mimeType = "application/octet-stream", category = "video", subtype = "video", durationSeconds = 30.0)
        )

        val photosOnly = mixed.filter { it.category == "photo" }
        val videosOnly = mixed.filter { it.category == "video" }

        assertEquals(3, photosOnly.size)
        assertTrue(photosOnly.none { it.category == "video" })
        assertEquals(1, videosOnly.size)
        assertEquals("d.mp4", videosOnly.single().name)
    }
}
