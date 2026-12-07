package com.televault.android

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.os.Build
import coil.ImageLoader
import coil.ImageLoaderFactory
import coil.decode.GifDecoder
import coil.decode.ImageDecoderDecoder
import com.televault.android.data.local.PrefsManager
import com.televault.android.data.local.TeleVaultDatabase
import com.televault.android.data.remote.TeleVaultApiFactory
import com.televault.android.data.repository.DriveRepository
import com.televault.android.sync.SyncScheduler

class TeleVaultApp : Application(), ImageLoaderFactory {

    lateinit var prefs: PrefsManager
        private set
    lateinit var database: TeleVaultDatabase
        private set
    lateinit var apiFactory: TeleVaultApiFactory
        private set
    lateinit var repository: DriveRepository
        private set

    override fun onCreate() {
        super.onCreate()
        com.televault.android.util.LocalCrashLogger.install(this)
        createBackupNotificationChannel()

        prefs = PrefsManager(this)
        database = TeleVaultDatabase.getInstance(this)
        apiFactory = TeleVaultApiFactory(prefs)
        repository = DriveRepository(
            this,
            prefs,
            apiFactory,
            database.mediaBackupDao(),
            database.offlineDocumentDao(),
            database.syncHistoryDao()
        )

        if (prefs.isLoggedIn() && prefs.isAutoBackupEnabled()) {
            SyncScheduler.scheduleFromPrefs(this, prefs)
        } else {
            SyncScheduler.cancelAllBackupWork(this)
        }
    }

    override fun newImageLoader(): ImageLoader {
        return ImageLoader.Builder(this)
            .okHttpClient { apiFactory.imageOkHttpClient }
            .components {
                if (Build.VERSION.SDK_INT >= 28) add(ImageDecoderDecoder.Factory())
                else add(GifDecoder.Factory())
            }
            .crossfade(true)
            .build()
    }

    private fun createBackupNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                BACKUP_CHANNEL_ID,
                getString(R.string.backup_notification_channel_name),
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = getString(R.string.backup_notification_channel_desc)
                setShowBadge(false)
            }
            val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            manager.createNotificationChannel(channel)
        }
    }

    companion object {
        const val BACKUP_CHANNEL_ID = "televault_backup"
    }
}
