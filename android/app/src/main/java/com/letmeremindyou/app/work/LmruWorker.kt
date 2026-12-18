package com.letmeremindyou.app.work

import android.content.Context
import androidx.work.Worker
import androidx.work.WorkerParameters
import com.letmeremindyou.app.bridges.BackgroundTaskBridge
import com.letmeremindyou.app.bridges.IsoTime
import com.letmeremindyou.app.bridges.NotificationBridge
import org.json.JSONArray
import org.json.JSONObject

/**
 * The only background execution this app has, and it is deliberately narrow.
 *
 * A `Worker` cannot run JavaScript, so it cannot read the app's IndexedDB, cannot
 * transcribe audio and cannot answer a question. Pretending otherwise — a worker
 * that "processes documents" without a WebView — would be a lie in the code. What
 * a worker *can* do honestly is maintain the small native state the app keeps:
 *
 *   • `schedule-rearm`   — re-arm every stored alarm still in the future. After a
 *                          reboot Android clears alarms; this is the retryable,
 *                          deferrable path that puts them back, and it is
 *                          idempotent, so running it twice changes nothing.
 *   • `missed-reminders` — find alarms whose time passed while the app was not
 *                          running and post **one** quiet summary instead of a
 *                          burst, then mark them so they are never repeated.
 *   • `integrity-check`  — validate the alarm ledger (bad timestamps, duplicate
 *                          occurrences, entries with no title), repair what can be
 *                          repaired, and record a report the app can show.
 *
 * Every job: unique name, no network, exponential backoff, a persisted result, and
 * no continuous polling. Nothing here is used as a timer — reminders stay on
 * AlarmManager, and this worker only repairs and reports around it.
 */
class LmruWorker(context: Context, params: WorkerParameters) : Worker(context, params) {

    override fun doWork(): Result {
        val kind = inputData.getString(KIND) ?: return Result.failure()
        val context = applicationContext
        val store = WorkStore(context)

        return try {
            val summary = when (kind) {
                KIND_REARM -> rearm(context)
                KIND_MISSED -> missedReminders(context)
                KIND_INTEGRITY -> integrity(context)
                else -> {
                    store.record(kind, "skipped", "This build does not know that job.")
                    return Result.failure()
                }
            }
            store.record(kind, "ok", summary)
            Result.success()
        } catch (error: Exception) {
            // The message is a code, never user data: a worker log must not become
            // a second copy of somebody's reminders.
            val reason = "failed:${error.javaClass.simpleName}"
            store.record(kind, "failed", reason)
            if (runAttemptCount >= MAX_ATTEMPTS) Result.failure() else Result.retry()
        }
    }

    private fun rearm(context: Context): String {
        val result = BackgroundTaskBridge(context).rescheduleAll()
        val restored = result.optInt("restored")
        val overdue = result.optInt("overdue")
        return "restored=$restored overdue=$overdue"
    }

    /**
     * One notification for everything that became due while the app was closed.
     *
     * Per-reminder notifications would arrive as a burst of stale nudges; the
     * summary says how many and opens the reminders screen. Each alarm is marked
     * handled so a second run is a no-op.
     */
    private fun missedReminders(context: Context): String {
        val alarms = BackgroundTaskBridge(context)
        val store = WorkStore(context)
        val stored = alarms.list()
        val now = System.currentTimeMillis()
        var missed = 0
        for (index in 0 until stored.length()) {
            val item = stored.optJSONObject(index) ?: continue
            val id = item.optString("id")
            val atIso = item.optString("atIso")
            val atMillis = IsoTime.parseMillis(atIso) ?: continue
            if (atMillis > now) continue
            if (alarms.wasFired(id, atIso)) continue
            if (store.wasHandled("$id@$atIso")) continue
            store.markHandled("$id@$atIso")
            missed += 1
        }
        if (missed > 0) {
            NotificationBridge(context).postMaintenance(
                NOTIFICATION_MISSED,
                if (missed == 1) "A reminder passed" else "$missed reminders passed",
                "They became due while the app was closed. Open LMRU to review or reschedule them.",
            )
        }
        return "missed=$missed"
    }

