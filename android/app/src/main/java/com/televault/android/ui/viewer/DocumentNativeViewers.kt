package com.televault.android.ui.viewer

import android.graphics.Bitmap
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.televault.android.data.remote.model.ArchiveContentsResponse
import com.televault.android.data.remote.model.FileDto
import com.televault.android.data.repository.DriveRepository
import com.televault.android.ui.theme.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

private val INVERT_COLOR_MATRIX = ColorMatrix(
    floatArrayOf(
        -1f, 0f, 0f, 0f, 255f,
        0f, -1f, 0f, 0f, 255f,
        0f, 0f, -1f, 0f, 255f,
        0f, 0f, 0f, 1f, 0f
    )
)

@Composable
fun PdfNativeViewer(
    file: FileDto,
    repo: DriveRepository,
    onOpenExternal: (FileDto) -> Unit,
    onDownload: (FileDto) -> Unit
) {
    val prefs = repo.prefs
    var localFile by remember(file.id) { mutableStateOf<File?>(null) }
    var progressBytes by remember(file.id) { mutableLongStateOf(0L) }
    var totalBytes by remember(file.id) { mutableLongStateOf(file.size) }
    var speedBps by remember(file.id) { mutableLongStateOf(0L) }
    var errorMsg by remember(file.id) { mutableStateOf<String?>(null) }

    var pageCount by remember(file.id) { mutableIntStateOf(0) }
    var currentPage by remember(file.id) { mutableIntStateOf(prefs.getPdfLastPage(file.id)) }
    var renderedBitmap by remember(file.id) { mutableStateOf<Bitmap?>(null) }
    var continuousMode by remember(file.id) { mutableStateOf(false) }
    var nightMode by remember(file.id) { mutableStateOf(false) }
    var zoom by remember(file.id) { mutableFloatStateOf(1f) }
    var showJumpDialog by remember { mutableStateOf(false) }
    var jumpInput by remember { mutableStateOf("") }

    LaunchedEffect(file.id) {
        errorMsg = null
        val res = repo.downloadToViewerCacheWithProgress(file) { d, t, spd ->
            progressBytes = d
            totalBytes = t
            speedBps = spd
        }
        res.onSuccess { f -> localFile = f }
            .onFailure { err -> errorMsg = err.message ?: "Unable to download PDF" }
    }

    val pdfHolder = remember(localFile) {
        localFile?.let { f ->
            try {
                if (!f.exists() || f.length() <= 0L) {
                    errorMsg = "PDF file is empty or could not be saved."
                    null
                } else {
                    val pfd = ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY)
                    val renderer = PdfRenderer(pfd)
                    if (renderer.pageCount <= 0) {
                        runCatching { renderer.close() }
                        runCatching { pfd.close() }
                        errorMsg = "This PDF has 0 pages or is damaged."
                        null
                    } else {
                        pageCount = renderer.pageCount
                        if (currentPage >= renderer.pageCount) currentPage = 0
                        pfd to renderer
                    }
                }
            } catch (sec: SecurityException) {
                errorMsg = "Password-protected PDF. Open in an external PDF reader to enter its password."
                null
            } catch (t: Throwable) {
                errorMsg = t.localizedMessage ?: "Invalid or corrupted PDF document"
                null
            }
        }
    }

    DisposableEffect(pdfHolder) {
        onDispose {
            // Never recycle renderedBitmap synchronously while Compose draw passes may still reference it.
            runCatching { pdfHolder?.second?.close() }
            runCatching { pdfHolder?.first?.close() }
        }
    }

    LaunchedEffect(pdfHolder, currentPage, zoom) {
        val renderer = pdfHolder?.second ?: return@LaunchedEffect
        if (currentPage !in 0 until renderer.pageCount) return@LaunchedEffect
        prefs.setPdfLastPage(file.id, currentPage)
        val result = withContext(Dispatchers.IO) {
            runCatching {
                renderer.openPage(currentPage).use { page ->
                    val maxDim = 2048f
                    val scale = zoom.coerceIn(1f, 3f)
                    val rawW = (page.width * scale * 1.5f).toInt().coerceAtLeast(240)
                    val rawH = (page.height * scale * 1.5f).toInt().coerceAtLeast(240)
                    val clampFactor = minOf(1f, maxDim / maxOf(rawW, rawH).toFloat())
                    val w = (rawW * clampFactor).toInt().coerceAtLeast(1)
                    val h = (rawH * clampFactor).toInt().coerceAtLeast(1)
                    Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888).apply {
                        eraseColor(android.graphics.Color.WHITE)
                        page.render(this, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                    }
                }
            }
        }
        result.onSuccess { bmp ->
            renderedBitmap = bmp
        }.onFailure { err ->
            errorMsg = err.localizedMessage ?: "Unable to render page ${currentPage + 1}"
        }
    }

    if (errorMsg != null) {
        Box(modifier = Modifier.fillMaxSize().background(TvFog).padding(24.dp), contentAlignment = Alignment.Center) {
            Surface(shape = RoundedCornerShape(12.dp), color = TvSheet) {
                Column(modifier = Modifier.padding(20.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Icon(Icons.Default.PictureAsPdf, null, tint = TvFault, modifier = Modifier.size(44.dp))
                    Text(file.name, fontWeight = FontWeight.Bold, color = TvInk)
                    Text(errorMsg ?: "PDF preview unavailable", fontSize = 12.sp, color = TvSlate)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(onClick = { onOpenExternal(file) }, modifier = Modifier.defaultMinSize(minHeight = 48.dp)) { Text("Open with") }
                        OutlinedButton(onClick = { onDownload(file) }, modifier = Modifier.defaultMinSize(minHeight = 48.dp)) { Text("Download") }
                    }
                }
            }
        }
        return
    }

    if (localFile == null || renderedBitmap == null) {
        val pct = if (totalBytes > 0) (progressBytes.toFloat() / totalBytes).coerceIn(0f, 1f) else 0f
        Box(modifier = Modifier.fillMaxSize().background(TvFog), contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                CircularProgressIndicator(progress = { if (pct > 0f) pct else 0.25f }, color = TvInk)
                Text("Loading PDF ${(pct * 100).toInt()}% • ${speedBps / 1024} KB/s", fontSize = 12.sp, color = TvSlate)
            }
        }
        return
    }

    Column(modifier = Modifier.fillMaxSize().background(TvFog)) {
        Surface(color = TvSheet) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    IconButton(
                        onClick = { if (currentPage > 0) currentPage -= 1 },
                        enabled = currentPage > 0,
                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    ) { Icon(Icons.Default.ChevronLeft, "Previous PDF page") }

                    TextButton(
                        onClick = {
                            jumpInput = (currentPage + 1).toString()
                            showJumpDialog = true
                        },
                        modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                    ) { Text("${currentPage + 1} / $pageCount", color = TvInk, fontSize = 13.sp) }

                    IconButton(
                        onClick = { if (currentPage + 1 < pageCount) currentPage += 1 },
                        enabled = currentPage + 1 < pageCount,
                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    ) { Icon(Icons.Default.ChevronRight, "Next PDF page") }
                }

                Row(verticalAlignment = Alignment.CenterVertically) {
                    IconButton(
                        onClick = { continuousMode = !continuousMode },
                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    ) {
                        Icon(
                            Icons.Default.ViewDay,
                            contentDescription = "Toggle continuous/single page",
                            tint = if (continuousMode) TvMarigold else TvSlate
                        )
                    }
                    IconButton(
                        onClick = { nightMode = !nightMode },
                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    ) {
                        Icon(
                            if (nightMode) Icons.Default.LightMode else Icons.Default.DarkMode,
                            contentDescription = "Toggle PDF night mode",
                            tint = if (nightMode) TvMarigold else TvSlate
                        )
                    }
                }
            }
        }

        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .pointerInput(file.id) {
                    detectTransformGestures { _, _, gZoom, _ ->
                        zoom = (zoom * gZoom).coerceIn(1f, 4f)
                    }
                },
            contentAlignment = Alignment.Center
        ) {
            renderedBitmap?.let { bmp ->
                Image(
                    bitmap = bmp.asImageBitmap(),
                    contentDescription = "${file.name} page ${currentPage + 1}",
                    colorFilter = if (nightMode) ColorFilter.colorMatrix(INVERT_COLOR_MATRIX) else null,
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(10.dp)
                        .graphicsLayer { scaleX = zoom; scaleY = zoom }
                )
            }
        }
    }

    if (showJumpDialog) {
        AlertDialog(
            onDismissRequest = { showJumpDialog = false },
            title = { Text("Go to page (1 - $pageCount)") },
            text = {
                OutlinedTextField(
                    value = jumpInput,
                    onValueChange = { jumpInput = it.filter { ch -> ch.isDigit() } },
                    singleLine = true
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        val p = (jumpInput.toIntOrNull() ?: 1).coerceIn(1, pageCount.coerceAtLeast(1))
                        currentPage = p - 1
                        showJumpDialog = false
                    },
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                ) { Text("Go") }
            },
            dismissButton = {
                TextButton(
                    onClick = { showJumpDialog = false },
                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                ) { Text("Cancel") }
            }
        )
    }
}

