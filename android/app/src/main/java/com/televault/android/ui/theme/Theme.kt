package com.televault.android.ui.theme

import android.content.Context
import android.provider.Settings
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import java.util.Locale

val TvInkLight = Color(0xFF0F172A)
val TvSlateLight = Color(0xFF64748B)
val TvFogLight = Color(0xFFF8FAFC)
val TvSheetLight = Color(0xFFFFFFFF)
val TvRuleLight = Color(0xFFE2E8F0)

val TvInkDark = Color(0xFFF1F5F9)
val TvSlateDark = Color(0xFF94A3B8)
val TvFogDark = Color(0xFF0B1120)
val TvSheetDark = Color(0xFF1E293B)
val TvRuleDark = Color(0xFF334155)

val TvEmerald = Color(0xFF10B981)
val TvFault = Color(0xFFEF4444)
val TvMarigold = Color(0xFFF59E0B)

// Adaptive semantic color accessors matching current light/dark MaterialTheme
val TvInk: Color
    @Composable
    @ReadOnlyComposable
    get() = MaterialTheme.colorScheme.onBackground

val TvSlate: Color
    @Composable
    @ReadOnlyComposable
    get() = MaterialTheme.colorScheme.onSurfaceVariant

val TvFog: Color
    @Composable
    @ReadOnlyComposable
    get() = MaterialTheme.colorScheme.background

val TvSheet: Color
    @Composable
    @ReadOnlyComposable
    get() = MaterialTheme.colorScheme.surface

val TvRule: Color
    @Composable
    @ReadOnlyComposable
    get() = MaterialTheme.colorScheme.outline

private val TeleVaultLightScheme = lightColorScheme(
    primary = TvInkLight,
    onPrimary = Color.White,
    secondary = TvSlateLight,
    onSecondary = Color.White,
    background = TvFogLight,
    onBackground = TvInkLight,
    surface = TvSheetLight,
    onSurface = TvInkLight,
    surfaceVariant = TvFogLight,
    onSurfaceVariant = TvSlateLight,
    outline = TvRuleLight,
    error = Color(0xFFDC2626),
    onError = Color.White
)

private val TeleVaultDarkScheme = darkColorScheme(
    primary = TvInkDark,
    onPrimary = Color(0xFF0F172A),
    secondary = TvSlateDark,
    onSecondary = Color(0xFF0F172A),
    background = TvFogDark,
    onBackground = TvInkDark,
    surface = TvSheetDark,
    onSurface = TvInkDark,
    surfaceVariant = Color(0xFF0F172A),
    onSurfaceVariant = TvSlateDark,
    outline = TvRuleDark,
    error = TvFault,
    onError = Color(0xFF0F172A)
)

@Composable
fun TeleVaultTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit
) {
    MaterialTheme(
        colorScheme = if (darkTheme) TeleVaultDarkScheme else TeleVaultLightScheme,
        content = content
    )
}

@Composable
fun rememberReducedMotion(): Boolean {
    val context = LocalContext.current
    return remember(context) { isReducedMotionEnabled(context) }
}

fun isReducedMotionEnabled(context: Context): Boolean {
    return try {
        val scale = Settings.Global.getFloat(
            context.contentResolver,
            Settings.Global.ANIMATOR_DURATION_SCALE,
            1.0f
        )
        scale == 0f
    } catch (_: Exception) {
        false
    }
}

fun formatBytes(bytes: Long): String {
    if (bytes <= 0) return "0 B"
    val units = arrayOf("B", "KB", "MB", "GB", "TB")
    var value = bytes.toDouble()
    var idx = 0
    while (value >= 1024 && idx < units.lastIndex) {
        value /= 1024.0
        idx++
    }
    return if (idx == 0) "${value.toInt()} B"
    else String.format(Locale.US, "%.1f %s", value, units[idx])
}

fun formatDateShort(iso: String?): String {
    if (iso.isNullOrBlank()) return "—"
    return iso.take(10)
}
