# Bug 2 Diagnosis: Mobile App Crashes When Opening Documents

**Date**: 2026-12-05
**Device Captured**: OnePlus `CPH2767` (`CPH2767IN`, serial `3C15CJ001S000000`, Android `17`)
**Command**: `adb -s 3C15CJ001S000000 logcat -b crash -d`

---

## 1. Real Captured Stack Trace (Unedited)

Captured directly from the connected OnePlus device where `com.televault.android` crashed 3 times (`13:37:29`, `13:45:07`, `13:48:17`):

```text
12-05 13:48:17.883  3452  3452 E AndroidRuntime: FATAL EXCEPTION: main
12-05 13:48:17.883  3452  3452 E AndroidRuntime: Process: com.televault.android, PID: 3452
12-05 13:48:17.883  3452  3452 E AndroidRuntime: java.lang.RuntimeException: Canvas: trying to use a recycled bitmap android.graphics.Bitmap@d1aed0e
	at android.graphics.BaseCanvas.throwIfCannotDraw(BaseCanvas.java:136)
	at android.graphics.RecordingCanvas.throwIfCannotDraw(RecordingCanvas.java:264)
	at android.graphics.BaseRecordingCanvas.drawBitmap(BaseRecordingCanvas.java:154)
	at androidx.compose.ui.graphics.AndroidCanvas.drawImageRect-HPBpro0(AndroidCanvas.android.kt:275)
	at androidx.compose.ui.graphics.drawscope.CanvasDrawScope.drawImage-AZ2fEMs(CanvasDrawScope.kt:260)
	at androidx.compose.ui.node.LayoutNodeDrawScope.drawImage-AZ2fEMs(LayoutNodeDrawScope.kt:24)
	at androidx.compose.ui.graphics.drawscope.DrawScope.drawImage-AZ2fEMs$default(DrawScope.kt:587)
	at androidx.compose.ui.graphics.painter.BitmapPainter.onDraw(BitmapPainter.kt:93)
	at androidx.compose.ui.graphics.painter.Painter.draw-x_KDEd0(Painter.kt:212)
	at androidx.compose.ui.draw.PainterNode.draw(PainterModifier.kt:343)
	at androidx.compose.ui.node.LayoutNodeDrawScope.drawDirect-eZhPAX0$ui_release(LayoutNodeDrawScope.kt:110)
	at androidx.compose.ui.node.LayoutNodeDrawScope.draw-eZhPAX0$ui_release(LayoutNodeDrawScope.kt:89)
	at androidx.compose.ui.node.NodeCoordinator.drawContainedDrawModifiers(NodeCoordinator.kt:450)
	at androidx.compose.ui.node.NodeCoordinator.draw(NodeCoordinator.kt:439)
	at androidx.compose.ui.node.LayoutModifierNodeCoordinator.performDraw(LayoutModifierNodeCoordinator.kt:280)
	at androidx.compose.ui.node.NodeCoordinator.drawContainedDrawModifiers(NodeCoordinator.kt:447)
	at androidx.compose.ui.node.NodeCoordinator.access$drawContainedDrawModifiers(NodeCoordinator.kt:58)
	at androidx.compose.ui.graphics.layer.GraphicsLayerV29.record(GraphicsLayerV29.android.kt:251)
	...
	at android.app.ActivityThread.main(ActivityThread.java:10510)
	at java.lang.reflect.Method.invoke(Native Method)
	at com.android.internal.os.RuntimeInit$MethodAndArgsCaller.run(RuntimeInit.java:595)
	at com.android.internal.os.ZygoteInit.main(ZygoteInit.java:1081)
```

Also captured earlier at `13:37:29.860` (PID 21465, `Bitmap@1a9932e`) and `13:45:07.052` (PID 26440, `Bitmap@90dc2b1`) with identical stack traces.

---

## 2. Root Causes Identified

