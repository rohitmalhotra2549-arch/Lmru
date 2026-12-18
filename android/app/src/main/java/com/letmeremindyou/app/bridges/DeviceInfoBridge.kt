package com.letmeremindyou.app.bridges

import android.content.Context
import android.os.Build
import android.os.StatFs
import android.provider.Settings
import android.util.DisplayMetrics
import com.getcapacitor.JSObject
import org.json.JSONArray
import java.util.Locale
import java.util.TimeZone

/**
 * Device information.
 *
 * What is read: model, manufacturer, OS level, app version, screen size in dp,
 * locale, timezone and free space in the app's own data directory.
 *
 * What is deliberately NOT read, and cannot be read from this class:
 * IMEI / MEID, serial number, phone number, Google account, MAC address,
 * advertising id, installed-app list, contacts, location. `Settings.Secure`
 * is never queried for a device identifier — only the emulator heuristic below
 * uses a build property that is about the ROM, not about the user.
 */
class DeviceInfoBridge(private val context: Context) {

    private val withheld = listOf(
        "device identifiers (IMEI, serial, advertising id)",
        "phone number and accounts",
        "installed apps",
        "precise location",
        "contacts and calendar (only read through their own permission)",
    )

    fun snapshot(): JSObject {
        val packageInfo = context.packageManager.getPackageInfo(context.packageName, 0)
        var widthDp: Int? = null
        var heightDp: Int? = null
        displayMetrics()?.let { metrics ->
            widthDp = (metrics.widthPixels / metrics.density).toInt()
            heightDp = (metrics.heightPixels / metrics.density).toInt()
        }

        var freeBytes: Long? = null
        try {
            val stat = StatFs(context.filesDir.absolutePath)
            freeBytes = stat.availableBytes
        } catch (_: Exception) {
            // A full or unmounted volume is a real state; report null rather than 0.
        }

        val withheldArray = JSONArray()
        withheld.forEach { withheldArray.put(it) }

        return jsonOf(
            "platform" to "android",
            "osVersion" to (Build.VERSION.RELEASE ?: "unknown"),
            "sdkInt" to Build.VERSION.SDK_INT,
            "manufacturer" to Build.MANUFACTURER.replaceFirstChar { it.uppercase() },
            "model" to Build.MODEL,
            "appVersionName" to (packageInfo.versionName ?: "unknown"),
            "appVersionCode" to androidx.core.content.pm.PackageInfoCompat.getLongVersionCode(packageInfo).toInt(),
            "deviceName" to deviceName(),
            "emulatorLikely" to isProbablyEmulator(),
            "locale" to Locale.getDefault().toLanguageTag(),
            "timezone" to TimeZone.getDefault().id,
            "screenWidthDp" to widthDp,
            "screenHeightDp" to heightDp,
            "freeStorageBytes" to freeBytes,
            "withheld" to withheldArray,
        )
    }

    private fun deviceName(): String? =
        try {
            Settings.Global.getString(context.contentResolver, Settings.Global.DEVICE_NAME)
                ?.takeIf { it.isNotBlank() }
        } catch (_: Exception) {
            null
        }

    /** A hint for the diagnostics screen, never a security decision. */
    private fun isProbablyEmulator(): Boolean {
        val fingerprint = Build.FINGERPRINT ?: ""
        return fingerprint.startsWith("generic") ||
            fingerprint.startsWith("unknown") ||
            (Build.MODEL ?: "").contains("Emulator", ignoreCase = true) ||
            (Build.HARDWARE ?: "").contains("goldfish", ignoreCase = true) ||
            (Build.HARDWARE ?: "").contains("ranchu", ignoreCase = true) ||
            (Build.PRODUCT ?: "").contains("sdk", ignoreCase = true)
    }

    private fun displayMetrics(): DisplayMetrics? =
        try {
            context.resources.displayMetrics
        } catch (_: Exception) {
            null
        }

    /** Human-readable OS label, derived from sdkInt. */
    fun osLabel(): String = describeSdk(Build.VERSION.SDK_INT)
}
