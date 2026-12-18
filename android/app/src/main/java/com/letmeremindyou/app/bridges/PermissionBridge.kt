package com.letmeremindyou.app.bridges

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import com.getcapacitor.JSObject

/**
 * Permission bookkeeping.
 *
 * Two rules, enforced here:
 *   • `state()` only reads. Nothing in this class can show a dialog.
 *   • a permission the OS does not define on this Android version is reported
 *     as `unsupported`, not as granted and not as denied.
 *
 * The mapping from the app's names to manifest permissions lives in one table,
 * so the TS side, the manifest and this file cannot drift apart unnoticed.
 */
class PermissionBridge(private val context: Context) {

    data class Spec(
        val name: String,
        val manifest: String,
        val alias: String,
        val minSdk: Int,
        val feature: String,
    )

    private val specs = listOf(
        Spec("READ_MEDIA_IMAGES", Manifest.permission.READ_MEDIA_IMAGES, "mediaImages", 33, "photos"),
        Spec("READ_MEDIA_VIDEO", Manifest.permission.READ_MEDIA_VIDEO, "mediaVideo", 33, "videos"),
        Spec("READ_MEDIA_AUDIO", Manifest.permission.READ_MEDIA_AUDIO, "mediaAudio", 33, "audio"),
        // Android 14 (API 34) added "Select photos": the user grants a subset and
        // the OS keeps it stable across restarts only if the app declares this
        // permission. Without it the grant is temporary and the app cannot tell
        // "partial" from "denied" — which is exactly the ambiguity P26 must not have.
        Spec(
            "READ_MEDIA_VISUAL_USER_SELECTED",
            Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED,
            "mediaImagesSelected",
            34,
            "photos-limited",
        ),
        Spec("READ_CONTACTS", Manifest.permission.READ_CONTACTS, "contacts", 23, "contacts"),
        Spec("READ_CALENDAR", Manifest.permission.READ_CALENDAR, "calendar", 23, "calendar"),
        Spec("RECORD_AUDIO", Manifest.permission.RECORD_AUDIO, "microphone", 23, "microphone"),
        Spec("POST_NOTIFICATIONS", Manifest.permission.POST_NOTIFICATIONS, "notifications", 33, "notifications"),
    )

    fun specFor(name: String): Spec? = specs.firstOrNull { it.name == name }

    fun aliasFor(name: String): String? = specFor(name)?.alias

    /**
     * Current state without prompting.
     *
     * Notifications are special: below Android 13 there is no runtime
     * permission, and the honest answer is whether the user has notifications
     * enabled at all.
     */
    fun stateOf(name: String): JSObject {
        val spec = specFor(name)
            ?: return report(name, "unsupported", permanentlyDenied = false, minSdk = null)

        if (Build.VERSION.SDK_INT < spec.minSdk) {
            return report(name, "unsupported", permanentlyDenied = false, minSdk = spec.minSdk)
        }

        if (name == "POST_NOTIFICATIONS") {
            val enabled = NotificationManagerCompat.from(context).areNotificationsEnabled()
            return report(name, if (enabled) "granted" else "denied", permanentlyDenied = !enabled, minSdk = spec.minSdk)
        }

        val granted = ContextCompat.checkSelfPermission(context, spec.manifest) == PackageManager.PERMISSION_GRANTED
        if (granted) return report(name, "granted", permanentlyDenied = false, minSdk = spec.minSdk)

        // Android 14+ "Select photos": READ_MEDIA_IMAGES is not granted, but the
        // user did hand over a subset. Reporting that as "denied" would make the
        // app ask again for something it already has, so it is reported as
        // `partial` and the gallery layer decides what to do with it.
        if (name == "READ_MEDIA_IMAGES" && Build.VERSION.SDK_INT >= 34) {
            val subset = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED,
            ) == PackageManager.PERMISSION_GRANTED
            if (subset) {
                return report(name, "partial", permanentlyDenied = false, minSdk = spec.minSdk)
            }
        }

        val rationale = rationaleShowing(spec)
        val asked = hasAskedBefore(name)
        val state = when {
            !asked -> "prompt"
            rationale -> "denied"
            else -> "permanently-denied"
        }
        return report(name, state, permanentlyDenied = state == "permanently-denied", minSdk = spec.minSdk)
    }

    fun stateJson(names: List<String>): JSObject {
        val array = JSONArray()
        names.map { stateOf(it) }.forEach { array.put(it) }
        return jsonOf("reports" to array)
    }

    /** Names that can actually be requested on this device right now. */
    fun requestable(names: List<String>): List<String> = names.filter { name ->
        val spec = specFor(name) ?: return@filter false
        Build.VERSION.SDK_INT >= spec.minSdk && name != "POST_NOTIFICATIONS"
    }

    fun requestableAliases(names: List<String>): Array<String> =
        names.filter { specFor(it) != null && Build.VERSION.SDK_INT >= (specFor(it)?.minSdk ?: 99) }
            .mapNotNull { aliasFor(it) }
            .toTypedArray()

    fun markAsked(names: List<String>) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val editor = prefs.edit()
        names.forEach { editor.putBoolean("asked_$it", true) }
        editor.apply()
    }

    private fun hasAskedBefore(name: String): Boolean =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean("asked_$name", false)

    private fun rationaleShowing(spec: Spec): Boolean {
        val activity = context as? android.app.Activity ?: return false
        return try {
            // Used only to ask the framework whether a rationale would be
            // shown; no permission request is made here.
            androidx.core.app.ActivityCompat.shouldShowRequestPermissionRationale(activity, spec.manifest)
        } catch (_: Exception) {
            false
        }
    }

    private fun report(
        permission: String,
        state: String,
        permanentlyDenied: Boolean,
        minSdk: Int?,
    ): JSObject = jsonOf(
        "permission" to permission,
        "state" to state,
        "permanentlyDenied" to permanentlyDenied,
        "minSdk" to minSdk,
    )

    companion object {
        private const val PREFS = "lmru.permissions"
    }
}
