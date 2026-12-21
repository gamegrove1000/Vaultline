package com.vaultline.app

import android.Manifest
import android.app.Activity
import android.content.ContentUris
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.provider.Settings
import android.util.Base64
import android.util.Size
import androidx.activity.result.ActivityResult
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.security.MessageDigest

@CapacitorPlugin(
    name = "PhotoLibrary",
    permissions = [
        Permission(
            alias = "media",
            strings = [
                Manifest.permission.READ_MEDIA_IMAGES,
                Manifest.permission.READ_MEDIA_VIDEO
            ]
        ),
        Permission(
            alias = "mediaSelected",
            strings = [Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED]
        ),
        Permission(
            alias = "legacyStorage",
            strings = [Manifest.permission.READ_EXTERNAL_STORAGE]
        )
    ]
)
class PhotoLibraryPlugin : Plugin() {
    private var deleteLauncher: ActivityResultLauncher<IntentSenderRequest>? = null
    private var pendingDeleteCall: PluginCall? = null

    override fun load() {
        super.load()
        deleteLauncher = bridge.registerForActivityResult(
            ActivityResultContracts.StartIntentSenderForResult()
        ) { result: ActivityResult ->
            val call = pendingDeleteCall ?: return@registerForActivityResult
            pendingDeleteCall = null
            val res = JSObject()
            if (result.resultCode == Activity.RESULT_OK) {
                res.put("deleted", true)
                res.put("cancelled", false)
            } else {
                res.put("deleted", false)
                res.put("cancelled", true)
            }
            call.resolve(res)
        }
    }

