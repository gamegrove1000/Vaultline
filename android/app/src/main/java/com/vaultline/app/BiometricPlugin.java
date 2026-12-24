package com.vaultline.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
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

/**
 * Wraps ONLY the 32-byte Subern master key (never a password or plaintext key)
 * inside an Android Keystore AES-256-GCM key that requires biometric or device credential.
 */
@CapacitorPlugin(name = "VaultBiometric")
public class BiometricPlugin extends Plugin {
    private static final String KEY_ALIAS = "subern_master_key_bio_v2";
    private static final String LEGACY_KEY_ALIAS = "vaultline_biometric_key_v1";
    private static final String PREFS_NAME = "subern_master_key_prefs";
    private static final String LEGACY_PREFS_NAME = "vaultline_bio_prefs";
    private static final String PREF_CIPHER = "wrapped_mk_cipher";
    private static final String PREF_IV = "wrapped_mk_iv";

    private int getAllowedAuthenticators() {
        return BiometricManager.Authenticators.BIOMETRIC_STRONG
                | BiometricManager.Authenticators.DEVICE_CREDENTIAL;
    }

    private SecretKey getOrCreateKey() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) {
            return ((KeyStore.SecretKeyEntry) ks.getEntry(KEY_ALIAS, null)).getSecretKey();
        }
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        KeyGenParameterSpec.Builder builder = new KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setUserAuthenticationRequired(true);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            builder.setUserAuthenticationParameters(
                    0,
                    KeyProperties.AUTH_BIOMETRIC_STRONG | KeyProperties.AUTH_DEVICE_CREDENTIAL
            );
        } else {
            // API < 30 fallback: require recent biometric/device credential auth
            builder.setUserAuthenticationValidityDurationSeconds(30);
        }

        kg.init(builder.build());
        return kg.generateKey();
    }

    @PluginMethod
    public void isAvailable(PluginCall call) {
        BiometricManager bm = BiometricManager.from(getContext());
        int can = bm.canAuthenticate(getAllowedAuthenticators());
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        boolean hasSaved = prefs.contains(PREF_CIPHER) && prefs.contains(PREF_IV);
        JSObject ret = new JSObject();
        ret.put("available", can == BiometricManager.BIOMETRIC_SUCCESS);
        ret.put("hasSaved", hasSaved);
        call.resolve(ret);
    }

    /**
     * Wraps the base64-encoded 32-byte master key with the Android Keystore key
     * after biometric or device credential confirmation.
     */
    @PluginMethod
    public void saveWrappedMasterKey(PluginCall call) {
        String masterKeyB64 = call.getString("masterKeyB64", "");
        if (masterKeyB64 == null || masterKeyB64.isEmpty()) {
            call.reject("Missing master key");
            return;
        }
        String title = call.getString("title", "Enable fingerprint unlock");
        String subtitle = call.getString("subtitle", "Confirm your fingerprint or device PIN to unlock Subern faster");

        getActivity().runOnUiThread(() -> {
            try {
                SecretKey key = getOrCreateKey();
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.ENCRYPT_MODE, key);

                BiometricPrompt prompt = new BiometricPrompt(
                        getActivity(),
                        ContextCompat.getMainExecutor(getContext()),
                        new BiometricPrompt.AuthenticationCallback() {
                            @Override
                            public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                                try {
                                    Cipher activeCipher = (result.getCryptoObject() != null && result.getCryptoObject().getCipher() != null)
                                            ? result.getCryptoObject().getCipher()
                                            : cipher;
                                    byte[] encrypted = activeCipher.doFinal(masterKeyB64.getBytes(StandardCharsets.UTF_8));
                                    byte[] iv = activeCipher.getIV();

                                    SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
                                    prefs.edit()
                                            .putString(PREF_CIPHER, Base64.encodeToString(encrypted, Base64.NO_WRAP))
                                            .putString(PREF_IV, Base64.encodeToString(iv, Base64.NO_WRAP))
                                            .apply();

                                    // Wipe any legacy password storage prefs immediately
                                    getContext().getSharedPreferences(LEGACY_PREFS_NAME, Context.MODE_PRIVATE).edit().clear().apply();
                                    call.resolve();
                                } catch (Exception e) {
                                    call.reject("Could not wrap master key in Android Keystore", e);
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
                        .setAllowedAuthenticators(getAllowedAuthenticators())
                        .build();

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    prompt.authenticate(info, new BiometricPrompt.CryptoObject(cipher));
                } else {
                    prompt.authenticate(info);
                }
            } catch (Exception e) {
                call.reject("Could not prepare Android Keystore key", e);
            }
        });
    }

    @PluginMethod
    public void unlockMasterKeyWithPrompt(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String cipherB64 = prefs.getString(PREF_CIPHER, null);
        String ivB64 = prefs.getString(PREF_IV, null);
        if (cipherB64 == null || ivB64 == null) {
            call.reject("Fingerprint unlock is not set up yet.");
            return;
        }

        String title = call.getString("title", "Unlock Subern");
        String subtitle = call.getString("subtitle", "Use your fingerprint or device PIN");

        getActivity().runOnUiThread(() -> {
            try {
                SecretKey key = getOrCreateKey();
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                byte[] iv = Base64.decode(ivB64, Base64.NO_WRAP);
                cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));

                BiometricPrompt prompt = new BiometricPrompt(
                        getActivity(),
                        ContextCompat.getMainExecutor(getContext()),
                        new BiometricPrompt.AuthenticationCallback() {
                            @Override
                            public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                                try {
                                    Cipher activeCipher = (result.getCryptoObject() != null && result.getCryptoObject().getCipher() != null)
                                            ? result.getCryptoObject().getCipher()
                                            : cipher;
                                    byte[] enc = Base64.decode(cipherB64, Base64.NO_WRAP);
                                    String masterKeyB64 = new String(activeCipher.doFinal(enc), StandardCharsets.UTF_8);
                                    JSObject ret = new JSObject();
                                    ret.put("masterKeyB64", masterKeyB64);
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
                        .setAllowedAuthenticators(getAllowedAuthenticators())
                        .build();

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    prompt.authenticate(info, new BiometricPrompt.CryptoObject(cipher));
                } else {
                    prompt.authenticate(info);
                }
            } catch (Exception e) {
                call.reject("Could not start fingerprint unlock", e);
            }
        });
    }

    @PluginMethod
    public void clearSecret(PluginCall call) {
        getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit().clear().apply();
        getContext().getSharedPreferences(LEGACY_PREFS_NAME, Context.MODE_PRIVATE).edit().clear().apply();
        try {
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            if (ks.containsAlias(KEY_ALIAS)) ks.deleteEntry(KEY_ALIAS);
            if (ks.containsAlias(LEGACY_KEY_ALIAS)) ks.deleteEntry(LEGACY_KEY_ALIAS);
        } catch (Exception ignored) {
            // ignore keystore cleanup errors
        }
        call.resolve();
    }
}
