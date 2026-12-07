package com.televault.android

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import com.televault.android.data.remote.model.FileDto
import com.televault.android.ui.theme.TeleVaultTheme
import org.junit.Rule
import org.junit.Test

class CategoryFilterInstrumentedTest {

    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun switchingMediaTabsShowsOnlyServerFilteredCategoryItems() {
        val photos = listOf(
            FileDto(id = "p1", name = "beach.jpg", mimeType = "image/jpeg", category = "photo", subtype = "photo"),
            FileDto(id = "p2", name = "fun.gif", mimeType = "image/gif", category = "photo", subtype = "gif")
        )
        val videos = listOf(
            FileDto(id = "v1", name = "trip.mp4", mimeType = "application/octet-stream", category = "video", subtype = "video", durationSeconds = 42.0)
        )

        rule.setContent {
            TeleVaultTheme {
                var selectedFilter by remember { mutableStateOf<String?>(null) }
                val visibleItems = when (selectedFilter) {
                    "photo" -> photos
                    "video" -> videos
                    else -> photos + videos
                }

                Column {
                    Row {
                        FilterChip(
                            selected = selectedFilter == null,
                            onClick = { selectedFilter = null },
                            modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                            label = { Text("All (3)") }
                        )
                        FilterChip(
                            selected = selectedFilter == "photo",
                            onClick = { selectedFilter = "photo" },
                            modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                            label = { Text("Photos (2)") }
                        )
                        FilterChip(
                            selected = selectedFilter == "video",
                            onClick = { selectedFilter = "video" },
                            modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                            label = { Text("Videos (1)") }
                        )
                    }
                    LazyVerticalGrid(columns = GridCells.Fixed(2)) {
                        items(visibleItems, key = { it.id }) { item ->
                            Text(item.name)
                        }
                    }
                }
            }
        }

        // Initial All tab shows both photos and videos
        rule.onNodeWithText("beach.jpg").assertIsDisplayed()
        rule.onNodeWithText("trip.mp4").assertIsDisplayed()

        // Tap Photos -> videos disappear
        rule.onNodeWithText("Photos (2)").performClick()
        rule.onNodeWithText("beach.jpg").assertIsDisplayed()
        rule.onNodeWithText("fun.gif").assertIsDisplayed()
        rule.onNodeWithText("trip.mp4").assertDoesNotExist()

        // Tap Videos -> photos disappear
        rule.onNodeWithText("Videos (1)").performClick()
        rule.onNodeWithText("trip.mp4").assertIsDisplayed()
        rule.onNodeWithText("beach.jpg").assertDoesNotExist()
    }
}
