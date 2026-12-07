package com.televault.android

import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import com.televault.android.ui.navigation.NavRoutes
import com.televault.android.ui.theme.TeleVaultTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class BackNavigationInstrumentedTest {

    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun fullBackPrecedence_aThroughG_executesInExactOrder() {
        var overlayOpen by mutableStateOf(true)
        var viewerOpen by mutableStateOf(true)
        var selectionActive by mutableStateOf(true)
        var searchOpen by mutableStateOf(true)
        var currentTab by mutableStateOf("Photos")
        var exitArmed by mutableStateOf(false)
        var exited by mutableStateOf(false)

        rule.setContent {
            TeleVaultTheme {
                val navController = rememberNavController()
                val backStackEntry by navController.currentBackStackEntryAsState()
                val route = backStackEntry?.destination?.route

                val hasOverlay = overlayOpen
                val hasViewer = !hasOverlay && viewerOpen
                val hasSelection = !hasOverlay && !hasViewer && selectionActive
                val hasSearch = !hasOverlay && !hasViewer && !hasSelection && searchOpen

                BackHandler(enabled = hasOverlay) { overlayOpen = false }
                BackHandler(enabled = hasViewer) { viewerOpen = false }
                BackHandler(enabled = hasSelection) { selectionActive = false }
                BackHandler(enabled = hasSearch) { searchOpen = false }

                NavHost(navController = navController, startDestination = NavRoutes.DRIVE_PATTERN) {
                    composable(NavRoutes.DRIVE_PATTERN) {
                        Button(onClick = { navController.navigate(NavRoutes.driveFolder("sub1")) }) {
                            Text("Open Subfolder")
                        }
                    }
                }

                val isAtRootDrive = route == NavRoutes.DRIVE_PATTERN &&
                    backStackEntry?.arguments?.getString("folderId") == null &&
                    !hasOverlay && !hasViewer && !hasSelection && !hasSearch

                BackHandler(enabled = isAtRootDrive && currentTab != "Drive") {
                    currentTab = "Drive"
                }
                BackHandler(enabled = isAtRootDrive && currentTab == "Drive" && !exitArmed) {
                    exitArmed = true
                }
                BackHandler(enabled = isAtRootDrive && currentTab == "Drive" && exitArmed) {
                    exited = true
                }
            }
        }

        val dispatcher = rule.activity.onBackPressedDispatcher

        // (a) Overlay closes first
        rule.runOnUiThread { dispatcher.onBackPressed() }
        rule.waitForIdle()
        assertFalse(overlayOpen)
        assertTrue(viewerOpen)

        // (b) Viewer closes next
        rule.runOnUiThread { dispatcher.onBackPressed() }
        rule.waitForIdle()
        assertFalse(viewerOpen)
        assertTrue(selectionActive)

        // (c) Selection clears
        rule.runOnUiThread { dispatcher.onBackPressed() }
        rule.waitForIdle()
        assertFalse(selectionActive)
        assertTrue(searchOpen)

        // (d) Search closes
        rule.runOnUiThread { dispatcher.onBackPressed() }
        rule.waitForIdle()
        assertFalse(searchOpen)

        // (f) Non-home tab goes to Drive
        assertEquals("Photos", currentTab)
        rule.runOnUiThread { dispatcher.onBackPressed() }
        rule.waitForIdle()
        assertEquals("Drive", currentTab)

        // (e) Navigate into subfolder, verify Back pops folder before prompting exit
        rule.onNodeWithText("Open Subfolder").assertIsDisplayed().performClick()
        rule.waitForIdle()
        rule.runOnUiThread { dispatcher.onBackPressed() }
        rule.waitForIdle()
        assertFalse(exitArmed)

        // (g) First back at root arms exit prompt; second back exits
        rule.runOnUiThread { dispatcher.onBackPressed() }
        rule.waitForIdle()
        assertTrue(exitArmed)
        assertFalse(exited)

        rule.runOnUiThread { dispatcher.onBackPressed() }
        rule.waitForIdle()
        assertTrue(exited)
    }
}
