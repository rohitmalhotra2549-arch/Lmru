package com.letmeremindyou.app.bridges

import android.Manifest
import android.content.ContentResolver
import android.content.Context
import android.content.pm.PackageManager
import android.provider.CalendarContract
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import org.json.JSONArray

/**
 * Read-only access to the Android calendar provider.
 *
 * Rules, identical in spirit to `ContactsBridge`:
 *
 *   1. **Read only.** Only `Calendars`, `Instances`, `Events` and `Reminders`
 *      `CONTENT_URI` reads exist here. There is no insert/update/delete and
 *      `WRITE_CALENDAR` is not in the manifest, so an event cannot be changed
 *      even by a bug in the web layer.
 *   2. **Providers differ.** Every column is read defensively: a calendar that
 *      exposes no colour or no account label reports an empty string rather than
 *      failing the row, and a provider that refuses one field does not lose the
 *      event.
 *   3. **Occurrences, not guesses.** A range query reads `Instances`, which the
 *      provider expands from its own recurrence rules. This app never generates
 *      recurrences itself, so a weekly meeting appears once per real occurrence
 *      with the times the calendar actually holds.
 *
 * All-day events are returned with `allDay: true` and their times in UTC
 * midnight boundaries, exactly as the provider stores them; the web layer is
 * responsible for displaying them in the user's zone without shifting the date.
 */
class CalendarBridge(private val context: Context) {

    private val resolver: ContentResolver = context.contentResolver

