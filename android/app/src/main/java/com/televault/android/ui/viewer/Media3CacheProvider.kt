package com.televault.android.ui.viewer

import android.content.Context
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.datasource.okhttp.OkHttpDataSource
import okhttp3.OkHttpClient
import java.io.File

@OptIn(UnstableApi::class)
object Media3CacheProvider {

    @Volatile
    private var cache: SimpleCache? = null

    fun getCache(context: Context, maxBytes: Long = 256L * 1024L * 1024L): SimpleCache {
        return cache ?: synchronized(this) {
            cache ?: run {
                val dir = File(context.applicationContext.cacheDir, "media3_cache").apply { mkdirs() }
                SimpleCache(
                    dir,
                    LeastRecentlyUsedCacheEvictor(maxBytes),
                    StandaloneDatabaseProvider(context.applicationContext)
                ).also { cache = it }
            }
        }
    }

    fun buildCacheDataSourceFactory(
        context: Context,
        okHttpClient: OkHttpClient,
        maxCacheMb: Int
    ): CacheDataSource.Factory {
        val upstream = OkHttpDataSource.Factory(okHttpClient)
        val simpleCache = getCache(context, maxCacheMb.toLong() * 1024L * 1024L)
        return CacheDataSource.Factory()
            .setCache(simpleCache)
            .setUpstreamDataSourceFactory(upstream)
            .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)
    }

    fun clear(context: Context) {
        synchronized(this) {
            runCatching { cache?.release() }
            cache = null
            File(context.applicationContext.cacheDir, "media3_cache").deleteRecursively()
        }
    }
}