### Crash 1 (Confirmed Live on Device): Recycled Bitmap in `PdfNativeViewer`
- **File**: `android/app/src/main/java/com/televault/android/ui/viewer/DocumentNativeViewers.kt` lines `102–128`
- **Root Cause**:
  1. `DisposableEffect(pdfHolder, renderedBitmap)` included **`renderedBitmap`** as a key! Whenever `renderedBitmap` updated, Compose disposed the previous effect and called `renderedBitmap?.recycle()` AND closed `PdfRenderer` + `ParcelFileDescriptor` **while Compose's `BitmapPainter` / hardware `RecordingCanvas` was still drawing that frame**.
  2. `LaunchedEffect(pdfHolder, currentPage, zoom)` also called `old.recycle()` immediately after assigning `renderedBitmap = bmp`, racing with the UI thread's next display-list record.
  3. On `zoom * 1.5f` with high-res PDFs, `Bitmap.createBitmap(w, h, ARGB_8888)` lacked `OutOfMemoryError` / `IllegalStateException` guards.

### Hazard 2: Unbounded HTTP Stream Read (`OutOfMemoryError` Risk on Large Text/CSV/JSON)
- **File**: `android/app/src/main/java/com/televault/android/data/repository/DriveRepository.kt` line `460`
- **Root Cause**: `readTextRangeHead()` used `res.body?.string()`. If the backend or proxy ignores `Range` and responds `200 OK` on a 300 MB text/CSV file, `res.body?.string()` reads all 300 MB into heap (`OutOfMemoryError`).
- **Companion issue (`DocumentNativeViewers.kt:389`)**: Wrapping a virtualized `LazyColumn` inside `SelectionContainer` triggers Compose `IllegalStateException` when selected lines scroll out of view; `csvRows` eagerly splits up to 500 lines inside a non-lazy `Column`.

### Hazard 3: External Open (`Open with`) & `FileProvider` Paths
- **Files**: `DocumentsScreen.kt:161-176`, `DriveScreen.kt:465`, `AndroidManifest.xml`, `res/xml/file_paths.xml`
- **Root Causes**:
  1. `DriveScreen.kt` omitted `onOpenWith` when launching `UnifiedViewerOverlay`, so documents opened from Drive folders, Search, or Favorites fell back to raw `onDownload` instead of safe `FileProvider` external opening.
  2. `DocumentsScreen.kt` passed raw `doc.mimeType` (`""` or `"application/octet-stream"`) to `Intent.ACTION_VIEW` without resolving extension MIME types via `MimeTypeMap`, and `runCatching { ... }` silently swallowed `ActivityNotFoundException` and `IllegalArgumentException`.
  3. `file_paths.xml` only listed `shared_cache`, `downloads/`, and `offline_docs/` (missing fallback `files-path` root and `external-cache-path`).

### Hazard 4: Missing Safe Open Pipeline & Fallback Card
- **Files**: `UnifiedViewerOverlay.kt`, `TeleVaultModels.kt`
- **Root Causes**:
  - `FileDto` lacked `isMissing` mapping; 0-byte files (`size <= 0`), deleted/missing files, corrupted files, and viewer exceptions were not routed into a unified error boundary / fallback card (`"This file can't be previewed here"` with `Download`, `Open with`, `Share`, and expandable technical error reason).

### Hazard 5: Release Build Minification / R8 Rules & Crash Diagnostics
- **Files**: `android/app/build.gradle.kts`, `android/app/proguard-rules.pro`, `SettingsScreen.kt`
- **Root Causes**:
  - `release { isMinifyEnabled = false }` bypassed R8 minification testing.
  - `proguard-rules.pro` lacked keep rules for Room entities, Retrofit service interfaces, Gson generic reflection (`Signature`), Media3/OkHttp/Coil, and `androidx.core.content.FileProvider`.
  - No `LocalCrashLogger` (`UncaughtExceptionHandler`) or `Settings > Diagnostics > Last crash` screen existed.