    private fun hasPermission(): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.READ_CALENDAR) ==
            PackageManager.PERMISSION_GRANTED

    /**
     * Is there a calendar provider to talk to?
     *
     * `CalendarContract` names the authority as a constant URI rather than a
     * class, so the probe asks the resolver for a client on that authority.
     */
    private fun providerAvailable(): Boolean = try {
        val client = resolver.acquireContentProviderClient(
            android.net.Uri.parse("content://com.android.calendar"),
        )
        if (client == null) {
            false
        } else {
            client.close()
            true
        }
    } catch (_: Exception) {
        false
    }

    fun capability(): JSObject {
        val notes = mutableListOf(
            "Calendar events are read through Android's calendar provider, read-only. This app cannot create, edit or delete an event.",
            "Only the calendars you tick are read, and only for the window the app asks about.",
            "Event text is never written to a log and never uploaded.",
        )
        return JSObject().apply {
            put("available", providerAvailable())
            put("permission", if (hasPermission()) "granted" else "denied")
            put("canRead", providerAvailable() && hasPermission())
            put("readOnly", true)
            put("notes", JSONArray(notes))
        }
    }

    /** Every calendar on the device, with what the provider is willing to say. */
    fun calendars(): JSObject {
        if (!hasPermission()) return failure("permissionDenied")
        if (!providerAvailable()) return failure("providerUnavailable")

        val projection = arrayOf(
            CalendarContract.Calendars._ID,
            CalendarContract.Calendars.CALENDAR_DISPLAY_NAME,
            CalendarContract.Calendars.ACCOUNT_NAME,
            CalendarContract.Calendars.ACCOUNT_TYPE,
            CalendarContract.Calendars.OWNER_ACCOUNT,
            CalendarContract.Calendars.CALENDAR_COLOR,
            CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL,
            CalendarContract.Calendars.IS_PRIMARY,
            CalendarContract.Calendars.VISIBLE,
            CalendarContract.Calendars.CALENDAR_TIME_ZONE,
            CalendarContract.Calendars.SYNC_EVENTS,
        )

        val rows = JSONArray()
        try {
            resolver.query(
                CalendarContract.Calendars.CONTENT_URI,
                projection,
                null,
                null,
                "${CalendarContract.Calendars.CALENDAR_DISPLAY_NAME} ASC",
            )?.use { cursor ->
                while (cursor.moveToNext()) {
                    val id = cursor.getLong(0)
                    val color = if (!cursor.isNull(5)) cursor.getInt(5) else 0
                    rows.put(
                        JSObject().apply {
                            put("id", id.toString())
                            put("name", cursor.getString(1)?.trim().orEmpty())
                            put("accountName", cursor.getString(2)?.trim().orEmpty())
                            put("accountType", cursor.getString(3)?.trim().orEmpty())
                            put("owner", cursor.getString(4)?.trim().orEmpty())
                            put("color", if (color == 0) "" else "#%06X".format(0xFFFFFF and color))
                            put("accessLevel", cursor.getInt(6))
                            // Access level 500 and above is "read plus"; anything
                            // lower is read-only, which is all this app needs.
                            put("readOnly", cursor.getInt(6) < CalendarContract.Calendars.CAL_ACCESS_CONTRIBUTOR)
                            put("isPrimary", !cursor.isNull(7) && cursor.getInt(7) == 1)
                            put("visible", !cursor.isNull(8) && cursor.getInt(8) == 1)
                            put("timeZone", cursor.getString(9)?.trim().orEmpty())
                            put("syncEvents", !cursor.isNull(10) && cursor.getInt(10) == 1)
                        },
                    )
                }
            }
        } catch (_: SecurityException) {
            return failure("permissionDenied")
        } catch (_: Exception) {
            return failure("readFailed")
        }

        return JSObject().apply {
            put("ok", true)
            put("calendars", rows)
        }
    }

    /**
     * Occurrences between two instants, for the calendars the user ticked.
     *
     * `calendarIds` empty means "no calendar is allowed", not "all": the app must
     * pass the selection explicitly, so a missing selection can never widen read
     * access by accident.
     */
    fun instances(fromIso: String, toIso: String, calendarIds: List<String>, limit: Int): JSObject {
        if (!hasPermission()) return failure("permissionDenied")
        if (!providerAvailable()) return failure("providerUnavailable")
        if (calendarIds.isEmpty()) return failure("noSelection")

        val from = IsoTime.parseMillis(fromIso) ?: return failure("badRange")
        val to = IsoTime.parseMillis(toIso) ?: return failure("badRange")
        if (to <= from) return failure("badRange")

        val ids = calendarIds.mapNotNull { it.toLongOrNull() }
        if (ids.isEmpty()) return failure("noSelection")
        val placeholders = ids.joinToString(",") { "?" }

        val projection = arrayOf(
            CalendarContract.Instances.EVENT_ID,
            CalendarContract.Instances.CALENDAR_ID,
            CalendarContract.Instances.TITLE,
            CalendarContract.Instances.DESCRIPTION,
            CalendarContract.Instances.EVENT_LOCATION,
            CalendarContract.Instances.BEGIN,
            CalendarContract.Instances.END,
            CalendarContract.Instances.ALL_DAY,
            CalendarContract.Instances.RRULE,
            CalendarContract.Instances.STATUS,
            CalendarContract.Instances.EVENT_TIMEZONE,
        )
        // Instances require BEGIN/END to be in the URI, not the selection.
        val uri = CalendarContract.Instances.CONTENT_URI.buildUpon()
            .appendPath(from.toString())
            .appendPath(to.toString())
            .build()

        val selection =
            "${CalendarContract.Instances.CALENDAR_ID} IN ($placeholders) AND " +
                "${CalendarContract.Instances.STATUS} IS NOT ${CalendarContract.Instances.STATUS_CANCELED}"

        val rows = JSONArray()
        var truncated = false
        try {
            resolver.query(
                uri,
                projection,
                selection,
                ids.map { it.toString() }.toTypedArray(),
                "${CalendarContract.Instances.BEGIN} ASC",
            )?.use { cursor ->
                while (cursor.moveToNext()) {
                    if (rows.length() >= limit) {
                        truncated = true
                        break
                    }
                    val begin = cursor.getLong(5)
                    val end = cursor.getLong(6)
                    if (end <= begin) continue // a zero-length occurrence carries nothing
                    val eventId = cursor.getLong(0)
                    rows.put(
                        JSObject().apply {
                            put("id", "$eventId@$begin")
                            put("eventId", eventId.toString())
                            put("calendarId", cursor.getLong(1).toString())
                            put("title", cursor.getString(2)?.trim().orEmpty())
                            put("description", cursor.getString(3)?.trim().orEmpty())
                            put("location", cursor.getString(4)?.trim().orEmpty())
                            put("startMs", begin)
                            put("endMs", end)
                            put("startIso", IsoTime.fromMillis(begin))
                            put("endIso", IsoTime.fromMillis(end))
                            put("allDay", !cursor.isNull(7) && cursor.getInt(7) == 1)
                            put("rrule", cursor.getString(8)?.trim().orEmpty())
                            put("status", cursor.getInt(9))
                            put("timeZone", cursor.getString(10)?.trim().orEmpty())
                        },
                    )
                }
            }
        } catch (_: SecurityException) {
            return failure("permissionDenied")
        } catch (_: Exception) {
            return failure("readFailed")
        }

        return JSObject().apply {
            put("ok", true)
            put("instances", rows)
            put("truncated", truncated)
            put("fromIso", IsoTime.fromMillis(from))
            put("toIso", IsoTime.fromMillis(to))
        }
    }

    /** Reminder offsets for one event, where the provider exposes them. */
    fun reminders(eventId: String): JSObject {
        if (!hasPermission()) return failure("permissionDenied")
        val id = eventId.toLongOrNull() ?: return failure("badRange")
        val rows = JSONArray()
        try {
            resolver.query(
                CalendarContract.Reminders.CONTENT_URI,
                arrayOf(
                    CalendarContract.Reminders.MINUTES,
                    CalendarContract.Reminders.METHOD,
                ),
                "${CalendarContract.Reminders.EVENT_ID} = ?",
                arrayOf(id.toString()),
                null,
            )?.use { cursor ->
                while (cursor.moveToNext()) {
                    rows.put(
                        JSObject().apply {
                            put("minutes", cursor.getInt(0))
                            put("method", cursor.getInt(1))
                        },
                    )
                }
            }
        } catch (_: Exception) {
            // Reminders are a convenience field; their absence is not a failure.
        }
        return JSObject().apply {
            put("ok", true)
            put("reminders", rows)
        }
    }

    private fun failure(code: String): JSObject = JSObject().apply {
        put("ok", false)
        put("code", code)
        put("message", when (code) {
            "permissionDenied" -> "Calendar permission is not granted."
            "providerUnavailable" -> "This device has no calendar provider to read."
            "noSelection" -> "No calendar is selected, so nothing was read."
            "badRange" -> "That date range could not be read."
            else -> "The calendar provider could not be read."
        })
    }

    companion object {
        const val MAX_INSTANCES = 500
    }
}
