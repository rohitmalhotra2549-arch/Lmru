package com.letmeremindyou.app.bridges

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import com.getcapacitor.JSObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Encrypted storage for the few secrets the app may hold — an AI provider key
 * in a later phase, never a password.
 *
 * Design:
 *   • A 256-bit AES key is generated inside the AndroidKeyStore and never
 *     leaves it; the app only ever holds a handle.
 *   • Each value is encrypted with AES/GCM/NoPadding and a fresh 12-byte IV.
 *   • Ciphertext + IV are stored Base64 in a private SharedPreferences file
 *     that is excluded from auto-backup (see `backup_rules.xml`), so a device
 *     backup cannot carry the ciphertext to another device where the key does
 *     not exist.
 *
 * Limitations are stated, not hidden: on a device without hardware-backed
 * keystore entries the key is still protected by the OS but not by a TEE, and
 * `hardwareBacked` reports which case applies.
 */
class SecureStorageBridge(private val context: Context) {

    fun capability(): JSObject {
        val keyExists = runCatching { keyStore().containsAlias(KEY_ALIAS) }.getOrDefault(false)
        val hardwareBacked = runCatching {
            if (!keyExists) false else {
                val entry = keyStore().getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry
                val key = entry?.secretKey
                val secretKeyFactory = javax.crypto.SecretKeyFactory.getInstance(key?.algorithm ?: "AES", "AndroidKeyStore")
                @Suppress("DEPRECATION")
                val info = secretKeyFactory.getKeySpec(key, android.security.keystore.KeyInfo::class.java)
                    as android.security.keystore.KeyInfo
                @Suppress("DEPRECATION")
                info.isInsideSecureHardware
            }
        }.getOrDefault(false)

        return jsonOf(
            "nativeSecureStore" to true,
            "hardwareBacked" to hardwareBacked,
            "algorithm" to "AES-256-GCM (AndroidKeyStore)",
            "notes" to JSONArray(
                listOf(
                    "Keys live in the Android Keystore; the app never holds the raw key.",
                    "Values are encrypted per write with a fresh IV and excluded from auto-backup.",
                    "Used only for secrets this app must hold; app records stay in their own local store.",
                ),
            ),
        )
    }

    fun get(key: String): String? {
        val stored = prefs().getString(key, null) ?: return null
        return decrypt(stored)
    }

    fun set(key: String, value: String): Boolean {
        val cipherText = encrypt(value) ?: return false
        return prefs().edit().putString(key, cipherText).commit()
    }

    fun remove(key: String): Boolean = prefs().edit().remove(key).commit()

    fun keys(): JSONArray {
        val array = JSONArray()
        prefs().all.keys.sorted().forEach { array.put(it) }
        return array
    }

    /* ---------------- crypto ---------------- */

    private fun encrypt(plain: String): String? = runCatching {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        val iv = cipher.iv
        val encrypted = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
        val combined = ByteArray(1 + iv.size + encrypted.size)
        combined[0] = iv.size.toByte()
        System.arraycopy(iv, 0, combined, 1, iv.size)
        System.arraycopy(encrypted, 0, combined, 1 + iv.size, encrypted.size)
        Base64.encodeToString(combined, Base64.NO_WRAP)
    }.getOrNull()

    private fun decrypt(stored: String): String? = runCatching {
        val combined = Base64.decode(stored, Base64.NO_WRAP)
        if (combined.isEmpty()) return null
        val ivSize = combined[0].toInt()
        if (ivSize <= 0 || combined.size <= ivSize + 1) return null
        val iv = combined.copyOfRange(1, 1 + ivSize)
        val payload = combined.copyOfRange(1 + ivSize, combined.size)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, iv))
        String(cipher.doFinal(payload), Charsets.UTF_8)
    }.getOrNull()

    private fun secretKey(): SecretKey {
        val store = keyStore()
        (store.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }

        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        val builder = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            // No user-authentication requirement: the reminder data this
            // protects must be readable while the app runs in the background.
            builder.setRandomizedEncryptionRequired(true)
        }
        generator.init(builder.build())
        return generator.generateKey()
    }

    private fun keyStore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun prefs() = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    companion object {
        private const val KEY_ALIAS = "lmru.secure.values"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val PREFS = "lmru.secure"
    }
}
