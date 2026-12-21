package com.vaultline.app

import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

/**
 * Android Quick Settings Tile ("Back up now") — no SYSTEM_ALERT_WINDOW needed.
 */
class BackupTileService : TileService() {

    override fun onStartListening() {
        super.onStartListening()
        qsTile?.apply {
            label = "Back up now"
            state = Tile.STATE_INACTIVE
            updateTile()
        }
    }

    override fun onClick() {
        super.onClick()
        AutoBackupWorker.runNow(applicationContext)
        qsTile?.apply {
            state = Tile.STATE_ACTIVE
            label = "Backing up..."
            updateTile()
        }
    }
}