@Composable
fun TextNativeViewer(
    file: FileDto,
    repo: DriveRepository,
    onDownload: (FileDto) -> Unit
) {
    var content by remember(file.id) { mutableStateOf("") }
    var isTruncated by remember(file.id) { mutableStateOf(false) }
    var isLoading by remember(file.id) { mutableStateOf(true) }
    var errorMsg by remember(file.id) { mutableStateOf<String?>(null) }
    var wordWrap by remember(file.id) { mutableStateOf(true) }
    var fontSizeSp by remember(file.id) { mutableIntStateOf(13) }
    var searchQuery by remember(file.id) { mutableStateOf("") }

    LaunchedEffect(file.id) {
        isLoading = true
        errorMsg = null
        try {
            repo.readTextRangeHead(file.id, 1_048_576L)
                .onSuccess { (txt, trunc) ->
                    content = txt
                    isTruncated = trunc || file.size > 1_048_576L
                    isLoading = false
                }
                .onFailure { err ->
                    errorMsg = err.message ?: "Failed to load text"
                    isLoading = false
                }
        } catch (t: Throwable) {
            errorMsg = t.localizedMessage ?: "Failed to read text preview"
            isLoading = false
        }
    }

    if (isLoading) {
        Box(modifier = Modifier.fillMaxSize().background(TvSheet), contentAlignment = Alignment.Center) {
            CircularProgressIndicator(color = TvInk)
        }
        return
    }
    if (errorMsg != null) {
        Box(modifier = Modifier.fillMaxSize().background(TvSheet).padding(24.dp), contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(errorMsg ?: "Error", color = TvFault)
                Button(onClick = { onDownload(file) }, modifier = Modifier.defaultMinSize(minHeight = 48.dp)) {
                    Text("Download full file")
                }
            }
        }
        return
    }

    val isCsv = file.name.endsWith(".csv", ignoreCase = true)
    val lines = remember(content) { content.lines() }
    val lowerSearch = searchQuery.trim().lowercase()
    val matchCount = remember(lines, lowerSearch) {
        if (lowerSearch.isEmpty()) 0 else lines.count { it.lowercase().contains(lowerSearch) }
    }

    Column(modifier = Modifier.fillMaxSize().background(TvSheet)) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                Text("${lines.size} lines", fontSize = 11.sp, color = TvSlate)
                if (isTruncated) {
                    TextButton(
                        onClick = { onDownload(file) },
                        modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                    ) { Text("1 MB shown • Download", fontSize = 11.sp, color = TvMarigold) }
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconButton(
                    onClick = { fontSizeSp = (fontSizeSp - 1).coerceAtLeast(10) },
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                ) { Icon(Icons.Default.TextDecrease, "Decrease font size", tint = TvInk) }
                IconButton(
                    onClick = { fontSizeSp = (fontSizeSp + 1).coerceAtMost(22) },
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                ) { Icon(Icons.Default.TextIncrease, "Increase font size", tint = TvInk) }
                IconButton(
                    onClick = { wordWrap = !wordWrap },
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                ) { Icon(Icons.Default.WrapText, "Toggle wrap", tint = if (wordWrap) TvMarigold else TvSlate) }
            }
        }

        OutlinedTextField(
            value = searchQuery,
            onValueChange = { searchQuery = it },
            placeholder = { Text(if (matchCount > 0) "Matches: $matchCount" else "Search text...", fontSize = 12.sp) },
            singleLine = true,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 2.dp)
        )

        if (isCsv) {
            val csvRows = remember(lines) { lines.take(500).map { it.split(",").take(30) } }
            LazyColumn(
                modifier = Modifier
                    .weight(1f)
                    .horizontalScroll(rememberScrollState())
                    .padding(10.dp)
            ) {
                items(csvRows.size) { rIdx ->
                    val cols = csvRows[rIdx]
                    Row(
                        modifier = Modifier.background(if (rIdx == 0) TvFog else Color.Transparent)
                    ) {
                        cols.forEach { cell ->
                            Text(
                                text = cell,
                                fontSize = fontSizeSp.sp,
                                fontWeight = if (rIdx == 0) FontWeight.Bold else FontWeight.Normal,
                                color = TvInk,
                                modifier = Modifier.width(120.dp).padding(6.dp)
                            )
                        }
                    }
                    HorizontalDivider(color = TvRule)
                }
            }
        } else {
            val hScroll = rememberScrollState()
            LazyColumn(
                modifier = if (wordWrap) Modifier.weight(1f).fillMaxWidth().padding(10.dp)
                else Modifier.weight(1f).fillMaxWidth().horizontalScroll(hScroll).padding(10.dp)
            ) {
                items(lines.size) { idx ->
                    val lineText = lines[idx]
                    val isHit = lowerSearch.isNotEmpty() && lineText.lowercase().contains(lowerSearch)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(if (isHit) TvMarigold.copy(alpha = 0.22f) else Color.Transparent)
                            .padding(vertical = 1.dp)
                    ) {
                        Text(
                            text = "${idx + 1}",
                            fontSize = (fontSizeSp - 1).sp,
                            fontFamily = FontFamily.Monospace,
                            color = TvSlate,
                            modifier = Modifier.width(40.dp)
                        )
                        Text(
                            text = lineText,
                            fontSize = fontSizeSp.sp,
                            fontFamily = FontFamily.Monospace,
                            color = TvInk
                        )
                    }
                }
            }
        }
    }
}

