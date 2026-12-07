package com.televault.android

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import com.televault.android.data.remote.model.SyncItemDto
import com.televault.android.data.remote.model.SyncRunDto
import com.televault.android.ui.screens.formatRunSummaryLine
import com.televault.android.ui.theme.TeleVaultTheme
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class SyncP5InstrumentedTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun runSummaryFormatsCompactly() {
        val summary = formatRunSummaryLine(
            SyncRunDto(
                id = "r-test",
                source = "Camera",
                type = "device",
                startedAt = "2026-12-05T10:00:00Z",
                syncedCount = 500,
                photoCount = 480,
                videoCount = 20,
                failedCount = 2,
                bytesTotal = 1024L * 1024L * 512L,
                durationSeconds = 180
            )
        )
        assertTrue(summary.contains("500 files synced (480 photos, 20 videos), 2 failed"))
        composeRule.setContent {
            TeleVaultTheme {
                androidx.compose.material3.Text(summary)
            }
        }
        composeRule.onNodeWithText(summary).assertExists()
    }
}
