package com.letmeremindyou.app.bridges

import android.app.KeyguardManager
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import org.json.JSONArray
import java.security.KeyStore
import java.security.UnrecoverableKeyException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec

/**
 * The vault's key material, held by the Android Keystore — v2.0.
 *
 * Two aliases, and the difference between them is the entire point:
 *
 *   `lmru.vault.kek.v1`       AES-256-GCM, no user authentication. Used so the
 *                             app can unlock at boot for reminders and workers.
 *   `lmru.vault.kek.auth.v1`  AES-256-GCM, `setUserAuthenticationRequired(true)`
 *                             with a zero-second validity window, and
 *                             `setInvalidatedByBiometricEnrollment(true)`.
 *                             Android will not run a cipher with it until a
 *                             BiometricPrompt has succeeded in front of it.
 *
 * Neither key can be exported: the app only ever gets a `SecretKey` handle, and
 * `getEncoded()` on a Keystore key returns null by design. The 32-byte data key
 * is encrypted by these keys and stored as ciphertext; it exists in plaintext
 * only inside the WebView's memory, only while the vault is unlocked.
 *
 * Honest limits, reported rather than assumed:
 *   · `isInsideSecureHardware` is read from `KeyInfo` and returned as-is. A
 *     device whose keystore is software-backed reports false, and the app says
 *     "not confirmed" instead of "hardware-backed".
 *   · An invalidated key (new fingerprint enrolled, screen lock removed) throws
 *     `KeyPermanentlyInvalidatedException`; that is surfaced as `invalidated`,
 *     never as an empty vault.
 *   · A rooted device with a compromised keystore defeats this. So does malware
 *     inside the app's own process.
 */
class VaultKeyBridge(private val context: Context) {

    private val handler = Handler(Looper.getMainLooper())

    /* ---------------- capability ---------------- */

    fun capability(): JSObject {
        val plain = aliasState(ALIAS_PLAIN)
        val auth = aliasState(ALIAS_AUTH)
        val hardware = plain.hardwareBacked || auth.hardwareBacked
        val manager = BiometricManager.from(context)

        return jsonOf(
            "available" to true,
            "keystore" to "AndroidKeyStore",
            "plain" to aliasJson(plain),
            "auth" to aliasJson(auth),
            "hardwareBacked" to hardware,
            "authSupported" to authSupported(),
            "apiLevel" to Build.VERSION.SDK_INT,
            "notes" to JSONArray(
                listOf(
                    "Keys are generated inside the Android Keystore and cannot be exported.",
                    if (hardware) {
                        "The platform reports this key as living in secure hardware."
                    } else {
                        "The platform does NOT report this key as hardware-backed, so LMRU does not claim it is."
                    },
                    "The auth-bound alias requires a successful BiometricPrompt on every unwrap.",
                    biometricNote(manager),
                ),
            ),
        )
    }

    private data class AliasState(
        val exists: Boolean,
        val invalidated: Boolean,
        val hardwareBacked: Boolean,
        val algorithm: String?,
    )

    private fun aliasState(alias: String): AliasState {
        val exists = runCatching { keyStore().containsAlias(alias) }.getOrDefault(false)
        if (!exists) return AliasState(false, false, false, null)
        return runCatching {
            val entry = keyStore().getEntry(alias, null) as? KeyStore.SecretKeyEntry
            val key = entry?.secretKey ?: return AliasState(false, false, false, null)
            val factory = SecretKeyFactory.getInstance(key.algorithm, "AndroidKeyStore")
            @Suppress("DEPRECATION")
            val info = factory.getKeySpec(key, KeyInfo::class.java) as KeyInfo
            @Suppress("DEPRECATION")
            AliasState(true, false, info.isInsideSecureHardware, "AES-256-GCM")
        }.getOrElse { error ->
            // `getKey` throws KeyPermanentlyInvalidatedException once biometrics
            // have changed; that is a real state, not a failure to report as
            // "no key".
            val invalidated = error is KeyPermanentlyInvalidatedException ||
                error.cause is KeyPermanentlyInvalidatedException ||
                error is UnrecoverableKeyException
            AliasState(invalidated || exists, invalidated, false, null)
        }
    }