    private fun computePermissionStatus(): String {
        val ctx = context
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            val img = ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_MEDIA_IMAGES) == PackageManager.PERMISSION_GRANTED
            val vid = ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_MEDIA_VIDEO) == PackageManager.PERMISSION_GRANTED
            val sel = ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED) == PackageManager.PERMISSION_GRANTED
            when {
                img && vid -> "granted"
                sel || img || vid -> "partial"
                else -> "denied"
            }
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val img = ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_MEDIA_IMAGES) == PackageManager.PERMISSION_GRANTED
            val vid = ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_MEDIA_VIDEO) == PackageManager.PERMISSION_GRANTED
            if (img && vid) "granted" else if (img || vid) "partial" else "denied"
        } else {
            val leg = ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED
            if (leg) "granted" else "denied"
        }
    }

    @PluginMethod
    fun getPermissionStatus(call: PluginCall) {
        val res = JSObject()
        res.put("status", computePermissionStatus())
        call.resolve(res)
    }

    @PluginMethod
    fun requestMediaPermissions(call: PluginCall) {
        val current = computePermissionStatus()
        if (current == "granted") {
            val res = JSObject()
            res.put("status", "granted")
            call.resolve(res)
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            requestPermissionForAlias("media", call, "mediaPermCallback")
        } else {
            requestPermissionForAlias("legacyStorage", call, "mediaPermCallback")
        }
    }

    @PermissionCallback
    private fun mediaPermCallback(call: PluginCall) {
        val res = JSObject()
        res.put("status", computePermissionStatus())
        call.resolve(res)
    }

    @PluginMethod
    fun openAppSettings(call: PluginCall) {
        val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
            data = Uri.fromParts("package", context.packageName, null)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
        call.resolve()
    }

    @PluginMethod
    fun openBatteryOptimizationSettings(call: PluginCall) {
        val intent = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
        call.resolve()
    }

    @PluginMethod
    fun listMedia(call: PluginCall) {
        val offset = call.getInt("offset", 0) ?: 0
        val limit = call.getInt("limit", 200) ?: 200
        val items = JSArray()

        val collection = MediaStore.Files.getContentUri("external")
        val projection = arrayOf(
            MediaStore.Files.FileColumns._ID,
            MediaStore.Files.FileColumns.DISPLAY_NAME,
            MediaStore.Files.FileColumns.DATE_TAKEN,
            MediaStore.Files.FileColumns.DATE_ADDED,
            MediaStore.Files.FileColumns.SIZE,
            MediaStore.Files.FileColumns.MIME_TYPE,
            MediaStore.Files.FileColumns.MEDIA_TYPE,
            MediaStore.Images.Media.BUCKET_DISPLAY_NAME
        )
        val selection = "${MediaStore.Files.FileColumns.MEDIA_TYPE}=? OR ${MediaStore.Files.FileColumns.MEDIA_TYPE}=?"
        val selectionArgs = arrayOf(
            MediaStore.Files.FileColumns.MEDIA_TYPE_IMAGE.toString(),
            MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO.toString()
        )
        val sortOrder = "${MediaStore.Files.FileColumns.DATE_TAKEN} DESC, ${MediaStore.Files.FileColumns.DATE_ADDED} DESC"

        context.contentResolver.query(collection, projection, selection, selectionArgs, sortOrder)?.use { cursor ->
            val idCol = cursor.getColumnIndexOrThrow(MediaStore.Files.FileColumns._ID)
            val nameCol = cursor.getColumnIndexOrThrow(MediaStore.Files.FileColumns.DISPLAY_NAME)
            val dateCol = cursor.getColumnIndexOrThrow(MediaStore.Files.FileColumns.DATE_TAKEN)
            val addedCol = cursor.getColumnIndexOrThrow(MediaStore.Files.FileColumns.DATE_ADDED)
            val sizeCol = cursor.getColumnIndexOrThrow(MediaStore.Files.FileColumns.SIZE)
            val mimeCol = cursor.getColumnIndexOrThrow(MediaStore.Files.FileColumns.MIME_TYPE)
            val typeCol = cursor.getColumnIndexOrThrow(MediaStore.Files.FileColumns.MEDIA_TYPE)
            val bucketCol = cursor.getColumnIndex(MediaStore.Images.Media.BUCKET_DISPLAY_NAME)

            var idx = 0
            var count = 0
            while (cursor.moveToNext()) {
                if (idx < offset) {
                    idx++
                    continue
                }
                if (count >= limit) break
                val id = cursor.getLong(idCol)
                val mediaType = cursor.getInt(typeCol)
                val dateTakenMs = cursor.getLong(dateCol).let { if (it > 0) it else cursor.getLong(addedCol) * 1000L }

                val obj = JSObject().apply {
                    put("id", id.toString())
                    put("filename", cursor.getString(nameCol) ?: "photo_$id")
                    put("dateTaken", dateTakenMs)
                    put("sizeBytes", cursor.getLong(sizeCol))
                    put("mimeType", cursor.getString(mimeCol) ?: "application/octet-stream")
                    put("mediaType", if (mediaType == MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO) "video" else "image")
                    put("album", if (bucketCol >= 0) (cursor.getString(bucketCol) ?: "Camera") else "Camera")
                }
                items.put(obj)
                idx++
                count++
            }
        }

        val res = JSObject()
        res.put("items", items)
        call.resolve(res)
    }

    @PluginMethod
    fun readChunk(call: PluginCall) {
        val idStr = call.getString("id") ?: return call.reject("Missing id")
        val mediaType = call.getString("mediaType", "image")
        val offset = (call.getInt("offset", 0) ?: 0).toLong()
        val length = call.getInt("length", 1024 * 1024) ?: (1024 * 1024)

        val baseUri = if (mediaType == "video") {
            MediaStore.Video.Media.EXTERNAL_CONTENT_URI
        } else {
            MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        }
        val uri = ContentUris.withAppendedId(baseUri, idStr.toLong())

        try {
            context.contentResolver.openInputStream(uri)?.use { stream: InputStream ->
                if (offset > 0) {
                    var remaining = offset
                    while (remaining > 0) {
                        val skipped = stream.skip(remaining)
                        if (skipped <= 0) break
                        remaining -= skipped
                    }
                }
                val buf = ByteArray(length)
                val read = stream.read(buf, 0, length)
                val out = JSObject()
                if (read <= 0) {
                    out.put("data", "")
                    out.put("bytesRead", 0)
                    out.put("eof", true)
                } else {
                    out.put("data", Base64.encodeToString(buf, 0, read, Base64.NO_WRAP))
                    out.put("bytesRead", read)
                    out.put("eof", read < length)
                }
                call.resolve(out)
            } ?: call.reject("Cannot open file")
        } catch (e: Exception) {
            call.reject("Chunk read failed", e)
        }
    }

    @PluginMethod
    fun requestDeletePhotos(call: PluginCall) {
        val idsArray = call.getArray("ids") ?: return call.reject("Missing ids")
        val uris = mutableListOf<Uri>()
        for (i in 0 until idsArray.length()) {
            val idStr = idsArray.optString(i)
            val id = idStr.toLongOrNull() ?: continue
            uris.add(ContentUris.withAppendedId(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, id))
        }
        if (uris.isEmpty()) {
            val res = JSObject()
            res.put("deleted", false)
            res.put("cancelled", false)
            call.resolve(res)
            return
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val pendingIntent = MediaStore.createDeleteRequest(context.contentResolver, uris)
            val req = IntentSenderRequest.Builder(pendingIntent.intentSender).build()
            pendingDeleteCall = call
            deleteLauncher?.launch(req)
        } else {
            var count = 0
            for (u in uris) {
                count += context.contentResolver.delete(u, null, null)
            }
            val res = JSObject()
            res.put("deleted", count > 0)
            res.put("deletedCount", count)
            res.put("cancelled", false)
            call.resolve(res)
        }
    }

    @PluginMethod
    fun scheduleAutoBackup(call: PluginCall) {
        val enabled = call.getBoolean("enabled", true) ?: true
        val wifiOnly = call.getBoolean("wifiOnly", true) ?: true
        val chargingOnly = call.getBoolean("chargingOnly", true) ?: true

        val prefs = context.getSharedPreferences(AutoBackupWorker.PREFS, Context.MODE_PRIVATE)
        prefs.edit()
            .putBoolean("enabled", enabled)
            .putBoolean("wifiOnly", wifiOnly)
            .putBoolean("chargingOnly", chargingOnly)
            .apply()

        if (enabled) {
            AutoBackupWorker.scheduleAll(context, wifiOnly, chargingOnly)
        } else {
            AutoBackupWorker.cancelAll(context)
        }
        call.resolve()
    }

    @PluginMethod
    fun runBackupNow(call: PluginCall) {
        val prefs = context.getSharedPreferences(AutoBackupWorker.PREFS, Context.MODE_PRIVATE)
        val wifiOnly = prefs.getBoolean("wifiOnly", false)
        val chargingOnly = prefs.getBoolean("chargingOnly", false)
        AutoBackupWorker.enqueueImmediate(context, wifiOnly, chargingOnly)
        call.resolve()
    }

    /**
     * Native fast thumbnail via MediaStore.loadThumbnail (photos) or MediaMetadataRetriever (videos).
     * Writes a small JPEG to cacheDir and returns its file path so WebView loads raw binary (no base64).
     */
    @PluginMethod
    fun getNativeThumbnail(call: PluginCall) {
        val idStr = call.getString("id") ?: return call.reject("Missing id")
        val mediaType = call.getString("mediaType", "image") ?: "image"
        val sizePx = call.getInt("size", 320) ?: 320
        val baseUri = if (mediaType == "video") MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        val uri = ContentUris.withAppendedId(baseUri, idStr.toLong())

        try {
            val bmp: Bitmap? = if (mediaType == "video") {
                val retriever = MediaMetadataRetriever()
                try {
                    retriever.setDataSource(context, uri)
                    retriever.getFrameAtTime(0, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
                } finally {
                    retriever.release()
                }
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                context.contentResolver.loadThumbnail(uri, Size(sizePx, sizePx), null)
            } else {
                @Suppress("DEPRECATION")
                MediaStore.Images.Thumbnails.getThumbnail(
                    context.contentResolver,
                    idStr.toLong(),
                    MediaStore.Images.Thumbnails.MINI_KIND,
                    null
                )
            }

            if (bmp == null) return call.reject("Could not generate thumbnail")
            val dir = File(context.cacheDir, "vl_thumbs").apply { mkdirs() }
            val outFile = File(dir, "thumb_${idStr}.jpg")
            FileOutputStream(outFile).use { fos ->
                bmp.compress(Bitmap.CompressFormat.JPEG, 78, fos)
            }
            bmp.recycle()

            val res = JSObject()
            res.put("path", outFile.absolutePath)
            res.put("sizeBytes", outFile.length())
            call.resolve(res)
        } catch (e: Exception) {
            call.reject("Native thumbnail failed", e)
        }
    }

    /**
     * Computes full SHA-256 natively in 256 KB streaming chunks without sending bytes through WebView.
     */
    @PluginMethod
    fun hashMediaFile(call: PluginCall) {
        val idStr = call.getString("id") ?: return call.reject("Missing id")
        val mediaType = call.getString("mediaType", "image") ?: "image"
        val baseUri = if (mediaType == "video") MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        val uri = ContentUris.withAppendedId(baseUri, idStr.toLong())

        try {
            val digest = MessageDigest.getInstance("SHA-256")
            var totalBytes = 0L
            val buf = ByteArray(256 * 1024)
            context.contentResolver.openInputStream(uri)?.use { stream ->
                while (true) {
                    val n = stream.read(buf)
                    if (n <= 0) break
                    digest.update(buf, 0, n)
                    totalBytes += n
                }
            } ?: return call.reject("Cannot open file")

            val hex = digest.digest().joinToString("") { "%02x".format(it) }
            val res = JSObject()
            res.put("sha256", hex)
            res.put("sizeBytes", totalBytes)
            call.resolve(res)
        } catch (e: Exception) {
            call.reject("Native hash failed", e)
        }
    }

    /**
     * Stages a binary chunk (4-8 MB) to cacheDir so WebView fetches raw ArrayBuffer (no base64).
     */
    @PluginMethod
    fun stageChunkBinary(call: PluginCall) {
        val idStr = call.getString("id") ?: return call.reject("Missing id")
        val mediaType = call.getString("mediaType", "image") ?: "image"
        val offset = (call.getInt("offset", 0) ?: 0).toLong()
        val length = call.getInt("length", 4 * 1024 * 1024) ?: (4 * 1024 * 1024)
        val baseUri = if (mediaType == "video") MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        val uri = ContentUris.withAppendedId(baseUri, idStr.toLong())

        try {
            val dir = File(context.cacheDir, "vl_chunks").apply { mkdirs() }
            val outFile = File(dir, "chunk_${idStr}_${offset}.bin")
            var written = 0
            context.contentResolver.openInputStream(uri)?.use { stream ->
                var remaining = offset
                while (remaining > 0) {
                    val skipped = stream.skip(remaining)
                    if (skipped <= 0) break
                    remaining -= skipped
                }
                FileOutputStream(outFile).use { fos ->
                    val buf = ByteArray(256 * 1024)
                    while (written < length) {
                        val toRead = minOf(buf.size, length - written)
                        val n = stream.read(buf, 0, toRead)
                        if (n <= 0) break
                        fos.write(buf, 0, n)
                        written += n
                    }
                }
            } ?: return call.reject("Cannot open file")

            val res = JSObject()
            res.put("path", outFile.absolutePath)
            res.put("bytesRead", written)
            res.put("eof", written < length)
            call.resolve(res)
        } catch (e: Exception) {
            call.reject("Binary chunk stage failed", e)
        }
    }
}
