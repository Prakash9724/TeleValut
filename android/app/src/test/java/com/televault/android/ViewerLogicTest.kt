package com.televault.android

import com.televault.android.data.remote.model.FileDto
import com.televault.android.ui.viewer.CastExtensionPoint
import com.televault.android.ui.viewer.VideoAspectMode
import com.televault.android.ui.viewer.formatMediaTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class ViewerLogicTest {

    @Test
    fun formatMediaTimeFormatsMinutesAndHours() {
        assertEquals("0:00", formatMediaTime(0L))
        assertEquals("1:05", formatMediaTime(65_000L))
        assertEquals("1:02:03", formatMediaTime(3_723_000L))
    }

    @Test
    fun aspectModesCoverExpectedPresets() {
        assertEquals(listOf("Fit", "Fill", "Zoom", "16:9", "4:3"), VideoAspectMode.entries.map { it.label })
    }

    @Test
    fun castExtensionPointDefaultsUnavailable() {
        val hook = object : CastExtensionPoint {}
        assertFalse(hook.isCastAvailable())
        hook.castMedia(FileDto(id = "v1", name = "clip.mp4", mimeType = "video/mp4"))
    }
}
