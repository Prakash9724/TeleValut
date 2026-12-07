-keepattributes Signature,InnerClasses,EnclosingMethod,RuntimeVisibleAnnotations,AnnotationDefault

# Data models serialized by Gson / Retrofit
-keep class com.televault.android.data.remote.model.** { *; }
-keep class com.televault.android.data.local.** { *; }
-keep interface com.televault.android.data.remote.TeleVaultApi { *; }

# Keep @SerializedName fields for Gson reflection under R8
-keepclassmembers,allowobfuscation class * {
    @com.google.gson.annotations.SerializedName <fields>;
}

# Preserve Parcelable / BuildConfig
-keep class com.televault.android.BuildConfig { *; }

# WorkManager workers instantiated via reflection
-keep class * extends androidx.work.ListenableWorker {
    public <init>(android.content.Context, androidx.work.WorkerParameters);
}

# Retrofit & OkHttp
-dontwarn retrofit2.**
-dontwarn okhttp3.**
-dontwarn okio.**
-keepattributes Exceptions
-keepclassmembers class * {
    @retrofit2.http.* <methods>;
}

# Media3 / ExoPlayer
-keep class androidx.media3.** { *; }
-dontwarn androidx.media3.**
