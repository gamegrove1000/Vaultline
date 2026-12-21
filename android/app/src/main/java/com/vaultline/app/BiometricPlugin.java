package com.vaultline.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(name = "VaultBiometric")
public class BiometricPlugin extends Plugin {
    private static final String KEY_ALIAS = "vaultline_biometric_key_v1";
    private static final String PREFS_NAME = "vaultline_bio_prefs";
    private static final String PREF_CIPHER = "bio_cipher";
    private static final String PREF_IV = "bio_iv";

    private SecretKey getOrCreateKey() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) {
            return ((KeyStore.SecretKeyEntry) ks.getEntry(KEY_ALIAS, null)).getSecretKey();
        }
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        kg.init(new KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return kg.generateKey();
    }

    @PluginMethod
    public void isAvailable(PluginCall call) {
        BiometricManager bm = BiometricManager.from(getContext());
        int can = bm.canAuthenticate(
                BiometricManager.Authenticators.BIOMETRIC_STRONG | BiometricManager.Authenticators.BIOMETRIC_WEAK
        );
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        boolean hasSaved = prefs.contains(PREF_CIPHER) && prefs.contains(PREF_IV);
        JSObject ret = new JSObject();
        ret.put("available", can == BiometricManager.BIOMETRIC_SUCCESS);
        ret.put("hasSaved", hasSaved);
        call.resolve(ret);
    }

    @PluginMethod
    public void saveSecret(PluginCall call) {
        String secret = call.getString("secret", "");
        if (secret == null || secret.isEmpty()) {
            call.reject("Missing secret");
            return;
        }
        try {
            SecretKey key = getOrCreateKey();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key);
            byte[] encrypted = cipher.doFinal(secret.getBytes(StandardCharsets.UTF_8));
            byte[] iv = cipher.getIV();

            SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit()
                    .putString(PREF_CIPHER, Base64.encodeToString(encrypted, Base64.NO_WRAP))
                    .putString(PREF_IV, Base64.encodeToString(iv, Base64.NO_WRAP))
                    .apply();

            call.resolve();
        } catch (Exception e) {
            call.reject("Could not save biometric key", e);
        }
    }

    @PluginMethod
    public void unlockWithPrompt(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String cipherB64 = prefs.getString(PREF_CIPHER, null);
        String ivB64 = prefs.getString(PREF_IV, null);
        if (cipherB64 == null || ivB64 == null) {
            call.reject("Fingerprint unlock is not set up yet.");
            return;
        }

        String title = call.getString("title", "Unlock your photos");
        String subtitle = call.getString("subtitle", "Use your fingerprint or face");

        getActivity().runOnUiThread(() -> {
            BiometricPrompt prompt = new BiometricPrompt(
                    getActivity(),
                    ContextCompat.getMainExecutor(getContext()),
                    new BiometricPrompt.AuthenticationCallback() {
                        @Override
                        public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                            try {
                                SecretKey key = getOrCreateKey();
                                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                                byte[] iv = Base64.decode(ivB64, Base64.NO_WRAP);
                                byte[] enc = Base64.decode(cipherB64, Base64.NO_WRAP);
                                cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));
                                String plain = new String(cipher.doFinal(enc), StandardCharsets.UTF_8);
                                JSObject ret = new JSObject();
                                ret.put("secret", plain);
                                call.resolve(ret);
                            } catch (Exception e) {
                                call.reject("Could not unlock with fingerprint", e);
                            }
                        }

                        @Override
                        public void onAuthenticationError(int errorCode, @NonNull CharSequence errString) {
                            call.reject(errString.toString());
                        }
                    }
            );

            BiometricPrompt.PromptInfo info = new BiometricPrompt.PromptInfo.Builder()
                    .setTitle(title)
                    .setSubtitle(subtitle)
                    .setNegativeButtonText("Use password")
                    .build();
            prompt.authenticate(info);
        });
    }

    @PluginMethod
    public void clearSecret(PluginCall call) {
        getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit().clear().apply();
        call.resolve();
    }
}
