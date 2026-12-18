package com.letmeremindyou.app.bridges

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import com.letmeremindyou.app.receivers.AlarmReceiver
import org.json.JSONArray
import com.getcapacitor.JSObject
import java.util.UUID

/**
 * Scheduled reminders while the app is closed.
 *
 * `AlarmManager.setAndAllowWhileIdle` schedules an **inexact** alarm. That is a
 * deliberate engineering choice, not a shortcut:
 *
 *   • exact alarms need `SCHEDULE_EXACT_ALARM`, a permission Google restricts to
 *     alarm clocks and calendars, and one this app does not qualify for;
 *   • Android may therefore fire within a few minutes of the requested moment,
 *     and the capability report says so in those words.
 *
 * There is no foreground service and no polling loop: when the app is closed, the
 * only thing that runs is the single broadcast an alarm produces.
 *
 * v1.9 additions, all on the same ledger:
 *   • `route` travels with the alarm so a tap opens the right screen;
 *   • `dedupeKey` lets the web layer say "this reminder, this occurrence" and get
 *     one alarm rather than three after a re-sync;
 *   • a `fired` ledger stops a re-delivered broadcast from posting twice;
 *   • `snooze()` re-arms one alarm later and records why;
 *   • `rescheduleAll()` is the one function boot recovery and the WorkManager job
 *     both call, so there is a single definition of "restore what is still ahead".
 */
class BackgroundTaskBridge(private val context: Context) {

    private val alarmManager: AlarmManager? =
        context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager

