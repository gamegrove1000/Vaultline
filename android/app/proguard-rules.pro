# Keep Vaultline native plugins, workers, receivers, and Capacitor bridge methods
-keep class com.vaultline.app.** { *; }
-keep class com.capacitorjs.plugins.** { *; }
-keep class com.getcapacitor.** { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keepclassmembers class * extends com.getcapacitor.Plugin {
    @com.getcapacitor.PluginMethod public *;
}
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# Keep WorkManager, Room database implementations, and App Startup initializers
-keep class androidx.work.** { *; }
-keep class * extends androidx.work.Worker { *; }
-keep class * extends androidx.work.CoroutineWorker { *; }
-keep class * extends androidx.room.RoomDatabase { *; }
-keep class * extends androidx.room.RoomDatabase$Builder { *; }
-keep class androidx.work.impl.WorkDatabase_Impl { *; }
-keep class androidx.startup.** { *; }
-keep class * extends androidx.startup.Initializer { *; }

# Keep BiometricPrompt and SplashScreen
-keep class androidx.biometric.** { *; }
-keep class androidx.core.splashscreen.** { *; }
