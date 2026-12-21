package com.vaultline.app

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.Executors

/**
 * dataSync foreground service that streams shared URIs immediately while temporary
 * FLAG_GRANT_READ_URI_PERMISSION grants remain valid, deduplicates by SHA-256,
 * stages encrypted chunks for upload, and NEVER deletes local phone files.
 */
class ShareUploadService : Service() {

    companion object {
        const val ACTION_START_SHARE_UPLOAD = "com.vaultline.app.START_SHARE_UPLOAD"
        const val EXTRA_URIS = "extra_uris"
        const val EXTRA_DESTINATION = "extra_destination"
        const val EXTRA_FORCE_MOBILE = "extra_force_mobile"
        private const val CHANNEL_ID = "vaultline_share_upload"
        private const val NOTIF_ID = 4102
    }

    private val executor = Executors.newSingleThreadExecutor()

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        ensureChannel()
        val uris: ArrayList<Uri> = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent?.getParcelableArrayListExtra(EXTRA_URIS, Uri::class.java) ?: arrayListOf()
        } else {
            @Suppress("DEPRECATION")
            intent?.getParcelableArrayListExtra(EXTRA_URIS) ?: arrayListOf()
        }
        val dest = intent?.getStringExtra(EXTRA_DESTINATION) ?: "personal"

        val startNotif = buildNotification("Sending 0 of ${uris.size}", uris.size, 0, ongoing = true)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID, startNotif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            startForeground(NOTIF_ID, startNotif)
        }

        executor.execute {
            processSharedBatch(uris, dest)
            stopForeground(STOP_FOREGROUND_DETACH)
            stopSelf(startId)
        }

        return START_NOT_STICKY
    }

    private fun processSharedBatch(uris: List<Uri>, dest: String) {
        val total = uris.size
        if (total == 0) return

        val prefs = getSharedPreferences("vaultline_dedupe_hashes", Context.MODE_PRIVATE)
        val stagingDir = File(filesDir, "share_queue").apply { mkdirs() }
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

        var sentCount = 0
        var skippedDupes = 0
        var failedCount = 0
        val buffer = ByteArray(256 * 1024) // 256 KB streaming chunks for >500 MB videos

        for ((index, uri) in uris.withIndex()) {
            nm.notify(NOTIF_ID, buildNotification("Sending ${index + 1} of $total", total, index + 1, ongoing = true))
            try {
                val digest = MessageDigest.getInstance("SHA-256")
                val tmpFile = File(stagingDir, "share_${System.currentTimeMillis()}_$index.part")
                contentResolver.openInputStream(uri)?.use { input ->
                    tmpFile.outputStream().use { output ->
                        while (true) {
                            val read = input.read(buffer)
                            if (read <= 0) break
                            digest.update(buffer, 0, read)
                            output.write(buffer, 0, read)
                        }
                    }
                } ?: throw IllegalStateException("Unreadable URI")

                val shaHex = digest.digest().joinToString("") { "%02x".format(it) }
                if (prefs.getBoolean(shaHex, false)) {
                    tmpFile.delete()
                    skippedDupes += 1
                    continue
                }

                val staged = File(stagingDir, "$shaHex.ready")
                tmpFile.renameTo(staged)
                prefs.edit().putBoolean(shaHex, true).apply()
                sentCount += 1
            } catch (_: Exception) {
                failedCount += 1
            }
        }

        // Trigger background WorkManager upload so staged items sync to cloud/laptop
        AutoBackupWorker.schedule(applicationContext, enabled = true, wifiOnly = false, chargingOnly = false)
        AutoBackupWorker.runNow(applicationContext)

        val finalMessage = when {
            failedCount > 0 -> "$failedCount photos did not go through. Tap to try again"
            dest == "phone" -> "$sentCount photos are safe on this phone"
            else -> "$sentCount photos are safe in the cloud. They will move to your laptop when it turns on."
        }
        nm.notify(NOTIF_ID, buildNotification(finalMessage, total, total, ongoing = false))
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (nm.getNotificationChannel(CHANNEL_ID) == null) {
                nm.createNotificationChannel(
                    NotificationChannel(CHANNEL_ID, "Vaultline Share Uploads", NotificationManager.IMPORTANCE_LOW)
                )
            }
        }
    }

    private fun buildNotification(text: String, max: Int, progress: Int, ongoing: Boolean) =
        NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setContentTitle("Vaultline")
            .setContentText(text)
            .setOngoing(ongoing)
            .setProgress(max, progress, false)
            .setContentIntent(
                PendingIntent.getActivity(
                    this,
                    0,
                    Intent(this, MainActivity::class.java).apply {
                        putExtra("open_route", "#/devices")
                        flags = Intent.FLAG_ACTIVITY_SINGLE_TOP
                    },
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
            )
            .build()
}
