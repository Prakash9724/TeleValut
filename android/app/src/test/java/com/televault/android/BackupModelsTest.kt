package com.televault.android

import com.televault.android.data.local.PrefsManager
import org.junit.Assert.assertEquals
import org.junit.Test

class BackupModelsTest {

    @Test
    fun normalizeBaseUrl_addsSchemeAndStripsTrailingSlash() {
        assertEquals("http://192.168.1.10:8000", PrefsManager.normalizeBaseUrl("192.168.1.10:8000/"))
        assertEquals("https://vault.example.com", PrefsManager.normalizeBaseUrl("https://vault.example.com///"))
    }
}
