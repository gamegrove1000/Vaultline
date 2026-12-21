package com.vaultline.app

import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat

/**
 * Lightweight native bottom-sheet Activity for Android's Share menu (ACTION_SEND / ACTION_SEND_MULTIPLE).
 * Appears in <1s without booting the WebView, never deletes local photos, and hands off URIs to ShareUploadService.
 */
class ShareReceiverActivity : AppCompatActivity() {

    private val sharedUris = ArrayList<Uri>()
    private var totalBytes: Long = 0L
    private var currentDest = "personal" // personal | family | phone
    private var forceSendOnMobile = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        collectSharedUris(intent)
        if (sharedUris.isEmpty()) {
            finish()
            return
        }

        val prefs = getSharedPreferences("vaultline_share_prefs", Context.MODE_PRIVATE)
        currentDest = prefs.getString("destination", "personal") ?: "personal"
        val isSignedIn = prefs.getBoolean("signed_in", true)
        val isLocked = prefs.getBoolean("vault_locked", false)
        val wifiOnly = prefs.getBoolean("wifi_only", true)

        setContentView(buildSheetUi(isSignedIn, isLocked, wifiOnly))
    }

    private fun collectSharedUris(intent: Intent?) {
        if (intent == null) return
        val seen = LinkedHashSet<Uri>()

        when (intent.action) {
            Intent.ACTION_SEND -> {
                val uri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableExtra(Intent.EXTRA_STREAM)
                }
                if (uri != null) seen.add(uri)
            }
            Intent.ACTION_SEND_MULTIPLE -> {
                val list = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM)
                }
                list?.forEach { seen.add(it) }
            }
        }

        val clip = intent.clipData
        if (clip != null) {
            for (i in 0 until clip.itemCount) {
                clip.getItemAt(i)?.uri?.let { seen.add(it) }
            }
        }

        sharedUris.clear()
        sharedUris.addAll(seen)
        totalBytes = 0L
        for (uri in sharedUris.take(1000)) {
            totalBytes += queryFileSize(uri)
        }
    }

    private fun queryFileSize(uri: Uri): Long {
        return try {
            contentResolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)?.use { c ->
                val idx = c.getColumnIndex(OpenableColumns.SIZE)
                if (idx >= 0 && c.moveToFirst()) c.getLong(idx) else 0L
            } ?: 0L
        } catch (_: Exception) {
            0L
        }
    }

    private fun formatSize(bytes: Long): String {
        if (bytes <= 0L) return "0 MB"
        val gb = bytes / (1024.0 * 1024.0 * 1024.0)
        if (gb >= 1.0) return String.format("%.1f GB", gb)
        val mb = bytes / (1024.0 * 1024.0)
        return String.format("%.1f MB", if (mb < 0.1) 0.1 else mb)
    }

    private fun destLabel(dest: String): String = when (dest) {
        "family" -> "To the family laptop"
        "phone" -> "Kept on this phone"
        else -> "To your laptop"
    }

    private fun isOnWifi(): Boolean {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return true
        val net = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(net) ?: return false
        return caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
    }

    private fun buildSheetUi(isSignedIn: Boolean, isLocked: Boolean, wifiOnly: Boolean): View {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.BOTTOM
            setBackgroundColor(Color.parseColor("#99040714"))
            setOnClickListener { finish() }
        }

        val sheet = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 42, 48, 56)
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#0E1638"))
                cornerRadii = floatArrayOf(56f, 56f, 56f, 56f, 0f, 0f, 0f, 0f)
                setStroke(2, Color.parseColor("#33E2ECFF"))
            }
            setOnClickListener { /* absorb tap inside sheet */ }
        }

        val header = TextView(this).apply {
            val count = sharedUris.size
            val noun = if (count == 1) "photo" else "photos"
            text = "Send $count $noun (${formatSize(totalBytes)})?"
            setTextColor(Color.parseColor("#F1F5FF"))
            textSize = 20f
        }
        sheet.addView(header)

        // Thumbnail strip (up to 8 previews for instant <1s render)
        val scroll = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            setPadding(0, 24, 0, 24)
        }
        val strip = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        for (uri in sharedUris.take(8)) {
            val img = ImageView(this).apply {
                layoutParams = LinearLayout.LayoutParams(150, 150).apply { rightMargin = 16 }
                scaleType = ImageView.ScaleType.CENTER_CROP
                setBackgroundColor(Color.parseColor("#18163F"))
                try {
                    setImageURI(uri)
                } catch (_: Exception) {
                }
            }
            strip.addView(img)
        }
        scroll.addView(strip)
        sheet.addView(scroll)

        if (!isSignedIn) {
            val note = TextView(this).apply {
                text = "Open Vaultline to sign in"
                setTextColor(Color.parseColor("#9AA7C7"))
                textSize = 15f
                setPadding(0, 8, 0, 24)
            }
            sheet.addView(note)
            val openBtn = makePillButton("Open Vaultline", true) {
                startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                finish()
            }
            sheet.addView(openBtn)
            root.addView(sheet, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
            return root
        }

        // Destination row with small "Change"
        val destRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, 4, 0, 20)
        }
        val destText = TextView(this).apply {
            text = destLabel(currentDest)
            setTextColor(Color.parseColor("#9AA7C7"))
            textSize = 15f
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        val changeBtn = TextView(this).apply {
            text = "Change"
            setTextColor(Color.parseColor("#A8C5FF"))
            textSize = 14f
            setPadding(24, 12, 8, 12)
            setOnClickListener {
                currentDest = when (currentDest) {
                    "personal" -> "family"
                    "family" -> "phone"
                    else -> "personal"
                }
                getSharedPreferences("vaultline_share_prefs", Context.MODE_PRIVATE)
                    .edit().putString("destination", currentDest).apply()
                destText.text = destLabel(currentDest)
            }
        }
        destRow.addView(destText)
        destRow.addView(changeBtn)
        sheet.addView(destRow)

        val pwInput = EditText(this).apply {
            hint = "Your password"
            setHintTextColor(Color.parseColor("#677599"))
            setTextColor(Color.parseColor("#F1F5FF"))
            visibility = if (isLocked) View.VISIBLE else View.GONE
        }
        sheet.addView(pwInput)

        if (wifiOnly && !isOnWifi()) {
            val wifiNote = TextView(this).apply {
                text = "Wi-Fi only is on. Tap below to send on mobile data anyway."
                setTextColor(Color.parseColor("#F0C97A"))
                textSize = 13.5f
                setPadding(0, 0, 0, 14)
            }
            sheet.addView(wifiNote)
        }

        val sendLabel = if (wifiOnly && !isOnWifi()) "Send now anyway" else "Send"
        val sendBtn = makePillButton(sendLabel, true) {
            forceSendOnMobile = wifiOnly && !isOnWifi()
            if (isLocked && pwInput.text.isNullOrBlank()) {
                promptBiometricThenSend()
            } else {
                startUploadServiceAndFinish()
            }
        }
        sheet.addView(sendBtn)

        val cancelBtn = makePillButton("Cancel", false) { finish() }
        sheet.addView(cancelBtn)

        root.addView(sheet, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        return root
    }

    private fun makePillButton(label: String, primary: Boolean, onClick: () -> Unit): Button {
        return Button(this).apply {
            text = label
            isAllCaps = false
            textSize = 15.5f
            setTextColor(Color.parseColor(if (primary) "#070B1D" else "#F1F5FF"))
            background = GradientDrawable().apply {
                setColor(Color.parseColor(if (primary) "#E6EFFF" else "#1FFFFFFF"))
                cornerRadius = 999f
            }
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 136).apply {
                topMargin = 16
            }
            setOnClickListener { onClick() }
        }
    }

    private fun promptBiometricThenSend() {
        val mgr = BiometricManager.from(this)
        val canAuth = mgr.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG)
        if (canAuth != BiometricManager.BIOMETRIC_SUCCESS) {
            Toast.makeText(this, "Enter your password to unlock.", Toast.LENGTH_SHORT).show()
            return
        }
        val prompt = BiometricPrompt(
            this,
            ContextCompat.getMainExecutor(this),
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    startUploadServiceAndFinish()
                }
            }
        )
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle("Unlock Vaultline")
            .setNegativeButtonText("Cancel")
            .build()
        prompt.authenticate(info)
    }

    private fun startUploadServiceAndFinish() {
        val svcIntent = Intent(this, ShareUploadService::class.java).apply {
            action = ShareUploadService.ACTION_START_SHARE_UPLOAD
            putParcelableArrayListExtra(ShareUploadService.EXTRA_URIS, sharedUris)
            putExtra(ShareUploadService.EXTRA_DESTINATION, currentDest)
            putExtra(ShareUploadService.EXTRA_FORCE_MOBILE, forceSendOnMobile)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        // Forward ClipData so the foreground service inherits read URI permissions cleanly
        val clip = android.content.ClipData.newRawUri("shared", sharedUris.first())
        for (i in 1 until sharedUris.size) {
            clip.addItem(android.content.ClipData.Item(sharedUris[i]))
        }
        svcIntent.clipData = clip

        ContextCompat.startForegroundService(this, svcIntent)
        finish()
    }
}