    private fun aliasJson(state: AliasState): JSObject = jsonOf(
        "exists" to state.exists,
        "invalidated" to state.invalidated,
        "hardwareBacked" to state.hardwareBacked,
        "algorithm" to state.algorithm,
    )

    private fun authSupported(): Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && hasBiometricHardware()

    private fun hasBiometricHardware(): Boolean {
        val pm = context.packageManager
        return pm.hasSystemFeature(android.content.pm.PackageManager.FEATURE_FINGERPRINT) ||
            (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
                pm.hasSystemFeature(android.content.pm.PackageManager.FEATURE_FACE)) ||
            (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
                pm.hasSystemFeature(android.content.pm.PackageManager.FEATURE_IRIS))
    }

    /* ---------------- biometric capability ---------------- */

    fun biometricCapability(): JSObject {
        val manager = BiometricManager.from(context)
        val strong = canAuthenticate(manager, BiometricManager.Authenticators.BIOMETRIC_STRONG)
        val weak = canAuthenticate(manager, BiometricManager.Authenticators.BIOMETRIC_WEAK)
        val combined = canAuthenticate(
            manager,
            BiometricManager.Authenticators.BIOMETRIC_WEAK or BiometricManager.Authenticators.DEVICE_CREDENTIAL,
        )
        val status = when {
            strong == BiometricManager.BIOMETRIC_SUCCESS -> "ok"
            weak == BiometricManager.BIOMETRIC_SUCCESS -> "ok"
            weak == BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> "none-enrolled"
            weak == BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE || !hasBiometricHardware() -> "no-hardware"
            weak == BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE -> "unavailable"
            weak != BiometricManager.BIOMETRIC_SUCCESS && combined == BiometricManager.BIOMETRIC_SUCCESS -> "none-enrolled"
            else -> "unavailable"
        }
        val keyguard = context.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager

        return jsonOf(
            "available" to (status == "ok"),
            "status" to status,
            "modalities" to JSONArray(modalities()),
            "canUseDeviceCredential" to (keyguard?.isDeviceSecure == true),
            "strongBiometrics" to (strong == BiometricManager.BIOMETRIC_SUCCESS),
            "notes" to JSONArray(
                listOf(
                    biometricNote(manager),
                    "Android's own BiometricPrompt is used; the prompt is attached to the keystore cipher, so a successful prompt is what releases the key.",
                    if (keyguard?.isDeviceSecure == true) {
                        "A device PIN, pattern or password is set and can be offered as a fallback."
                    } else {
                        "No device PIN, pattern or password is set, so there is no fallback."
                    },
                ),
            ),
        )
    }

    private fun canAuthenticate(manager: BiometricManager, authenticators: Int): Int = runCatching {
        manager.canAuthenticate(authenticators)
    }.getOrDefault(BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE)

