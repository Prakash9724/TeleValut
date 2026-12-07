package com.televault.android.ui.navigation

import android.net.Uri

object NavRoutes {
    const val DRIVE_PATTERN = "drive?folderId={folderId}"
    const val DRIVE_ROOT = "drive"
    const val PHOTOS = "photos"
    const val DOCUMENTS = "documents"
    const val SYNC = "sync"
    const val SYNC_RUN_DETAIL = "sync/runs/{runId}"
    const val SETTINGS = "settings"
    const val SETTINGS_STORAGE = "settings/storage"
    const val SETTINGS_DEVICES = "settings/devices"
    const val SETTINGS_SESSIONS = "settings/sessions"
    const val SETTINGS_DIAGNOSTICS = "settings/diagnostics"

    fun driveFolder(folderId: String?): String =
        if (folderId.isNullOrBlank()) DRIVE_ROOT else "drive?folderId=${Uri.encode(folderId)}"

    fun syncRunDetail(runId: String): String = "sync/runs/${Uri.encode(runId)}"
}

enum class BackAction {
    CLOSE_OVERLAY,
    CLOSE_VIEWER,
    CLEAR_SELECTION,
    CLOSE_DETAILS,
    CLOSE_SEARCH_OR_FILTERS,
    POP_FOLDER_OR_SUBSCREEN,
    GO_TO_HOME_TAB,
    PROMPT_EXIT,
    ALLOW_SYSTEM_EXIT
}

data class BackPolicySnapshot(
    val hasOpenOverlay: Boolean = false,
    val hasOpenViewer: Boolean = false,
    val hasSelection: Boolean = false,
    val hasDetailsPanel: Boolean = false,
    val hasSearchOrFilters: Boolean = false,
    val canPopBackStackWithinTab: Boolean = false,
    val isHomeTab: Boolean = true,
    val exitArmed: Boolean = false
)

/**
 * Single predictable back-navigation precedence evaluator (rules a through g):
 * a) Close topmost overlay (dialog, popup menu, bottom sheet, keyboard, context menu)
 * b) Leave a viewer / lightbox / video player
 * c) Exit selection mode
 * d) Close details panel, then search / filters
 * e) Go up one level in folder hierarchy or previous sub-destination in back stack
 * f) On a root tab other than Home (Drive), return to Home tab
 * g) On Home root tab: prompt "Press back again to exit" (2s), second back exits
 */
fun resolveBackAction(snapshot: BackPolicySnapshot): BackAction {
    return when {
        snapshot.hasOpenOverlay -> BackAction.CLOSE_OVERLAY
        snapshot.hasOpenViewer -> BackAction.CLOSE_VIEWER
        snapshot.hasSelection -> BackAction.CLEAR_SELECTION
        snapshot.hasDetailsPanel -> BackAction.CLOSE_DETAILS
        snapshot.hasSearchOrFilters -> BackAction.CLOSE_SEARCH_OR_FILTERS
        snapshot.canPopBackStackWithinTab -> BackAction.POP_FOLDER_OR_SUBSCREEN
        !snapshot.isHomeTab -> BackAction.GO_TO_HOME_TAB
        !snapshot.exitArmed -> BackAction.PROMPT_EXIT
        else -> BackAction.ALLOW_SYSTEM_EXIT
    }
}

sealed class DeepLinkTarget {
    data class Drive(val folderId: String? = null) : DeepLinkTarget()
    data object Photos : DeepLinkTarget()
    data object Documents : DeepLinkTarget()
    data object Sync : DeepLinkTarget()
    data object Settings : DeepLinkTarget()
}

fun parseTeleVaultDeepLink(uri: Uri?): DeepLinkTarget? {
    if (uri == null || uri.scheme != "televault") return null
    return when (uri.host?.lowercase()) {
        "drive" -> {
            val folderId = uri.pathSegments.firstOrNull()?.takeIf { it.isNotBlank() }
                ?: uri.getQueryParameter("folderId")?.takeIf { it.isNotBlank() }
            DeepLinkTarget.Drive(folderId)
        }
        "photos" -> DeepLinkTarget.Photos
        "documents", "docs" -> DeepLinkTarget.Documents
        "sync", "backup" -> DeepLinkTarget.Sync
        "settings" -> DeepLinkTarget.Settings
        else -> null
    }
}
