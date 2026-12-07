package com.televault.android.sync

/**
 * Pure notification throttling and formatting helpers for Device Photo Backup.
 * Guarantees:
 * - A long backup run emits a throttled ongoing notification (single ID, updated at >= minIntervalMs cadence)
 * - Exactly one summary notification is emitted on completion ("1,240 files backed up, 3 need attention").
 * - Never one notification per file.
 */
object BackupNotificationFormatter {

    fun classifyErrorCode(rawError: String?): String {
        val text = (rawError ?: "").lowercase()
        return when {
            listOf("permission", "eacces", "denied", "read_media", "403").any { it in text } -> "no_permission"
            listOf("too large", "size", "413", "exceeds").any { it in text } -> "file_too_large"
            listOf("flood", "wait", "429", "rate", "telegram").any { it in text } -> "telegram_wait"
            listOf("network", "timeout", "connection", "socket", "offline", "502", "503", "504").any { it in text } -> "network"
            else -> "other"
        }
    }

    fun formatOngoingText(processed: Int, total: Int, currentFileName: String?): String {
        val countLabel = if (total > 0) "($processed/$total)" else "($processed)"
        return if (!currentFileName.isNullOrBlank()) {
            "Backing up $currentFileName $countLabel"
        } else {
            "Backing up media $countLabel"
        }
    }

    fun formatCompletionSummary(backedUpCount: Int, failedCount: Int, skippedCount: Int): String {
        val formatted = "%,d".format(backedUpCount)
        return when {
            failedCount > 0 -> "$formatted files backed up, $failedCount need attention"
            skippedCount > 0 -> "$formatted files backed up ($skippedCount skipped)"
            backedUpCount == 0 -> "Everything is up to date"
            else -> "$formatted files backed up"
        }
    }
}

class NotificationThrottleController(
    private val minIntervalMs: Long = 250L
) {
    private var lastEmitMs: Long = Long.MIN_VALUE

    fun shouldEmitOngoing(nowMs: Long, force: Boolean = false): Boolean {
        if (force || lastEmitMs == Long.MIN_VALUE || nowMs - lastEmitMs >= minIntervalMs) {
            lastEmitMs = nowMs
            return true
        }
        return false
    }

    fun reset() {
        lastEmitMs = Long.MIN_VALUE
    }
}
