package com.letmeremindyou.app.bridges

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.MediaRecorder
import android.os.Build
import androidx.core.content.ContextCompat
import org.json.JSONArray
import com.getcapacitor.JSObject
import java.io.File
import java.util.UUID

/**
 * Audio capture with the microphone, only inside an explicit start.
 *
 * `MediaRecorder` writes AAC in an MP4 container into the app's **cache**
 * directory — not shared storage, not a MediaStore entry, so nothing is
 * visible to other apps and nothing needs a storage permission. `discard()`
 * and `delete()` remove the file; the cache itself can be reclaimed by Android
 * at any time, which the app must tolerate.
 *
 * There is no upload path in this class and none in the bridges it uses.
 */
class AudioCaptureBridge(private val context: Context) {

    private data class Session(
        val recorder: MediaRecorder,
        val file: File,
        val startedAt: Long,
        /** Time spent paused, subtracted from the reported take length. */
        var pausedMs: Long = 0,
        var pausedAt: Long? = null,
        var level: Float = 0f,
    )

    private val sessions = mutableMapOf<String, Session>()

    fun hasPermission(): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED

    fun capability(): JSObject {
        val notes = mutableListOf(
            "Recording starts only when you tap record, and stops when you tap stop.",
            "Audio is written to this app's private cache directory; nothing is uploaded.",
        )
        if (Build.VERSION.SDK_INT < 26) {
            notes.add("On this Android version the recording path is unsupported by this build.")
        }
        return jsonOf(
            "canRecord" to (Build.VERSION.SDK_INT >= 26),
            "permission" to when {
                hasPermission() -> "granted"
                else -> "prompt"
            },
            "format" to "AAC (MPEG-4) via MediaRecorder",
            "maxDurationMs" to 120_000,
            "notes" to JSONArray(notes),
        )
    }

    /** Starts a recording. Returns the session id, or null with a reason code. */
    fun start(): Pair<String?, String?> {
        if (Build.VERSION.SDK_INT < 26) return null to "unsupported"
        if (!hasPermission()) return null to "permission-denied"
        if (sessions.isNotEmpty()) {
            // One session at a time: a second silent recorder would drain the
            // battery and confuse the state machine above this layer.
            sessions.keys.firstOrNull()?.let { return it to null }
        }

        return try {
            val file = File(context.cacheDir, "lmru-recording-${System.currentTimeMillis()}.m4a")
            val recorder = if (Build.VERSION.SDK_INT >= 31) {
                MediaRecorder(context)
            } else {
                @Suppress("DEPRECATION")
                MediaRecorder()
            }
            recorder.setAudioSource(MediaRecorder.AudioSource.MIC)
            recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            recorder.setAudioSamplingRate(44_100)
            recorder.setAudioEncodingBitRate(96_000)
            recorder.setOutputFile(file.absolutePath)
            recorder.prepare()
            recorder.start()

            val sessionId = "audio_${UUID.randomUUID().toString().take(8)}"
            sessions[sessionId] = Session(recorder, file, System.currentTimeMillis())
            sessionId to null
        } catch (error: Exception) {
            null to (error.message ?: "failed")
        }
    }

    /**
     * Pause without losing the take. `MediaRecorder.pause()` exists from API 24;
     * below that the caller is told it is unsupported rather than being handed a
     * recording that quietly kept running.
     */
    fun pause(sessionId: String): JSObject? {
        val session = sessions[sessionId] ?: return null
        if (Build.VERSION.SDK_INT < 24) return null
        if (session.pausedAt != null) return statusOf(sessionId)
        return try {
            session.recorder.pause()
            session.pausedAt = System.currentTimeMillis()
            statusOf(sessionId)
        } catch (_: Exception) {
            null
        }
    }

    fun resume(sessionId: String): JSObject? {
        val session = sessions[sessionId] ?: return null
        if (Build.VERSION.SDK_INT < 24) return null
        val pausedAt = session.pausedAt ?: return statusOf(sessionId)
        return try {
            session.recorder.resume()
            session.pausedMs += System.currentTimeMillis() - pausedAt
            session.pausedAt = null
            statusOf(sessionId)
        } catch (_: Exception) {
            null
        }
    }

    /**
     * A polled snapshot: elapsed time, paused state, current peak level and bytes so
     * far. It never opens the microphone — it only reads the session that a tap
     * already started.
     */
    fun statusOf(sessionId: String): JSObject? {
        val session = sessions[sessionId] ?: return null
        val now = session.pausedAt ?: System.currentTimeMillis()
        val level = if (session.pausedAt != null) {
            0f
        } else {
            try {
                // getMaxAmplitude is 0..32767 for the most recent buffer.
                val amplitude = session.recorder.maxAmplitude
                val normalised = (amplitude / 32767f).coerceIn(0f, 1f)
                session.level = session.level * 0.6f + normalised * 0.4f
                session.level
            } catch (_: Exception) {
                session.level
            }
        }
        return jsonOf(
            "sessionId" to sessionId,
            "recording" to true,
            "paused" to (session.pausedAt != null),
            "elapsedMs" to (now - session.startedAt - session.pausedMs),
            "level" to level,
            "sizeBytes" to if (session.file.exists()) session.file.length() else 0L,
        )
    }

    fun stop(sessionId: String): JSObject? {
        val session = sessions.remove(sessionId) ?: return null
        // Paused time is not part of the recording, so it is not part of its length.
        val duration = (session.pausedAt ?: System.currentTimeMillis()) - session.startedAt - session.pausedMs
        return try {
            session.recorder.stop()
            session.recorder.release()
            jsonOf(
                "filePath" to session.file.absolutePath,
                "durationMs" to duration,
                "sizeBytes" to if (session.file.exists()) session.file.length() else 0,
            )
        } catch (_: Exception) {
            // A stop that fails leaves an unusable file; delete it rather than
            // reporting a recording that cannot be played.
            session.file.delete()
            runCatching { session.recorder.release() }
            null
        }
    }

    fun discard(sessionId: String): Boolean {
        val session = sessions.remove(sessionId) ?: return false
        runCatching { session.recorder.stop() }
        runCatching { session.recorder.release() }
        session.file.delete()
        return true
    }

    fun delete(filePath: String): Boolean = try {
        val file = File(filePath)
        // Only files this bridge created inside the app cache may be deleted.
        file.canonicalPath.startsWith(context.cacheDir.canonicalPath) && file.delete()
    } catch (_: Exception) {
        false
    }
}
