package fr.gouv.anct.suite.totp;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.hardware.biometrics.BiometricManager.Authenticators;
import android.hardware.biometrics.BiometricPrompt;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import android.os.PersistableBundle;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Native side of the vault, see src/platform/native.ts.
 *
 * The key wrapping key is an AES-256-GCM key in the Android Keystore that
 * requires user authentication (strong biometrics or device credential) for
 * every use. It is bound to each operation through BiometricPrompt.CryptoObject,
 * so the content key can only be wrapped or unwrapped after the user
 * authenticated: a hooked "authentication succeeded" callback is not enough.
 */
@CapacitorPlugin(name = "NativeVault")
public class NativeVaultPlugin extends Plugin {

    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "vault-kek-v1";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int GCM_TAG_BITS = 128;
    private static final int GCM_TAG_BYTES = GCM_TAG_BITS / 8;
    private static final int CEK_BYTES = 32;
    private static final String VAULT_FILE = "vault.json";
    private static final int AUTHENTICATORS = Authenticators.BIOMETRIC_STRONG | Authenticators.DEVICE_CREDENTIAL;

    private interface CipherAction {
        void run(Cipher cipher) throws Exception;
    }

    // ---- Key store ----------------------------------------------------------

    @PluginMethod
    public void getStatus(PluginCall call) {
        KeyguardManager keyguard = (KeyguardManager) getContext().getSystemService(Context.KEYGUARD_SERVICE);
        JSObject result = new JSObject();
        result.put("deviceSecure", keyguard != null && keyguard.isDeviceSecure());
        call.resolve(result);
    }

    @PluginMethod
    public void createKey(PluginCall call) {
        try {
            deleteKeyEntry();
            try {
                generateKey(true);
            } catch (Exception e) {
                // No StrongBox, or one that refuses these parameters (reported
                // as a ProviderException): use the TEE.
                deleteKeyEntry();
                generateKey(false);
            }
            call.resolve();
        } catch (Exception e) {
            // Without a secure lock screen, key generation fails with an
            // InvalidAlgorithmParameterException: check the cause directly.
            KeyguardManager keyguard = (KeyguardManager) getContext().getSystemService(Context.KEYGUARD_SERVICE);
            if (keyguard != null && !keyguard.isDeviceSecure()) {
                call.reject("A device lock is required", "NOT_SECURE");
            } else {
                call.reject("Key generation failed", "FAILED");
            }
        }
    }