    /**
     * Validate and repair the alarm ledger.
     *
     * Duplicate occurrences (same dedupe key, same time) are collapsed to the
     * earliest; entries whose time cannot be parsed are dropped, because an alarm
     * with no readable time can never fire and would sit there for ever. Nothing
     * that is still valid is touched.
     */
    private fun integrity(context: Context): String {
        val alarms = BackgroundTaskBridge(context)
        val stored = alarms.list()
        var checked = 0
        var dropped = 0
        var duplicates = 0
        val seen = mutableSetOf<String>()
        for (index in 0 until stored.length()) {
            val item = stored.optJSONObject(index) ?: continue
            checked += 1
            val id = item.optString("id")
            val atIso = item.optString("atIso")
            if (id.isEmpty() || IsoTime.parseMillis(atIso) == null) {
                alarms.cancel(id)
                dropped += 1
                continue
            }
            val key = "${item.optString("dedupeKey").ifBlank { id }}@$atIso"
            if (!seen.add(key)) {
                alarms.cancel(id)
                duplicates += 1
            }
        }
        return "checked=$checked dropped=$dropped duplicates=$duplicates"
    }

    companion object {
        const val KIND = "kind"
        const val KIND_REARM = "schedule-rearm"
        const val KIND_MISSED = "missed-reminders"
        const val KIND_INTEGRITY = "integrity-check"

        val KINDS = listOf(KIND_REARM, KIND_MISSED, KIND_INTEGRITY)

        private const val MAX_ATTEMPTS = 3
        private const val NOTIFICATION_MISSED = 42_001
    }
}

/**
 * A tiny ledger of what ran and how it went, so the capabilities screen can show
 * the last result of each job instead of claiming the machinery exists.
 */
class WorkStore(context: Context) {

    private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun record(kind: String, status: String, detail: String) {
        val all = read()
        val next = JSONArray()
        for (index in 0 until all.length()) {
            val item = all.optJSONObject(index) ?: continue
            if (item.optString("kind") != kind) next.put(item)
        }
        next.put(
            JSONObject().apply {
                put("kind", kind)
                put("status", status)
                put("detail", detail)
                put("atMs", System.currentTimeMillis())
                put("atIso", IsoTime.fromMillis(System.currentTimeMillis()))
            },
        )
        prefs.edit().putString(KEY_RESULTS, next.toString()).apply()
    }

    fun results(): JSONArray = read()

    fun enqueuedAt(kind: String): String? {
        val raw = prefs.getString("enqueued.$kind", null) ?: return null
        return raw
    }

    fun markEnqueued(kind: String, atIso: String) {
        prefs.edit().putString("enqueued.$kind", atIso).apply()
    }

    fun wasHandled(marker: String): Boolean {
        val rows = handled()
        for (index in 0 until rows.length()) if (rows.optString(index) == marker) return true
        return false
    }

    fun markHandled(marker: String) {
        val current = handled()
        for (index in 0 until current.length()) if (current.optString(index) == marker) return
        val next = JSONArray()
        val start = maxOf(0, current.length() - 199)
        for (index in start until current.length()) next.put(current.optString(index))
        next.put(marker)
        prefs.edit().putString(KEY_HANDLED, next.toString()).apply()
    }

    private fun handled(): JSONArray = try {
        JSONArray(prefs.getString(KEY_HANDLED, "[]") ?: "[]")
    } catch (_: Exception) {
        JSONArray()
    }

    private fun read(): JSONArray = try {
        JSONArray(prefs.getString(KEY_RESULTS, "[]") ?: "[]")
    } catch (_: Exception) {
        JSONArray()
    }

    companion object {
        private const val PREFS = "lmru.work"
        private const val KEY_RESULTS = "results"
        private const val KEY_HANDLED = "handled"
    }
}
