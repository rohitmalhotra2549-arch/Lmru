package com.letmeremindyou.app.receivers

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.letmeremindyou.app.bridges.BackgroundTaskBridge
import com.letmeremindyou.app.bridges.NotificationBridge

/**
 * The only code in this app that runs while LMRU is closed.
 *
 * It does one thing: post the notification the user's own reminder asked for. It
 * opens no database, starts no service, performs no network call and keeps no
 * state beyond the alarm that triggered it.
 *
 * Two guards added in v1.9:
 *   • a broadcast that arrives twice (Android can re-deliver after a restart) is
 *     posted once — the ledger records that this occurrence already fired;
 *   • a route travels with the alarm, so a tap opens the reminder rather than the
 *     home screen.
 */
class AlarmReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION_FIRE) return

        val title = intent.getStringExtra(EXTRA_TITLE) ?: "Reminder"
        val body = intent.getStringExtra(EXTRA_BODY) ?: "You asked to be reminded."
        val id = intent.getStringExtra(EXTRA_ID) ?: title
        val atIso = intent.getStringExtra(EXTRA_AT).orEmpty()
        val route = intent.getStringExtra(EXTRA_ROUTE)

        val appContext = context.applicationContext
        val alarms = BackgroundTaskBridge(appContext)
        if (atIso.isNotEmpty() && alarms.wasFired(id, atIso)) return

        val notifications = NotificationBridge(appContext)
        notifications.rememberRoute(route)
        val posted = notifications.post(
            id.hashCode() and 0xFFFF,
            title,
            body,
            route,
            withActions = true,
            alarmId = id,
        )
        if (posted && atIso.isNotEmpty()) alarms.markFired(id, atIso)
    }

    companion object {
        const val ACTION_FIRE = "com.letmeremindyou.app.ALARM_FIRE"
        const val EXTRA_ID = "lmru.alarm.id"
        const val EXTRA_TITLE = "lmru.alarm.title"
        const val EXTRA_BODY = "lmru.alarm.body"
        const val EXTRA_ROUTE = "lmru.alarm.route"
        const val EXTRA_AT = "lmru.alarm.at"
    }
}
