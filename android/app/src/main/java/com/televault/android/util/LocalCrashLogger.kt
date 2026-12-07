package com.televault.android.util

import android.content.Context
import android.os.Build
import com.televault.android.BuildConfig
import java.io.PrintWriter
import java.io.StringWriter
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

data class CrashReportEntry(
    val timestampIso: String,
    val appVersion: String,
    val androidVersion: String,
    val deviceModel: String,
    val exceptionClass: String,
    val summary: String,
    val stackTrace: String
)

/**
 * Records the last uncaught exception locally without filenames, paths, URLs, or auth tokens
 * so users can inspect or share diagnostic crash details in Settings > Diagnostics.
 */
object LocalCrashLogger {

    private const val PREF_NAME = "televault_diagnostics"
    private const val KEY_TS = "last_crash_ts"
    private const val KEY_APP_VER = "last_crash_app_ver"
    private const val KEY_ANDROID_VER = "last_crash_android_ver"
    private const val KEY_MODEL = "last_crash_model"
    private const val KEY_CLASS = "last_crash_class"
    private const val KEY_SUMMARY = "last_crash_summary"
    private const val KEY_STACK = "last_crash_stack"

    @Volatile
    private var installed = false

    fun install(context: Context) {
        if (installed) return
        installed = true
        val appContext = context.applicationContext
        val previousHandler = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, throwable ->
            runCatching { recordCrash(appContext, throwable) }
            previousHandler?.uncaughtException(thread, throwable)
        }
    }

    fun recordCrash(context: Context, throwable: Throwable) {
        val sw = StringWriter()
        throwable.printStackTrace(PrintWriter(sw))
        val rawTrace = sw.toString()
        val sanitizedMessage = sanitizeText(throwable.message ?: "No details")
        val sanitizedTrace = sanitizeText(rawTrace).take(4000)

        val fmt = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US).apply {
            timeZone = TimeZone.getTimeZone("UTC")
        }
        val ts = fmt.format(Date())

        context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_TS, ts)
            .putString(KEY_APP_VER, "${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})")
            .putString(KEY_ANDROID_VER, "Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})")
            .putString(KEY_MODEL, "${Build.MANUFACTURER} ${Build.MODEL}".trim())
            .putString(KEY_CLASS, throwable.javaClass.name)
            .putString(KEY_SUMMARY, sanitizedMessage.take(240))
            .putString(KEY_STACK, sanitizedTrace)
            .commit()
    }

    fun readLastCrash(context: Context): CrashReportEntry? {
        val sp = context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
        val ts = sp.getString(KEY_TS, null) ?: return null
        return CrashReportEntry(
            timestampIso = ts,
            appVersion = sp.getString(KEY_APP_VER, "-") ?: "-",
            androidVersion = sp.getString(KEY_ANDROID_VER, "-") ?: "-",
            deviceModel = sp.getString(KEY_MODEL, "-") ?: "-",
            exceptionClass = sp.getString(KEY_CLASS, "-") ?: "-",
            summary = sp.getString(KEY_SUMMARY, "-") ?: "-",
            stackTrace = sp.getString(KEY_STACK, "") ?: ""
        )
    }

    fun clearLastCrash(context: Context) {
        context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
            .edit()
            .clear()
            .apply()
    }

    fun formatReport(entry: CrashReportEntry): String = buildString {
        appendLine("TeleVault Crash Diagnostics")
        appendLine("Timestamp: ${entry.timestampIso}")
        appendLine("App: ${entry.appVersion}")
        appendLine("OS: ${entry.androidVersion}")
        appendLine("Device: ${entry.deviceModel}")
        appendLine("Exception: ${entry.exceptionClass}")
        appendLine("Message: ${entry.summary}")
        appendLine()
        append(entry.stackTrace)
    }

    internal fun sanitizeText(input: String): String {
        return input
            .replace(Regex("https?://[^\\s]+"), "<url>")
            .replace(Regex("/(?:storage|data|sdcard|mnt|cache|files)/[^\\s:)]+"), "<path>")
            .replace(Regex("Bearer\\s+[A-Za-z0-9._-]+"), "Bearer <redacted>")
    }
}
