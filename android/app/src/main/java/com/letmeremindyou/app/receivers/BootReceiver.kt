package com.letmeremindyou.app.receivers

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.workDataOf
import com.letmeremindyou.app.bridges.BackgroundTaskBridge
import com.letmeremindyou.app.work.LmruWorker

/**
 * Android clears every alarm when the device restarts, and the meaning of "10:00"
 * changes when the time zone or the clock changes. Without this receiver a
 * reminder the user scheduled would silently disappear or fire at the wrong
 * moment, which is exactly the kind of quiet data loss this project refuses.
 *
 * What it does:
 *   • `BOOT_COMPLETED` / `MY_PACKAGE_REPLACED` / `TIME_SET` / `TIMEZONE_CHANGED`
 *     → re-arm only the alarms LMRU itself stored, using the same inexact API;
 *   • then hand a deferrable copy of the same work to WorkManager, so a device that
 *     was busy during boot still gets the alarms restored a minute later.
 *
 * What it deliberately does not do:
 *   • it never starts the app, opens a database or runs JavaScript;
 *   • it never schedules anything new — only what was already stored;
 *   • it never re-fires a reminder whose time passed while the device was off. The
 *     worker posts one quiet summary for those instead, and the app shows them as
 *     overdue, which is the truthful behaviour.
 *
 * Honest limitation: Android may not deliver `BOOT_COMPLETED` to an app the user
 * has force-stopped until it is launched once. The app says so on screen rather
 * than promising otherwise.
 */
class BootReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        val relevant = setOf(
            Intent.ACTION_BOOT_COMPLETED,
            Intent.ACTION_MY_PACKAGE_REPLACED,
            Intent.ACTION_TIME_CHANGED,
            Intent.ACTION_TIMEZONE_CHANGED,
        )
        if (action !in relevant) return

        val appContext = context.applicationContext

        // 1. Immediate, best-effort re-arm. Idempotent by construction.
        BackgroundTaskBridge(appContext).rescheduleAll()

        // 2. A retryable copy, in case the receiver ran while the device was busy.
        try {
            val request = OneTimeWorkRequestBuilder<LmruWorker>()
                .setInputData(workDataOf(LmruWorker.KIND to LmruWorker.KIND_REARM))
                .setConstraints(
                    Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.NOT_REQUIRED)
                        .setRequiresBatteryNotLow(true)
                        .build(),
                )
                .setInitialDelay(1, java.util.concurrent.TimeUnit.MINUTES)
                .addTag("lmru-recovery")
                .build()
            WorkManager.getInstance(appContext)
                .enqueueUniqueWork("lmru-schedule-rearm", ExistingWorkPolicy.REPLACE, request)
        } catch (_: Exception) {
            // WorkManager unavailable on this device: the immediate re-arm above
            // already ran, and the app re-arms again when it opens.
        }
    }
}
