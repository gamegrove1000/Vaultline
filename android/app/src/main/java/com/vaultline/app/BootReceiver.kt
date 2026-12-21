package com.vaultline.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val prefs = context.getSharedPreferences(AutoBackupWorker.PREFS, Context.MODE_PRIVATE)
        if (prefs.getBoolean("enabled", false)) {
            val wifiOnly = prefs.getBoolean("wifiOnly", true)
            val chargingOnly = prefs.getBoolean("chargingOnly", true)
            AutoBackupWorker.scheduleAll(context, wifiOnly, chargingOnly)
        }
    }
}
