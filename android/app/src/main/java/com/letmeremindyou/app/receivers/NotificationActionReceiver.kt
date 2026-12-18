package com.letmeremindyou.app.receivers

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.letmeremindyou.app.bridges.BackgroundTaskBridge
import com.letmeremindyou.app.bridges.NotificationBridge
import org.json.JSONArray

/**
 * The two buttons on a reminder notification.
 *
 * Both are handled here, with the app closed, because neither needs the database:
 *
 *   • **Snooze** re-arms the same alarm ten minutes later through the alarm bridge,
 *     which is the same call the app makes when the user snoozes in the UI.
 *   • **Done** cancels the alarm, so the reminder cannot fire again.
 *
 * Either action is also written to a small ledger the web layer reads the next
 * time it opens, so the reminder record ends up in the same state the user chose
 * even though nothing ran in JavaScript.
 */
class NotificationActionReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        val alarmId = intent.getStringExtra(EXTRA_ALARM_ID) ?: return
        val notificationId = intent.getIntExtra(EXTRA_NOTIFICATION_ID, 0)

        val appContext = context.applicationContext
        val alarms = BackgroundTaskBridge(appContext)
        val notifications = NotificationBridge(appContext)

        when (action) {
            ACTION_SNOOZE -> {
                // Ten minutes from now, and the ledger keeps one entry per alarm.
                alarms.snooze(alarmId, 10)
                notifications.cancel(notificationId)
                record(appContext, alarmId, "snooze")
            }
            ACTION_DONE -> {
                alarms.cancel(alarmId)
                notifications.cancel(notificationId)
                record(appContext, alarmId, "done")
            }
            else -> return
        }
    }

    /** Keep the last 50 actions; the app consumes them when it next opens. */
    private fun record(context: Context, alarmId: String, action: String) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val current = try {
            JSONArray(prefs.getString(KEY_ACTIONS, "[]") ?: "[]")
        } catch (_: Exception) {
            JSONArray()
        }
        val next = JSONArray()
        val start = maxOf(0, current.length() - 49)
        for (index in start until current.length()) next.put(current.opt(index))
        next.put(
            org.json.JSONObject().apply {
                put("alarmId", alarmId)
                put("action", action)
                put("atMs", System.currentTimeMillis())
            },
        )
        prefs.edit().putString(KEY_ACTIONS, next.toString()).apply()
    }

    companion object {
        const val ACTION_SNOOZE = "com.letmeremindyou.app.NOTIFICATION_SNOOZE"
        const val ACTION_DONE = "com.letmeremindyou.app.NOTIFICATION_DONE"
        const val EXTRA_ALARM_ID = "lmru.notification.alarmId"
        const val EXTRA_NOTIFICATION_ID = "lmru.notification.id"

        private const val PREFS = "lmru.notifications"
        private const val KEY_ACTIONS = "actions"
        const val KEY_ACTIONS_FOR_APP = KEY_ACTIONS

        /** Actions taken while the app was closed, oldest first. */
        fun takeActions(context: Context): JSONArray {
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val raw = prefs.getString(KEY_ACTIONS, "[]") ?: "[]"
            prefs.edit().putString(KEY_ACTIONS, "[]").apply()
            return try {
                JSONArray(raw)
            } catch (_: Exception) {
                JSONArray()
            }
        }
    }
}
