package com.letmeremindyou.app.work

import android.content.Context
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.workDataOf
import com.getcapacitor.JSObject
import com.letmeremindyou.app.bridges.IsoTime
import com.letmeremindyou.app.bridges.jsonOf
import org.json.JSONArray
import java.util.concurrent.TimeUnit

/**
 * WorkManager, used for what it is actually good at.
 *
 * WorkManager is a **deferrable** work scheduler. Using it for reminders would be
 * a category error — it offers no timing guarantee at all — so reminders stay on
 * AlarmManager and this class only schedules the maintenance jobs in
 * `LmruWorker`.
 *
 * Rules kept here:
 *   • every job has a **unique** name (`lmru-<kind>`), so tapping "run now" twice
 *     cannot queue two copies;
 *   • constraints are declared per job (charging for the integrity check, battery
 *     not low for the re-arm), and none of them requires the network, because none
 *     of this work uses it;
 *   • backoff is exponential with a 30-second initial delay, and the worker itself
 *     stops retrying after three attempts;
 *   • status is read back from WorkManager and from the worker's own ledger, so the
 *     screen shows what happened rather than what was requested.
 */
class WorkBridge(private val context: Context) {

    private val manager: WorkManager? = try {
        WorkManager.getInstance(context)
    } catch (_: Exception) {
        null
    }

    fun capability(): JSObject {
        val available = manager != null
        val notes = mutableListOf(
            "WorkManager runs deferrable maintenance: re-arming reminders after a reboot, spotting reminders that passed while the app was closed, and checking the alarm ledger.",
            "It never runs JavaScript, so document, audio and answer work still happens while the app is open, with its progress saved.",
            "No job uses the network, and none runs continuously.",
        )
        return jsonOf(
            "available" to available,
            "uniqueWork" to true,
            "constraints" to JSONArray(listOf("charging", "batteryNotLow")),
            "retry" to true,
            "kinds" to JSONArray(LmruWorker.KINDS),
            "notes" to JSONArray(notes),
        )
    }

    fun enqueue(kind: String, requiresCharging: Boolean, requiresBatteryNotLow: Boolean, delayMinutes: Long): JSObject {
        val workManager = manager
            ?: return jsonOf("ok" to false, "reason" to "unavailable")
        if (kind !in LmruWorker.KINDS) return jsonOf("ok" to false, "reason" to "unknownKind")

        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.NOT_REQUIRED)
            .setRequiresCharging(requiresCharging)
            .setRequiresBatteryNotLow(requiresBatteryNotLow)
            .build()

        val request = OneTimeWorkRequestBuilder<LmruWorker>()
            .setInputData(workDataOf(LmruWorker.KIND to kind))
            .setConstraints(constraints)
            // 30 s, doubling: retryable without becoming a busy loop. java.time is
            // deliberately avoided here — this app supports API 23.
            .setBackoffCriteria(androidx.work.BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .setInitialDelay(delayMinutes.coerceIn(0L, 60L * 24L * 7L), TimeUnit.MINUTES)
            .addTag(TAG)
            .addTag("lmru-$kind")
            .build()

        return try {
            // KEEP: an enqueue for work that is already pending is a no-op, which is
            // what makes a double tap safe and the job idempotent from the caller's
            // point of view.
            workManager.enqueueUniqueWork("lmru-$kind", ExistingWorkPolicy.KEEP, request)
            WorkStore(context).markEnqueued(kind, IsoTime.fromMillis(System.currentTimeMillis()))
            jsonOf("ok" to true, "kind" to kind, "name" to "lmru-$kind", "id" to request.id.toString())
        } catch (_: Exception) {
            jsonOf("ok" to false, "reason" to "enqueueFailed")
        }
    }

    fun cancel(kind: String): JSObject {
        val workManager = manager ?: return jsonOf("ok" to false, "reason" to "unavailable")
        return try {
            workManager.cancelUniqueWork("lmru-$kind")
            jsonOf("ok" to true, "kind" to kind)
        } catch (_: Exception) {
            jsonOf("ok" to false, "reason" to "cancelFailed")
        }
    }

    /** What WorkManager and the worker actually report, per job. */
    fun status(): JSObject {
        val workManager = manager ?: return jsonOf("ok" to false, "reason" to "unavailable", "jobs" to JSONArray())
        val store = WorkStore(context)
        val results = store.results()
        val jobs = JSONArray()
        try {
            for (kind in LmruWorker.KINDS) {
                val infos: List<WorkInfo> = workManager.getWorkInfosForUniqueWork("lmru-$kind").get()
                val latest = infos.filter { !it.state.isFinished }.firstOrNull() ?: infos.lastOrNull()
                val lastResult = (0 until results.length())
                    .mapNotNull { results.optJSONObject(it) }
                    .firstOrNull { it.optString("kind") == kind }
                jobs.put(
                    jsonOf(
                        "kind" to kind,
                        "state" to (latest?.state?.name ?: "NOT_ENQUEUED"),
                        "attempts" to (latest?.runAttemptCount ?: 0),
                        "enqueuedAt" to store.enqueuedAt(kind),
                        "lastStatus" to lastResult?.optString("status"),
                        "lastDetail" to lastResult?.optString("detail"),
                        "lastRunIso" to lastResult?.optString("atIso"),
                    ),
                )
            }
        } catch (_: Exception) {
            return jsonOf("ok" to false, "reason" to "statusFailed", "jobs" to jobs)
        }
        return jsonOf("ok" to true, "jobs" to jobs)
    }

    companion object {
        /** One tag for everything this class schedules, so status can be filtered. */
        const val TAG = "lmru-work"
    }
}
