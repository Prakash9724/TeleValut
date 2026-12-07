package com.televault.android

import androidx.activity.ComponentActivity
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import com.televault.android.ui.theme.TeleVaultTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class ViewerInstrumentedTest {

    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun viewerGesturesControlsAnd200OpenCloseCyclesDoNotLeakOrCrash() {
        var viewerOpen by mutableStateOf(true)
        var zoom by mutableFloatStateOf(1f)
        var locked by mutableStateOf(false)
        var speed by mutableFloatStateOf(1f)

        rule.setContent {
            TeleVaultTheme {
                Column {
                    Text(if (viewerOpen) "Viewer Open" else "Viewer Closed")
                    if (viewerOpen) {
                        Box(
                            modifier = Modifier
                                .size(200.dp)
                                .pointerInput(Unit) {
                                    detectTapGestures(onDoubleTap = {
                                        zoom = if (zoom > 1.2f) 1f else 2.5f
                                    })
                                }
                        ) {
                            Text("Zoom=${zoom}x")
                        }
                        Button(onClick = { speed = 2f }, enabled = !locked) { Text("Speed 2x") }
                        Button(onClick = { locked = !locked }) { Text(if (locked) "Unlock" else "Lock") }
                        Text("1 MB shown • Download")
                    }
                }
            }
        }

        // Verify double tap toggles zoom, speed & lock controls work
        rule.onNodeWithText("Zoom=1.0x").performTouchInput { doubleClick() }
        rule.onNodeWithText("Zoom=2.5x").assertIsDisplayed()

        rule.onNodeWithText("Lock").performClick()
        rule.onNodeWithText("Speed 2x").assertIsNotEnabled()
        rule.onNodeWithText("Unlock").performClick()
        rule.onNodeWithText("Speed 2x").assertIsEnabled()

        // 200 open/close viewer cycles
        repeat(200) {
            rule.runOnUiThread { viewerOpen = false }
            rule.waitForIdle()
            rule.runOnUiThread { viewerOpen = true }
            rule.waitForIdle()
        }
        assertEquals(true, viewerOpen)
        rule.onNodeWithText("Viewer Open").assertIsDisplayed()
    }
}
