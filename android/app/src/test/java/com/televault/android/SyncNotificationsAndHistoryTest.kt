package com.televault.android

import com.televault.android.data.remote.model.SyncRunDto
import com.televault.android.sync.BackupNotificationFormatter
import com.televault.android.sync.NotificationThrottleController
import com.televault.android.ui.screens.formatRunSummaryLine
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SyncNotificationsAndHistoryTest {

    @Test
    fun longRunProducesHandfulOfNotificationsNotThousands() {
        val controller = NotificationThrottleController(minIntervalMs = 250L)
        var ongoingEmitted = 0

        // Simulate 2,500 files processed over ~2.5 seconds (1ms apart)
        for (i in 1..2500) {
            val nowMs = i.toLong()
            if (controller.shouldEmitOngoing(nowMs, force = i == 1)) {
                ongoingEmitted += 1
            }
        }
        // Only ~10 throttled ongoing updates + 1 completion summary = 11 total notifications, never 2,500
        assertTrue("Expected <= 20 ongoing updates, got $ongoingEmitted", ongoingEmitted in 5..20)
        val summary = BackupNotificationFormatter.formatCompletionSummary(1240, 3, 0)
        assertEquals("1,240 files backed up, 3 need attention", summary)
    }

    @Test
    fun classifiesErrorCodesAndFormatsRunSummaryLine() {
        assertEquals("no_permission", BackupNotificationFormatter.classifyErrorCode("READ_MEDIA permission denied"))
        assertEquals("file_too_large", BackupNotificationFormatter.classifyErrorCode("File too large (> 2GB)"))
        assertEquals("telegram_wait", BackupNotificationFormatter.classifyErrorCode("Telegram FloodWait 30s"))
        assertEquals("network", BackupNotificationFormatter.classifyErrorCode("Socket timeout"))

        val line = formatRunSummaryLine(
            SyncRunDto(
                id = "r1",
                source = "OnePlus 12",
                type = "device",
                startedAt = "2026-12-05T10:42:00Z",
                syncedCount = 1240,
                photoCount = 1212,
                videoCount = 28,
                failedCount = 3,
                bytesTotal = 2_254_857_830L,
                durationSeconds = 360
            )
        )
        assertTrue(line.contains("1,240 files synced (1,212 photos, 28 videos), 3 failed"))
        assertTrue(line.contains("6 min"))
    }
}