    private fun modalities(): List<String> {
        val pm = context.packageManager
        val list = mutableListOf<String>()
        if (pm.hasSystemFeature(android.content.pm.PackageManager.FEATURE_FINGERPRINT)) list.add("fingerprint")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
            pm.hasSystemFeature(android.content.pm.PackageManager.FEATURE_FACE)
        ) {
            list.add("face")
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
            pm.hasSystemFeature(android.content.pm.PackageManager.FEATURE_IRIS)
        ) {
            list.add("iris")
        }
        return list
    }

    private fun biometricNote(manager: BiometricManager): String {
        val accepted = canAuthenticate(manager, BiometricManager.Authenticators.BIOMETRIC_WEAK)
        return when (accepted) {
            BiometricManager.BIOMETRIC_SUCCESS -> "Biometric authentication is available on this device."
            BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED ->
                "This device has biometric hardware but nothing is enrolled, so no prompt can run until one is added in Settings."
            BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE -> "This device has no biometric hardware."
            BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE -> "Biometric hardware is present but currently unavailable."
            else -> "Biometric authentication is not available to this app right now."
        }
    }

    /* ---------------- wrap / unwrap ---------------- */

    fun wrap(aliasKind: String, kid: String, plaintext: ByteArray): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, secretKey(aliasKind, kid))
        val iv = cipher.iv
        val encrypted = cipher.doFinal(plaintext)
        val combined = ByteArray(1 + iv.size + encrypted.size)
        combined[0] = iv.size.toByte()
        System.arraycopy(iv, 0, combined, 1, iv.size)
        System.arraycopy(encrypted, 0, combined, 1 + iv.size, encrypted.size)
        return Base64.encodeToString(combined, Base64.NO_WRAP)
    }

    fun unwrap(aliasKind: String, kid: String, sealed: String): ByteArray {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(
            Cipher.DECRYPT_MODE,
            secretKey(aliasKind, kid),
            GCMParameterSpec(128, ivOf(sealed)),
        )
        return cipher.doFinal(payloadOf(sealed))
    }

    fun deleteAlias(aliasKind: String): Boolean = runCatching {
        val alias = aliasFor(aliasKind)
        if (keyStore().containsAlias(alias)) keyStore().deleteEntry(alias)
        true
    }.getOrDefault(false)

    /**
     * Unwrap with a real prompt in front of the cipher.
     *
     * The `Cipher` that is unlocked by the prompt is the same `Cipher` that
     * decrypts the data key. There is no code path where a resolved prompt
     * returns without key material, and none where key material appears without
     * a resolved prompt.
     */
    fun unwrapWithBiometric(
        activity: FragmentActivity,
        call: PluginCall,
        aliasKind: String,
        kid: String,
        sealed: String,
        title: String,
        subtitle: String,
        allowDeviceCredential: Boolean,
    ) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N || !authSupported()) {
            call.reject("This device cannot bind a key to biometric authentication.", "unsupported")
            return
        }

        val cipher = try {
            Cipher.getInstance(TRANSFORMATION).apply {
                init(Cipher.DECRYPT_MODE, secretKey(aliasKind, kid), GCMParameterSpec(128, ivOf(sealed)))
            }
        } catch (error: Throwable) {
            val invalidated = error is KeyPermanentlyInvalidatedException || error.cause is KeyPermanentlyInvalidatedException
            call.reject(
                if (invalidated) {
                    "The device key has been invalidated by a biometric or screen-lock change. It can no longer unwrap the vault."
                } else {
                    "The device key could not be prepared: ${error.message ?: "unknown error"}"
                },
                if (invalidated) "invalidated" else "failed",
            )
            return
        }

        handler.post {
            val executor = ContextCompat.getMainExecutor(activity)
            val prompt = BiometricPrompt(
                activity,
                executor,
                object : BiometricPrompt.AuthenticationCallback() {
                    override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                        val unlocked = result.cryptoObject?.cipher
                        if (unlocked == null) {
                            call.reject("The prompt succeeded but returned no cipher, so no key can be unwrapped.", "failed")
                            return
                        }
                        try {
                            val plain = unlocked.doFinal(payloadOf(sealed))
                            call.resolve(jsonOf("plaintextB64" to Base64.encodeToString(plain, Base64.NO_WRAP)))
                            plain.fill(0)
                        } catch (error: Throwable) {
                            call.reject("The key was released but the vault key did not decrypt: ${error.message}", "failed")
                        }
                    }

                    override fun onAuthenticationError(code: Int, message: CharSequence) {
                        val cancelled = code == BiometricPrompt.ERROR_USER_CANCELED ||
                            code == BiometricPrompt.ERROR_NEGATIVE_BUTTON ||
                            code == BiometricPrompt.ERROR_CANCELED
                        val lockout = code == BiometricPrompt.ERROR_LOCKOUT ||
                            code == BiometricPrompt.ERROR_LOCKOUT_PERMANENT
                        call.reject(
                            message.toString(),
                            when {
                                cancelled -> "cancelled"
                                lockout -> "lockout"
                                else -> "failed"
                            },
                        )
                    }

                    override fun onAuthenticationFailed() {
                        // A single non-matching finger. Android keeps the prompt up
                        // and counts the attempt itself; resolving here would turn
                        // one wrong touch into a hard failure.
                    }
                },
            )

            val infoBuilder = BiometricPrompt.PromptInfo.Builder()
                .setTitle(title)
                .setSubtitle(subtitle)
                .setConfirmationRequired(false)

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val manager = BiometricManager.from(context)
                val weakOk = canAuthenticate(
                    manager,
                    BiometricManager.Authenticators.BIOMETRIC_WEAK or BiometricManager.Authenticators.DEVICE_CREDENTIAL,
                ) == BiometricManager.BIOMETRIC_SUCCESS
                val authenticators = when {
                    allowDeviceCredential && weakOk ->
                        BiometricManager.Authenticators.BIOMETRIC_WEAK or BiometricManager.Authenticators.DEVICE_CREDENTIAL
                    else -> BiometricManager.Authenticators.BIOMETRIC_WEAK
                }
                infoBuilder.setAllowedAuthenticators(authenticators)
            } else {
                @Suppress("DEPRECATION")
                if (allowDeviceCredential) infoBuilder.setDeviceCredentialAllowed(true)
                else infoBuilder.setNegativeButtonText("Cancel")
            }

            try {
                prompt.authenticate(infoBuilder.build(), BiometricPrompt.CryptoObject(cipher))
            } catch (error: Throwable) {
                call.reject("The biometric prompt could not start: ${error.message}", "failed")
            }
        }
    }

    /* ---------------- internals ---------------- */

    private fun secretKey(aliasKind: String, kid: String): SecretKey {
        val alias = aliasFor(aliasKind)
        val store = keyStore()
        val existing = (store.getEntry(alias, null) as? KeyStore.SecretKeyEntry)?.secretKey
        if (existing != null) return existing

        val builder = KeyGenParameterSpec.Builder(
            alias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)

        if (aliasKind == ALIAS_AUTH) {
            // Zero validity window: the key is usable exactly once, per prompt.
            builder.setUserAuthenticationRequired(true)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                builder.setInvalidatedByBiometricEnrollment(true)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                builder.setUserAuthenticationParameters(
                    0,
                    KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL,
                )
            } else {
                @Suppress("DEPRECATION")
                builder.setUserAuthenticationValidityDurationSeconds(-1)
            }
        }

        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(builder.build())
        val key = generator.generateKey()
        // `kid` names the data-key generation inside the ciphertext's AAD; the
        // alias is the identity of the wrapping key itself, so it is not used
        // here — it is passed through so a future rotation can keep several
        // data keys under one alias.
        if (kid.isEmpty()) {
            // Nothing to validate: an empty kid is legal for a first write.
        }
        return key
    }

    /** `plain` / `auth` → the real Keystore alias. */
    private fun aliasFor(aliasKind: String): String = if (aliasKind == ALIAS_AUTH) KEY_AUTH else KEY_PLAIN

    private fun ivOf(sealed: String): ByteArray {
        val combined = Base64.decode(sealed, Base64.NO_WRAP)
        require(combined.isNotEmpty()) { "The wrapped key is empty." }
        val ivSize = combined[0].toInt()
        require(ivSize in 12..16 && combined.size > ivSize + 1) { "The wrapped key has a malformed nonce." }
        return combined.copyOfRange(1, 1 + ivSize)
    }

    private fun payloadOf(sealed: String): ByteArray {
        val combined = Base64.decode(sealed, Base64.NO_WRAP)
        val ivSize = combined[0].toInt()
        return combined.copyOfRange(1 + ivSize, combined.size)
    }

    private fun keyStore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    companion object {
        const val ALIAS_PLAIN = "plain"
        const val ALIAS_AUTH = "auth"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val KEY_PLAIN = "lmru.vault.kek.v1"
        private const val KEY_AUTH = "lmru.vault.kek.auth.v1"
    }
}