@Composable
fun OfficeOrArchiveNativeViewer(
    file: FileDto,
    repo: DriveRepository,
    onOpenExternal: (FileDto) -> Unit,
    onDownload: (FileDto) -> Unit
) {
    val isZip = file.name.endsWith(".zip", true) || file.mimeType.contains("zip", true)
    var archiveData by remember(file.id) { mutableStateOf<ArchiveContentsResponse?>(null) }
    var isLoading by remember(file.id) { mutableStateOf(isZip) }
    var errorMsg by remember(file.id) { mutableStateOf<String?>(null) }

    LaunchedEffect(file.id, isZip) {
        if (!isZip) return@LaunchedEffect
        isLoading = true
        repo.getArchiveContents(file.id)
            .onSuccess { archiveData = it; isLoading = false }
            .onFailure { errorMsg = it.message; isLoading = false }
    }

    Box(modifier = Modifier.fillMaxSize().background(TvFog).padding(16.dp), contentAlignment = Alignment.Center) {
        if (isZip && !isLoading && archiveData != null) {
            Surface(shape = RoundedCornerShape(12.dp), color = TvSheet, modifier = Modifier.fillMaxSize()) {
                Column(modifier = Modifier.padding(12.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text("${file.name} (${archiveData?.totalEntries ?: 0} items)", fontWeight = FontWeight.Bold, color = TvInk, fontSize = 14.sp)
                        TextButton(onClick = { onDownload(file) }, modifier = Modifier.defaultMinSize(minHeight = 48.dp)) { Text("Download") }
                    }
                    HorizontalDivider(color = TvRule)
                    LazyColumn(modifier = Modifier.weight(1f)) {
                        items(archiveData?.entries ?: emptyList()) { entry ->
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp),
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Text(entry.name, fontSize = 12.sp, color = TvInk, modifier = Modifier.weight(1f))
                                if (!entry.isDir) Text(formatBytes(entry.size), fontSize = 11.sp, color = TvSlate)
                            }
                            HorizontalDivider(color = TvRule)
                        }
                    }
                }
            }
        } else {
            Surface(shape = RoundedCornerShape(12.dp), color = TvSheet, modifier = Modifier.fillMaxWidth()) {
                Column(
                    modifier = Modifier.padding(24.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    if (isLoading) {
                        CircularProgressIndicator(color = TvInk)
                        Text("Inspecting archive...", fontSize = 12.sp, color = TvSlate)
                    } else {
                        Icon(
                            if (file.category == "archive") Icons.Default.FolderZip else Icons.Default.Description,
                            contentDescription = null,
                            tint = TvInk,
                            modifier = Modifier.size(52.dp)
                        )
                        Text("This file can't be previewed here", fontSize = 15.sp, fontWeight = FontWeight.Bold, color = TvInk)
                        Text(file.name, fontSize = 13.sp, color = TvInk)
                        Text("${SafeExternalOpener.resolveSafeMimeType(file.name, file.mimeType)} • ${formatBytes(file.size)}", fontSize = 12.sp, color = TvSlate)
                        errorMsg?.let { reason ->
                            var showTech by remember(file.id) { mutableStateOf(false) }
                            TextButton(
                                onClick = { showTech = !showTech },
                                modifier = Modifier.defaultMinSize(minHeight = 40.dp)
                            ) {
                                Text(if (showTech) "Hide details" else "Show details", fontSize = 11.sp, color = TvSlate)
                            }
                            if (showTech) {
                                Text(reason, fontSize = 11.sp, color = TvFault)
                            }
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(onClick = { onOpenExternal(file) }, modifier = Modifier.defaultMinSize(minHeight = 48.dp)) {
                                Text("Open with")
                            }
                            OutlinedButton(onClick = { onDownload(file) }, modifier = Modifier.defaultMinSize(minHeight = 48.dp)) {
                                Text("Download")
                            }
                        }
                    }
                }
            }
        }
    }
}