    private void generateKey(boolean strongBox) throws Exception {
        KeyGenParameterSpec.Builder spec = new KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setKeySize(256)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true)
            .setUserAuthenticationRequired(true)
            // 0: authentication is required for every single operation.
            .setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG | KeyProperties.AUTH_DEVICE_CREDENTIAL)
            // The device credential stays a valid way in, so enrolling a new
            // fingerprint must not destroy the key.
            .setInvalidatedByBiometricEnrollment(false);
        if (strongBox) {
            spec.setIsStrongBoxBacked(true);
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        generator.init(spec.build());
        generator.generateKey();
    }

    @PluginMethod
    public void deleteKey(PluginCall call) {
        try {
            deleteKeyEntry();
            call.resolve();
        } catch (Exception e) {
            call.reject("Key deletion failed", "FAILED");
        }
    }

    private void deleteKeyEntry() throws Exception {
        KeyStore keyStore = KeyStore.getInstance(KEYSTORE);
        keyStore.load(null);
        if (keyStore.containsAlias(KEY_ALIAS)) {
            keyStore.deleteEntry(KEY_ALIAS);
        }
    }

    private SecretKey loadKey() throws Exception {
        KeyStore keyStore = KeyStore.getInstance(KEYSTORE);
        keyStore.load(null);
        return (SecretKey) keyStore.getKey(KEY_ALIAS, null);
    }

    @PluginMethod
    public void wrapKey(PluginCall call) {
        byte[] cek = decodeBase64(call.getString("key"));
        if (cek == null || cek.length != CEK_BYTES) {
            call.reject("Invalid key", "FAILED");
            return;
        }
        withCipher(call, Cipher.ENCRYPT_MODE, null, (cipher) -> {
            byte[] sealed = cipher.doFinal(cek);
            Arrays.fill(cek, (byte) 0);
            JSObject result = new JSObject();
            result.put("iv", encodeBase64(cipher.getIV()));
            result.put("encryptedKey", encodeBase64(Arrays.copyOfRange(sealed, 0, sealed.length - GCM_TAG_BYTES)));
            result.put("tag", encodeBase64(Arrays.copyOfRange(sealed, sealed.length - GCM_TAG_BYTES, sealed.length)));
            call.resolve(result);
        });
    }

    @PluginMethod
    public void unwrapKey(PluginCall call) {
        byte[] iv = decodeBase64(call.getString("iv"));
        byte[] tag = decodeBase64(call.getString("tag"));
        byte[] encryptedKey = decodeBase64(call.getString("encryptedKey"));
        if (iv == null || iv.length != 12 || tag == null || tag.length != GCM_TAG_BYTES ||
            encryptedKey == null || encryptedKey.length != CEK_BYTES) {
            call.reject("Invalid wrapped key", "FAILED");
            return;
        }
        byte[] sealed = new byte[CEK_BYTES + GCM_TAG_BYTES];
        System.arraycopy(encryptedKey, 0, sealed, 0, CEK_BYTES);
        System.arraycopy(tag, 0, sealed, CEK_BYTES, GCM_TAG_BYTES);
        withCipher(call, Cipher.DECRYPT_MODE, iv, (cipher) -> {
            byte[] cek = cipher.doFinal(sealed);
            JSObject result = new JSObject();
            result.put("key", encodeBase64(cek));
            Arrays.fill(cek, (byte) 0);
            call.resolve(result);
        });
    }

    /** Initializes the cipher, asks the user to authenticate, then runs `action`. */
    private void withCipher(PluginCall call, int mode, byte[] iv, CipherAction action) {
        Cipher cipher;
        try {
            SecretKey key = loadKey();
            if (key == null) {
                call.reject("No key", "KEY_INVALIDATED");
                return;
            }
            cipher = Cipher.getInstance(TRANSFORMATION);
            if (iv == null) {
                cipher.init(mode, key);
            } else {
                cipher.init(mode, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
            }
        } catch (KeyPermanentlyInvalidatedException e) {
            call.reject("Key invalidated", "KEY_INVALIDATED");
            return;
        } catch (Exception e) {
            call.reject("Key store error", "FAILED");
            return;
        }

        Activity activity = getActivity();
        BiometricPrompt prompt = new BiometricPrompt.Builder(activity)
            .setTitle(call.getString("reason", "Unlock"))
            .setAllowedAuthenticators(AUTHENTICATORS)
            .build();
        try {
            authenticate(prompt, activity, cipher, call, action);
        } catch (RuntimeException e) {
            // E.g. SecurityException: an exception escaping a plugin method is
            // only logged by Capacitor, the call would never settle.
            call.reject("Authentication prompt failed", "FAILED");
        }
    }

    private void authenticate(BiometricPrompt prompt, Activity activity, Cipher cipher, PluginCall call, CipherAction action) {
        prompt.authenticate(
            new BiometricPrompt.CryptoObject(cipher),
            new CancellationSignal(),
            activity.getMainExecutor(),
            new BiometricPrompt.AuthenticationCallback() {
                @Override
                public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                    BiometricPrompt.CryptoObject crypto = result.getCryptoObject();
                    if (crypto == null || crypto.getCipher() == null) {
                        call.reject("Authentication did not unlock the key", "FAILED");
                        return;
                    }
                    try {
                        action.run(crypto.getCipher());
                    } catch (Exception e) {
                        call.reject("Cryptographic operation failed", "FAILED");
                    }
                }

                @Override
                public void onAuthenticationError(int errorCode, CharSequence message) {
                    boolean cancelled = errorCode == BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED ||
                        errorCode == BiometricPrompt.BIOMETRIC_ERROR_CANCELED;
                    call.reject(String.valueOf(message), cancelled ? "CANCELLED" : "FAILED");
                }
            }
        );
    }

    // ---- Vault file -----------------------------------------------------------

    /** noBackupFilesDir is excluded from cloud backups and device transfers. */
    private AtomicFile vaultFile() {
        return new AtomicFile(new File(getContext().getNoBackupFilesDir(), VAULT_FILE));
    }

    @PluginMethod
    public void readVault(PluginCall call) {
        JSObject result = new JSObject();
        AtomicFile file = vaultFile();
        if (!file.getBaseFile().exists()) {
            result.put("data", JSObject.NULL);
            call.resolve(result);
            return;
        }
        try {
            result.put("data", new String(file.readFully(), StandardCharsets.UTF_8));
            call.resolve(result);
        } catch (IOException e) {
            call.reject("Vault read failed", "FAILED");
        }
    }

    @PluginMethod
    public void writeVault(PluginCall call) {
        String data = call.getString("data");
        if (data == null) {
            call.reject("Missing data", "FAILED");
            return;
        }
        AtomicFile file = vaultFile();
        FileOutputStream output = null;
        try {
            output = file.startWrite();
            output.write(data.getBytes(StandardCharsets.UTF_8));
            file.finishWrite(output);
            call.resolve();
        } catch (IOException e) {
            if (output != null) {
                file.failWrite(output);
            }
            call.reject("Vault write failed", "FAILED");
        }
    }

    @PluginMethod
    public void deleteVault(PluginCall call) {
        vaultFile().delete();
        call.resolve();
    }

    // ---- Clipboard --------------------------------------------------------------

    @PluginMethod
    public void copySensitive(PluginCall call) {
        String text = call.getString("text", "");
        int clearAfter = call.getInt("clearAfterSeconds", 30);
        ClipboardManager clipboard = (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
        ClipData clip = ClipData.newPlainText("", text);
        PersistableBundle extras = new PersistableBundle();
        // Hides the content from the clipboard preview and keyboard suggestions.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            extras.putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true);
        } else {
            extras.putBoolean("android.content.extra.IS_SENSITIVE", true);
        }
        clip.getDescription().setExtras(extras);
        clipboard.setPrimaryClip(clip);

        new Handler(Looper.getMainLooper()).postDelayed(() -> {
            ClipData current = clipboard.getPrimaryClip();
            // Without focus the clip may not be readable: clear it anyway.
            boolean ours = current == null || (current.getItemCount() > 0 &&
                text.contentEquals(String.valueOf(current.getItemAt(0).getText())));
            if (ours) {
                clipboard.clearPrimaryClip();
            }
        }, clearAfter * 1000L);
        call.resolve();
    }

    // ---- Files -------------------------------------------------------------------

    /**
     * The file being saved. Kept out of the PluginCall: Capacitor would copy the
     * call's options (every secret, for a plain export) into the activity's
     * saved state, sent to the system each time the app goes to the background.
     */
    private byte[] pendingSave;

    /** Nothing of a pending call goes into the activity's saved state. */
    @Override
    protected Bundle saveInstanceState() {
        return null;
    }

    /** Lets the user pick where to save the file (Storage Access Framework). */
    @PluginMethod
    public void saveFile(PluginCall call) {
        String data = call.getString("data");
        if (data == null) {
            call.reject("Missing data", "FAILED");
            return;
        }
        clearPendingSave();
        pendingSave = data.getBytes(StandardCharsets.UTF_8);
        call.getData().remove("data");
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(call.getString("mimeType", "application/octet-stream"))
            .putExtra(Intent.EXTRA_TITLE, call.getString("filename", "export"));
        startActivityForResult(call, intent, "saveFileResult");
    }

    @ActivityCallback
    private void saveFileResult(PluginCall call, ActivityResult result) {
        byte[] content = pendingSave;
        pendingSave = null;
        if (call == null) {
            if (content != null) {
                Arrays.fill(content, (byte) 0);
            }
            return;
        }
        try {
            Intent data = result.getData();
            Uri uri = data == null ? null : data.getData();
            if (result.getResultCode() != Activity.RESULT_OK || uri == null) {
                call.reject("Cancelled", "CANCELLED");
            } else if (content == null) {
                call.reject("Nothing to save", "FAILED");
            } else {
                writeDocument(uri, content);
                call.resolve();
            }
        } catch (Exception e) {
            // Any exception must settle the call: Capacitor only logs it.
            call.reject("Write failed", "FAILED");
        } finally {
            if (content != null) {
                Arrays.fill(content, (byte) 0);
            }
            getBridge().releaseCall(call);
        }
    }

    private void writeDocument(Uri uri, byte[] content) throws IOException {
        OutputStream output;
        try {
            output = getContext().getContentResolver().openOutputStream(uri, "wt");
        } catch (IllegalArgumentException e) {
            // Some document providers do not support "wt"; the document was
            // just created, so it is empty anyway.
            output = getContext().getContentResolver().openOutputStream(uri, "w");
        }
        if (output == null) {
            throw new IOException("No output stream");
        }
        try (OutputStream stream = output) {
            stream.write(content);
        }
    }

    private void clearPendingSave() {
        if (pendingSave != null) {
            Arrays.fill(pendingSave, (byte) 0);
            pendingSave = null;
        }
    }

    // ---- Helpers -------------------------------------------------------------------

    private static byte[] decodeBase64(String value) {
        if (value == null) {
            return null;
        }
        try {
            return Base64.decode(value, Base64.NO_WRAP);
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private static String encodeBase64(byte[] bytes) {
        return Base64.encodeToString(bytes, Base64.NO_WRAP);
    }
}
