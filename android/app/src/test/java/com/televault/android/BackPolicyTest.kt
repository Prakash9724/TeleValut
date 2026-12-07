package com.televault.android

import com.televault.android.ui.navigation.BackAction
import com.televault.android.ui.navigation.BackPolicySnapshot
import com.televault.android.ui.navigation.resolveBackAction
import org.junit.Assert.assertEquals
import org.junit.Test

class BackPolicyTest {

    @Test
    fun precedence_a_overlayWinsOverEverything() {
        val action = resolveBackAction(
            BackPolicySnapshot(
                hasOpenOverlay = true,
                hasOpenViewer = true,
                hasSelection = true,
                hasDetailsPanel = true,
                hasSearchOrFilters = true,
                canPopBackStackWithinTab = true,
                isHomeTab = false,
                exitArmed = true
            )
        )
        assertEquals(BackAction.CLOSE_OVERLAY, action)
    }

    @Test
    fun precedence_b_viewerWinsWhenNoOverlay() {
        val action = resolveBackAction(
            BackPolicySnapshot(
                hasOpenViewer = true,
                hasSelection = true,
                hasDetailsPanel = true,
                hasSearchOrFilters = true,
                canPopBackStackWithinTab = true,
                isHomeTab = false
            )
        )
        assertEquals(BackAction.CLOSE_VIEWER, action)
    }

    @Test
    fun precedence_c_selectionWinsOverDetailsSearchAndPop() {
        val action = resolveBackAction(
            BackPolicySnapshot(
                hasSelection = true,
                hasDetailsPanel = true,
                hasSearchOrFilters = true,
                canPopBackStackWithinTab = true,
                isHomeTab = false
            )
        )
        assertEquals(BackAction.CLEAR_SELECTION, action)
    }

    @Test
    fun precedence_d_detailsThenSearchOrFilters() {
        assertEquals(
            BackAction.CLOSE_DETAILS,
            resolveBackAction(
                BackPolicySnapshot(
                    hasDetailsPanel = true,
                    hasSearchOrFilters = true,
                    canPopBackStackWithinTab = true
                )
            )
        )
        assertEquals(
            BackAction.CLOSE_SEARCH_OR_FILTERS,
            resolveBackAction(
                BackPolicySnapshot(
                    hasSearchOrFilters = true,
                    canPopBackStackWithinTab = true,
                    isHomeTab = false
                )
            )
        )
    }

    @Test
    fun precedence_e_folderOrSubscreenPopsBeforeTabSwitch() {
        assertEquals(
            BackAction.POP_FOLDER_OR_SUBSCREEN,
            resolveBackAction(
                BackPolicySnapshot(
                    canPopBackStackWithinTab = true,
                    isHomeTab = false
                )
            )
        )
    }

    @Test
    fun precedence_f_nonHomeRootTabNavigatesToHome() {
        assertEquals(
            BackAction.GO_TO_HOME_TAB,
            resolveBackAction(BackPolicySnapshot(isHomeTab = false))
        )
    }

    @Test
    fun precedence_g_homeRootPromptsThenExits() {
        assertEquals(
            BackAction.PROMPT_EXIT,
            resolveBackAction(BackPolicySnapshot(isHomeTab = true, exitArmed = false))
        )
        assertEquals(
            BackAction.ALLOW_SYSTEM_EXIT,
            resolveBackAction(BackPolicySnapshot(isHomeTab = true, exitArmed = true))
        )
    }
}