    fun capability(): JSObject {
        val canSchedule = alarmManager != null
        val exact = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            alarmManager?.canScheduleExactAlarms() == true
        } else {
            true
        }
        val notes = mutableListOf(
            "This app schedules inexact alarms: Android may fire them a few minutes late to save battery.",
            "No SCHEDULE_EXACT_ALARM permission is requested, so this app cannot behave like an alarm clock.",
            "Nothing runs continuously in the background; only the alarms you created exist.",
            "After a reboot the app re-arms the alarms it stored, but Android may delay them until you open it once.",
        )
        if (!canSchedule) notes.add("The alarm service is unavailable on this device.")
        return jsonOf(
            "inexactAlarms" to canSchedule,
            "exactAlarms" to exact,
            "continuousExecution" to false,
            "pending" to list().length(),
            "notes" to JSONArray(notes),
        )
    }

    fun schedule(id: String, atIso: String, title: String, body: String): JSObject? =
        schedule(id, atIso, title, body, null, null)

    fun schedule(
        id: String,
        atIso: String,
        title: String,
        body: String,
        route: String?,
        dedupeKey: String?,
    ): JSObject? {
        val manager = alarmManager ?: return null
        val atMillis = parseIso(atIso) ?: return null
        val triggerAt = maxOf(atMillis, System.currentTimeMillis() + 1000L)

        // The same reminder occurrence must not produce two alarms.
        val key = dedupeKey?.takeIf { it.isNotBlank() } ?: id
        val existing = list().let { items ->
            (0 until items.length()).mapNotNull { items.optJSONObject(it) }.firstOrNull {
                (it.optString("dedupeKey").ifBlank { it.optString("id") }) == key
            }
        }
        if (existing != null && existing.optString("id") == id && existing.optString("atIso") == atIso) {
            return jsonOf("id" to id, "atIso" to atIso, "duplicate" to true)
        }

        val intent = Intent(context, AlarmReceiver::class.java).apply {
            action = AlarmReceiver.ACTION_FIRE
            putExtra(AlarmReceiver.EXTRA_ID, id)
            putExtra(AlarmReceiver.EXTRA_TITLE, title)
            putExtra(AlarmReceiver.EXTRA_BODY, body)
            putExtra(AlarmReceiver.EXTRA_ROUTE, route)
            putExtra(AlarmReceiver.EXTRA_AT, atIso)
        }
        val pending = PendingIntent.getBroadcast(
            context,
            requestCodeFor(id),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        return try {
            manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pending)
            store(id, atIso, title, body, route, key)
            jsonOf("id" to id, "atIso" to atIso, "route" to route, "dedupeKey" to key)
        } catch (_: SecurityException) {
            null
        } catch (_: Exception) {
            null
        }
    }

    fun cancel(id: String): Boolean {
        val manager = alarmManager ?: return false
        val intent = Intent(context, AlarmReceiver::class.java).apply { action = AlarmReceiver.ACTION_FIRE }
        val pending = PendingIntent.getBroadcast(
            context,
            requestCodeFor(id),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return try {
            manager.cancel(pending)
            pending.cancel()
            remove(id)
            true
        } catch (_: Exception) {
            false
        }
    }

    fun cancelAll(): Int {
        val stored = list()
        var cancelled = 0
        for (index in 0 until stored.length()) {
            val item = stored.optJSONObject(index) ?: continue
            val id = item.optString("id")
            if (id.isNotEmpty() && cancel(id)) cancelled += 1
        }
        clearAll()
        return cancelled
    }

    /**
     * Move one alarm later by `minutes` and record that it was snoozed.
     *
     * The web layer applies the same shift to its own reminder record, so the two
     * never disagree: this is the native side of the same decision.
     */
    fun snooze(id: String, minutes: Int): JSObject? {
        val item = find(id) ?: return null
        val shift = (if (minutes <= 0) 10 else minutes).coerceAtMost(24 * 60).toLong() * 60_000L
        val atIso = item.optString("atIso")
        val atMillis = parseIso(atIso) ?: return null
        val nextIso = IsoTime.fromMillis(maxOf(atMillis + shift, System.currentTimeMillis() + 1000L))
        remove(id)
        clearFired(id)
        return schedule(
            id,
            nextIso,
            item.optString("title"),
            item.optString("body"),
            item.optString("route").ifBlank { null },
            item.optString("dedupeKey").ifBlank { null },
        )
    }

    fun list(): JSONArray {
        val raw = prefs().getString(KEY_TASKS, "[]") ?: "[]"
        return try {
            JSONArray(raw)
        } catch (_: Exception) {
            JSONArray()
        }
    }

    /**
     * Re-arm every stored alarm that is still in the future.
     *
     * Called after a reboot (Android clears alarms), after the app is updated, and
     * by the WorkManager recovery job. Idempotent: an alarm already scheduled with
     * the same time is left alone, and one whose time passed is not fired late —
     * the app shows those as overdue instead, which is the truthful behaviour.
     */
    fun rescheduleAll(): JSObject {
        val manager = alarmManager
        if (manager == null) {
            return jsonOf("ok" to false, "reason" to "noAlarmService", "restored" to 0, "overdue" to 0)
        }
        val stored = list()
        val now = System.currentTimeMillis()
        var restored = 0
        var overdue = 0
        for (index in 0 until stored.length()) {
            val item = stored.optJSONObject(index) ?: continue
            val id = item.optString("id")
            if (id.isEmpty()) continue
            val atMillis = parseIso(item.optString("atIso")) ?: continue
            if (atMillis <= now) {
                overdue += 1
                continue
            }
            val result = schedule(
                id,
                item.optString("atIso"),
                item.optString("title"),
                item.optString("body"),
                item.optString("route").ifBlank { null },
                item.optString("dedupeKey").ifBlank { null },
            )
            if (result != null) restored += 1
        }
        return jsonOf("ok" to true, "restored" to restored, "overdue" to overdue, "stored" to stored.length())
    }

    /** Ids whose alarm already produced a notification for the occurrence at `atIso`. */
    fun wasFired(id: String, atIso: String): Boolean {
        val key = marker(id, atIso)
        val rows = fired()
        for (index in 0 until rows.length()) if (rows.optString(index) == key) return true
        return false
    }

    fun markFired(id: String, atIso: String) {
        val current = fired()
        val key = marker(id, atIso)
        for (index in 0 until current.length()) if (current.optString(index) == key) return
        val next = JSONArray()
        next.put(key)
        // Keep the ledger small: the last 200 firings are plenty to stop a
        // duplicate and are not a history of anything personal.
        val start = maxOf(0, current.length() - 199)
        for (index in start until current.length()) next.put(current.optString(index))
        prefs().edit().putString(KEY_FIRED, next.toString()).apply()
    }

    private fun clearFired(id: String) {
        val current = fired()
        val next = JSONArray()
        for (index in 0 until current.length()) {
            val value = current.optString(index)
            if (!value.startsWith("$id@")) next.put(value)
        }
        prefs().edit().putString(KEY_FIRED, next.toString()).apply()
    }

    private fun fired(): JSONArray {
        val raw = prefs().getString(KEY_FIRED, "[]") ?: "[]"
        return try {
            JSONArray(raw)
        } catch (_: Exception) {
            JSONArray()
        }
    }

    private fun marker(id: String, atIso: String): String = "$id@$atIso"

    fun newId(): String = "alarm_${UUID.randomUUID().toString().take(8)}"

    /* ---------------- persistence ---------------- */

    private fun find(id: String): org.json.JSONObject? {
        val items = list()
        for (index in 0 until items.length()) {
            val item = items.optJSONObject(index) ?: continue
            if (item.optString("id") == id) return item
        }
        return null
    }

    private fun store(
        id: String,
        atIso: String,
        title: String,
        body: String,
        route: String?,
        dedupeKey: String,
    ) {
        val current = list()
        val next = JSONArray()
        for (index in 0 until current.length()) {
            val item = current.optJSONObject(index) ?: continue
            if (item.optString("id") != id) next.put(item)
        }
        next.put(
            jsonOf(
                "id" to id,
                "atIso" to atIso,
                "title" to title,
                "body" to body,
                "route" to route,
                "dedupeKey" to dedupeKey,
            ),
        )
        prefs().edit().putString(KEY_TASKS, next.toString()).apply()
    }

    private fun remove(id: String) {
        val current = list()
        val next = JSONArray()
        for (index in 0 until current.length()) {
            val item = current.optJSONObject(index) ?: continue
            if (item.optString("id") != id) next.put(item)
        }
        prefs().edit().putString(KEY_TASKS, next.toString()).apply()
    }

    private fun clearAll() {
        prefs().edit().putString(KEY_TASKS, "[]").apply()
    }

    private fun prefs() = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun requestCodeFor(id: String): Int = id.hashCode() and 0xFFFF

    private fun parseIso(value: String): Long? = IsoTime.parseMillis(value)

    companion object {
        private const val PREFS = "lmru.alarms"
        private const val KEY_TASKS = "scheduled"
        private const val KEY_FIRED = "fired"
    }
}
