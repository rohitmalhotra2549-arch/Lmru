package com.letmeremindyou.app.bridges

import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

/**
 * ISO-8601 parsing without `java.time`.
 *
 * `java.time` only exists from Android 8.0 (API 26) and this app supports API
 * 23, so `Instant.parse` would compile and then crash on an older phone. Core
 * library desugaring would solve that, but it adds a build dependency this
 * offline project does not need for two call sites.
 *
 * Accepted inputs (what the web layer actually writes, plus sensible extras):
 *   2026-12-12T10:30:00.000Z
 *   2026-12-12T10:30:00Z
 *   2026-12-12T10:30:00.000+05:30
 *   2026-12-12T10:30:00+0530
 *   2026-12-12T10:30:00        (treated as UTC)
 *
 * Anything else returns `null`; callers reject the request rather than
 * scheduling a reminder at the wrong time.
 */
object IsoTime {

    private val OFFSET = Regex("([+-])(\\d{2}):?(\\d{2})$")

    fun parseMillis(value: String?): Long? {
        val raw = value?.trim().orEmpty()
        if (raw.isEmpty()) return null

        var text = raw
        var offsetMillis = 0L

        val offset = OFFSET.find(text)
        if (offset != null) {
            val sign = if (offset.groupValues[1] == "-") -1L else 1L
            val hours = offset.groupValues[2].toLongOrNull() ?: return null
            val minutes = offset.groupValues[3].toLongOrNull() ?: return null
            offsetMillis = sign * (hours * 3_600_000L + minutes * 60_000L)
            text = text.substring(0, offset.range.first)
        } else if (text.endsWith("Z")) {
            text = text.dropLast(1)
        }

        val pattern = if (text.contains('.')) "yyyy-MM-dd'T'HH:mm:ss.SSS" else "yyyy-MM-dd'T'HH:mm:ss"
        val format = SimpleDateFormat(pattern, Locale.US).apply {
            isLenient = false
            timeZone = TimeZone.getTimeZone("UTC")
        }
        val parsed = try {
            format.parse(text)
        } catch (_: Exception) {
            null
        } ?: return null

        // The text was local time; subtracting the offset yields the instant.
        return parsed.time - offsetMillis
    }

    /** ISO-8601 in UTC, the only form the web layer compares or stores. */
    fun fromMillis(millis: Long): String =
        SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
            .apply { timeZone = TimeZone.getTimeZone("UTC") }
            .format(java.util.Date(millis))
}
