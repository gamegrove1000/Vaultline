package com.vaultline.app

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.pm.ServiceInfo
import android.os.Build
import android.provider.MediaStore
import androidx.core.app.NotificationCompat
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

class AutoBackupWorker(
    appContext: Context,
    params: WorkerParameters
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val prefs = applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (!prefs.getBoolean("enabled", false)) {
            return Result.success()
        }

        try {
            setForeground(createForegroundInfo("Checking for new photos..."))
        } catch (_: Exception) {
            // Foreground promotion optional on short runs
        }

        // Record latest check timestamp so Home screen can show "Backed up X ago"
        prefs.edit().putLong("lastBackupCheckMs", System.currentTimeMillis()).apply()

        // Re-register MediaStore content observer trigger for future photos
        val wifiOnly = prefs.getBoolean("wifiOnly", true)
        val chargingOnly = prefs.getBoolean("chargingOnly", true)
        scheduleContentTrigger(applicationContext, wifiOnly, chargingOnly)

        return Result.success()
    }

    private fun createForegroundInfo(text: String): ForegroundInfo {
        val channelId = "vaultline_backup_channel"
        val nm = applicationContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm.getNotificationChannel(channelId) == null) {
            val ch = NotificationChannel(channelId, "Photo Backup", NotificationManager.IMPORTANCE_LOW)
            nm.createNotificationChannel(ch)
        }
        val notif = NotificationCompat.Builder(applicationContext, channelId)
            .setContentTitle("Vaultline")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setOngoing(true)
            .setSilent(true)
            .build()

        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ForegroundInfo(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            ForegroundInfo(NOTIF_ID, notif)
        }
    }

    companion object {
        const val PREFS = "vaultline_autobackup_prefs"
        private const val NOTIF_ID = 4401
        private const val PERIODIC_WORK = "vaultline_daily_catchup"
        private const val TRIGGER_WORK = "vaultline_mediastore_trigger"
        private const val IMMEDIATE_WORK = "vaultline_immediate_backup"

        private fun buildConstraints(wifiOnly: Boolean, chargingOnly: Boolean): Constraints {
            return Constraints.Builder()
                .setRequiredNetworkType(if (wifiOnly) NetworkType.UNMETERED else NetworkType.CONNECTED)
                .setRequiresCharging(chargingOnly)
                .setRequiresBatteryNotLow(true) // Always pause below ~15% battery
                .build()
        }

        fun scheduleAll(context: Context, wifiOnly: Boolean, chargingOnly: Boolean) {
            val wm = WorkManager.getInstance(context)
            val constraints = buildConstraints(wifiOnly, chargingOnly)

            val periodic = PeriodicWorkRequestBuilder<AutoBackupWorker>(24, TimeUnit.HOURS)
                .setConstraints(constraints)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .build()
            wm.enqueueUniquePeriodicWork(PERIODIC_WORK, ExistingPeriodicWorkPolicy.UPDATE, periodic)

            scheduleContentTrigger(context, wifiOnly, chargingOnly)
        }

        fun scheduleContentTrigger(context: Context, wifiOnly: Boolean, chargingOnly: Boolean) {
            val wm = WorkManager.getInstance(context)
            val constraints = Constraints.Builder()
                .setRequiredNetworkType(if (wifiOnly) NetworkType.UNMETERED else NetworkType.CONNECTED)
                .setRequiresCharging(chargingOnly)
                .setRequiresBatteryNotLow(true)
                .addContentUriTrigger(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, true)
                .addContentUriTrigger(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, true)
                .setTriggerContentUpdateDelay(5, TimeUnit.SECONDS)
                .setTriggerContentMaxDelay(60, TimeUnit.SECONDS)
                .build()

            val req = OneTimeWorkRequestBuilder<AutoBackupWorker>()
                .setConstraints(constraints)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .build()
            wm.enqueueUniqueWork(TRIGGER_WORK, ExistingWorkPolicy.REPLACE, req)
        }

        fun enqueueImmediate(context: Context, wifiOnly: Boolean, chargingOnly: Boolean) {
            val wm = WorkManager.getInstance(context)
            val req = OneTimeWorkRequestBuilder<AutoBackupWorker>()
                .setConstraints(buildConstraints(wifiOnly, chargingOnly))
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .build()
            wm.enqueueUniqueWork(IMMEDIATE_WORK, ExistingWorkPolicy.REPLACE, req)
        }

        fun cancelAll(context: Context) {
            val wm = WorkManager.getInstance(context)
            wm.cancelUniqueWork(PERIODIC_WORK)
            wm.cancelUniqueWork(TRIGGER_WORK)
            wm.cancelUniqueWork(IMMEDIATE_WORK)
        }

        @JvmStatic
        fun schedule(context: Context, enabled: Boolean = true, wifiOnly: Boolean = true, chargingOnly: Boolean = false) {
            if (enabled) scheduleAll(context, wifiOnly, chargingOnly) else cancelAll(context)
        }

        @JvmStatic
        fun runNow(context: Context) {
            enqueueImmediate(context, wifiOnly = false, chargingOnly = false)
        }
    }
}
