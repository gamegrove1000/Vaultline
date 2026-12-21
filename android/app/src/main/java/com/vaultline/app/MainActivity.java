package com.vaultline.app;

import android.content.Intent;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import androidx.core.content.pm.ShortcutInfoCompat;
import androidx.core.content.pm.ShortcutManagerCompat;
import androidx.core.graphics.drawable.IconCompat;
import com.getcapacitor.BridgeActivity;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        installNativeCrashHandler();
        registerPlugin(BiometricPlugin.class);
        registerPlugin(PhotoLibraryPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        publishSharingShortcut();
        handleShortcutIntent(getIntent());
    }

    private void installNativeCrashHandler() {
        final Thread.UncaughtExceptionHandler previous = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((thread, throwable) -> {
            try {
                String msg = throwable != null && throwable.getMessage() != null ? throwable.getMessage() : "Native error";
                // Scrub file paths / filenames before saving locally for next-launch upload
                msg = msg.replaceAll("[A-Za-z0-9._-]+\\.(jpg|jpeg|png|mp4|mov|vlt1|vlt2|vlt3)", "[redacted-file]");
                getSharedPreferences("vaultline_native_crash", MODE_PRIVATE)
                    .edit()
                    .putString("last_error", msg.substring(0, Math.min(msg.length(), 300)))
                    .putLong("last_crash_ms", System.currentTimeMillis())
                    .apply();
            } catch (Throwable ignored) {}
            if (previous != null) previous.uncaughtException(thread, throwable);
        });
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleShortcutIntent(intent);
    }

    private void publishSharingShortcut() {
        try {
            Set<String> categories = new HashSet<>(Collections.singletonList("com.vaultline.app.category.SEND_TO_LAPTOP"));
            Intent targetIntent = new Intent(this, ShareReceiverActivity.class);
            targetIntent.setAction(Intent.ACTION_SEND);
            ShortcutInfoCompat shortcut = new ShortcutInfoCompat.Builder(this, "direct_send_to_laptop")
                .setShortLabel("Send to laptop")
                .setLongLabel("Send to laptop with Vaultline")
                .setIcon(IconCompat.createWithResource(this, R.mipmap.ic_launcher))
                .setIntent(targetIntent)
                .setLongLived(true)
                .setCategories(categories)
                .build();
            ShortcutManagerCompat.pushDynamicShortcut(this, shortcut);
        } catch (Throwable ignored) {
            // Never block app launch if launcher does not support dynamic shortcuts
        }
    }

    private void handleShortcutIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if ("com.vaultline.app.ACTION_BACKUP_NOW".equals(action)) {
            try {
                AutoBackupWorker.Companion.runNow(this);
            } catch (Throwable ignored) {}
        }
    }
}
