package com.letmeremindyou.app.bridges

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.letmeremindyou.app.MainActivity
import com.letmeremindyou.app.receivers.NotificationActionReceiver
import com.getcapacitor.JSObject
import org.json.JSONArray

/**
 * Local notifications.
 *
 * One channel ("Reminders") is created on first use, because Android drops
 * notifications that have no channel on API 26+. The runtime permission
 * (POST_NOTIFICATIONS) exists only from Android 13; below that the honest state
 * is "are notifications enabled for this app at all", which is what
 * `capability()` reports.
 *
 * This class never schedules anything. Timing lives in BackgroundTaskBridge, and
 * the alarm receiver is the only thing that posts without the app in front of
 * the user.
 */
class NotificationBridge(private val context: Context) {

    /**
     * Two channels: one for the reminders the user scheduled, one for the quiet
     * results of background maintenance. Keeping them apart means a maintenance
     * note cannot make a reminder loud, or vice versa.
     */
    fun ensureChannel(): Boolean =
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val manager = context.getSystemService(NotificationManager::class.java)
                if (manager.getNotificationChannel(CHANNEL_ID) == null) {
                    val channel = NotificationChannel(
                        CHANNEL_ID,
                        "Reminders",
                        NotificationManager.IMPORTANCE_DEFAULT,
                    ).apply {
                        description = "Reminders you saved in Let Me Remind You."
                        enableVibration(true)
                    }
                    manager.createNotificationChannel(channel)
                }
                if (manager.getNotificationChannel(MAINTENANCE_CHANNEL_ID) == null) {
                    val maintenance = NotificationChannel(
                        MAINTENANCE_CHANNEL_ID,
                        "Background jobs",
                        NotificationManager.IMPORTANCE_LOW,
                    ).apply {
                        description = "Quiet notes about maintenance this app ran on your device."
                        setShowBadge(false)
                    }
                    manager.createNotificationChannel(maintenance)
                }
            }
            true
        } catch (_: Exception) {
            false
        }

    fun permissionState(): String {
        if (Build.VERSION.SDK_INT >= 33) {
            val granted = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
            return if (granted) "granted" else "prompt"
        }
        return if (NotificationManagerCompat.from(context).areNotificationsEnabled()) "granted" else "denied"
    }

    fun capability(): JSObject {
        val enabled = NotificationManagerCompat.from(context).areNotificationsEnabled()
        val state = permissionState()
        val notes = mutableListOf(
            "Notifications are posted by this app only; nothing is pushed from a server.",
            "Scheduled reminders use the alarm bridge, so they can fire while the app is closed.",
        )
        if (Build.VERSION.SDK_INT < 33) {
            notes.add("Android 12 and older grant notification permission at install time; this app still checks that notifications are enabled.")
        }
        val channels = try {
            val manager = context.getSystemService(NotificationManager::class.java)
            JSONArray(
                listOf(CHANNEL_ID, MAINTENANCE_CHANNEL_ID).filter { manager.getNotificationChannel(it) != null },
            )
        } catch (_: Exception) {
            JSONArray()
        }
        return jsonOf(
            "permission" to state,
            "channelReady" to ensureChannel(),
            "channels" to channels,
            "worksWhenClosed" to enabled,
            "minSdk" to 33,
            "notes" to JSONArray(notes),
        )
    }

    fun post(id: Int, title: String, body: String): Boolean = post(id, title, body, null, false, null)

    /**
     * Post one notification.
     *
     * `route` is the LMRU screen a tap should open ("reminders", "reminder:rem_1",
     * "calendar"); it is an opaque string here and is resolved in the web layer, so
     * the notification itself never carries personal text beyond what the caller
     * chose to show.
     *
     * `withActions` adds Snooze and Done. Both are handled natively — snoozing
     * re-arms the alarm, Done cancels it — and the web layer reconciles the result
     * the next time it opens, so an action taken while the app is closed is never
     * lost and never needs a service.
     */
    fun post(
        id: Int,
        title: String,
        body: String,
        route: String?,
        withActions: Boolean,
        alarmId: String?,
    ): Boolean {
        try {
            if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return false
            ensureChannel()

            val openApp = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra("lmru.reminder.opened", true)
                if (!route.isNullOrBlank()) putExtra("lmru.route", route)
            }
            val pending = PendingIntent.getActivity(
                context,
                id,
                openApp,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )

            val builder = NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_popup_reminder)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setAutoCancel(true)
                .setContentIntent(pending)

            if (withActions && !alarmId.isNullOrBlank()) {
                builder.addAction(0, "Snooze 10 min", actionIntent(alarmId, NotificationActionReceiver.ACTION_SNOOZE, id))
                builder.addAction(0, "Done", actionIntent(alarmId, NotificationActionReceiver.ACTION_DONE, id))
            }

            NotificationManagerCompat.from(context).notify(id, builder.build())
            return true
        } catch (_: SecurityException) {
            return false
        } catch (_: Exception) {
            return false
        }
    }

    /** A quiet maintenance note, on the low-importance channel. */
    fun postMaintenance(id: Int, title: String, body: String): Boolean {
        return try {
            if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return false
            ensureChannel()
            val notification = NotificationCompat.Builder(context, MAINTENANCE_CHANNEL_ID)
                .setSmallIcon(android.R.drawable.stat_notify_sync_noanim)
                .setContentTitle(title)
                .setContentText(body)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setAutoCancel(true)
                .build()
            NotificationManagerCompat.from(context).notify(id, notification)
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun actionIntent(alarmId: String, action: String, notificationId: Int): PendingIntent {
        val intent = Intent(context, NotificationActionReceiver::class.java).apply {
            this.action = action
            putExtra(NotificationActionReceiver.EXTRA_ALARM_ID, alarmId)
            putExtra(NotificationActionReceiver.EXTRA_NOTIFICATION_ID, notificationId)
        }
        return PendingIntent.getBroadcast(
            context,
            (alarmId.hashCode() and 0xFFFF) + action.hashCode() * 31 + 9973,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    /**
     * The route a notification tap asked for, handed to the web layer once.
     *
     * Kept in memory rather than on disk: it describes one navigation, not a state.
     */
    fun takePendingRoute(): String? {
        val value = pendingRoute
        pendingRoute = null
        return value
    }

    fun rememberRoute(route: String?) {
        if (!route.isNullOrBlank()) pendingRoute = route
    }

    fun cancel(id: Int) {
        try {
            NotificationManagerCompat.from(context).cancel(id)
        } catch (_: Exception) {
            // Nothing to cancel.
        }
    }

    fun cancelAll() {
        try {
            NotificationManagerCompat.from(context).cancelAll()
        } catch (_: Exception) {
            // Nothing to cancel.
        }
    }

    companion object {
        const val CHANNEL_ID = "lmru.reminders"
        const val MAINTENANCE_CHANNEL_ID = "lmru.maintenance"

        /** One navigation request, set by a tap and read by the app on resume. */
        private var pendingRoute: String? = null
    }
}
