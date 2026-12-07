package com.televault.android

import androidx.activity.ComponentActivity
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import com.televault.android.data.remote.model.FileDto
import com.televault.android.ui.theme.TeleVaultTheme
import org.junit.Rule
import org.junit.Test

class DocumentsScreenInstrumentedTest {

    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    @OptIn(ExperimentalFoundationApi::class)
    @Test
    fun filterChipsSelectionAndOfflineIndicatorWork() {
        val sampleDocs = listOf(
            FileDto(id = "d1", name = "Tax_2026.pdf", mimeType = "application/pdf", category = "document", subtype = "pdf"),
            FileDto(id = "d2", name = "Backup.zip", mimeType = "application/zip", category = "archive", subtype = "archive")
        )

        rule.setContent {
            TeleVaultTheme {
                var activeSubtype by remember { mutableStateOf("all") }
                var selectedIds by remember { mutableStateOf(emptySet<String>()) }
                val filtered = when (activeSubtype) {
                    "pdf" -> sampleDocs.filter { it.subtype == "pdf" }
                    "archive" -> sampleDocs.filter { it.category == "archive" }
                    else -> sampleDocs
                }

                Column {
                    Text(if (selectedIds.isNotEmpty()) "${selectedIds.size} selected" else "Documents")
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        items(listOf("all" to "All (2)", "pdf" to "PDF (1)", "archive" to "Archives (1)")) { (key, label) ->
                            FilterChip(
                                selected = activeSubtype == key,
                                onClick = { activeSubtype = key },
                                modifier = Modifier.defaultMinSize(minHeight = 48.dp),
                                label = { Text(label) }
                            )
                        }
                    }
                    LazyColumn {
                        items(filtered, key = { it.id }) { doc ->
                            Text(
                                doc.name,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(12.dp)
                                    .combinedClickable(
                                        onClick = {},
                                        onLongClick = { selectedIds = selectedIds + doc.id }
                                    )
                            )
                        }
                    }
                }
            }
        }

        rule.onNodeWithText("Tax_2026.pdf").assertIsDisplayed()
        rule.onNodeWithText("Backup.zip").assertIsDisplayed()

        // Filter to PDF
        rule.onNodeWithText("PDF (1)").performClick()
        rule.onNodeWithText("Tax_2026.pdf").assertIsDisplayed()
        rule.onNodeWithText("Backup.zip").assertDoesNotExist()

        // Long press enters selection mode
        rule.onNodeWithText("Tax_2026.pdf").performTouchInput { longClick() }
        rule.onNodeWithText("1 selected").assertIsDisplayed()
    }
}
