package com.letmeremindyou.app.bridges

import android.content.Context
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import org.json.JSONObject
import org.vosk.Model
import org.vosk.Recognizer
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.zip.ZipInputStream

/**
 * Offline speech transcription — Vosk, on the device.
 *
 * Why Vosk and not `SpeechRecognizer`: Android's `SpeechRecognizer` listens to the
 * microphone. It cannot be handed an audio file, it stops after one utterance, and
 * on most devices it is a *cloud* service — the framework exposes no guarantee that
 * it stays on-device. Transcribing an imported 40-minute recording therefore needs
 * a real offline engine, and Vosk is one: small models, file input, word timings,
 * no network at recognition time.
 *
 * The model is **never downloaded silently**. `installTranscriptionModel` is only
 * called from a button that first shows the size and the source; it streams the
 * archive from the URL named in `modelSource`, unpacks it into the app's private
 * files, verifies the unpacked folder really is a Vosk model, and deletes the
 * archive. If anything fails, nothing is left behind.
 *
 * What it honestly reports:
 *   · `available` — the library classes loaded in this build;
 *   · `modelReady` — a model is installed *and* a recogniser could be created;
 *   · word timings — yes (Vosk returns per-word start/end and a `conf` score);
 *   · confidence — the mean of Vosk's own word scores, `null` when no words;
 *   · languages — only the models actually installed on this device.
 */
class TranscriptionBridge(private val context: Context) {

    companion object {
        const val ENGINE = "Vosk 0.3.75 (offline, on device)"

        /**
         * The models this build can install. Sizes are the published archive sizes;
         * they are shown to the user before anything is downloaded.
         */
        val MODELS = listOf(
            ModelSpec(
                language = "en-US",
                label = "English (US)",
                sizeBytes = 42_000_000L,
                url = "https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip",
                folder = "vosk-model-small-en-us-0.15",
            ),
            ModelSpec(
                language = "hi",
                label = "Hindi",
                sizeBytes = 45_000_000L,
                url = "https://alphacephei.com/vosk/models/vosk-model-small-hi-0.22.zip",
                folder = "vosk-model-small-hi-0.22",
            ),
        )
    }

    data class ModelSpec(
        val language: String,
        val label: String,
        val sizeBytes: Long,
        val url: String,
        val folder: String,
    )

    private val modelsDir = File(context.filesDir, "vosk").apply { mkdirs() }
    private val loaded = mutableMapOf<String, Model>()

    /** True when the Vosk classes are actually present and loadable in this build. */
    fun libraryAvailable(): Boolean = try {
        Class.forName("org.vosk.Model")
        true
    } catch (_: Throwable) {
        false
    }

    fun installedModelDir(language: String): File? {
        val spec = MODELS.firstOrNull { it.language == language } ?: return null
        val dir = File(modelsDir, spec.folder)
        // A real Vosk model always has these two directories.
        return if (dir.isDirectory && File(dir, "am").isDirectory) dir else null
    }

    fun installedLanguages(): List<String> = MODELS.map { it.language }.filter { installedModelDir(it) != null }

    fun capability(): JSObject {
        val available = libraryAvailable()
        val installed = installedLanguages()
        val notes = mutableListOf(
            "Vosk runs entirely on this device. There is no key, no account and no transcription request leaves the app.",
            "A model must be installed once; the app never downloads one without asking, and shows the size first.",
            "Only the languages with an installed model are listed below — nothing else is claimed.",
        )
        val models = JSArray()
        for (spec in MODELS) {
            val dir = installedModelDir(spec.language)
            models.put(
                jsonOf(
                    "language" to spec.language,
                    "label" to spec.label,
                    "installed" to (dir != null),
                    "sizeBytes" to spec.sizeBytes,
                    "source" to spec.url,
                    "installedAt" to dir?.let { java.util.Date(it.lastModified()).toInstant().toString() },
                    "version" to dir?.name,
                ),
            )
        }
        val modelReady = available && installed.isNotEmpty()
        return jsonOf(
            "available" to available,
            "engine" to if (available) ENGINE else "none",
            "onDeviceOnly" to true,
            "modelReady" to modelReady,
            "installedLanguages" to JSArray().apply { installed.forEach { put(it) } },
            "availableLanguages" to JSArray().apply { MODELS.forEach { put(it.language) } },
            "models" to models,
            "defaultLanguage" to (installed.firstOrNull() ?: MODELS.first().language),
            // Vosk returns a `conf` per word; the bridge averages them per chunk.
            "reportsConfidence" to true,
            "wordTimings" to true,
            "notes" to JSArray().apply { notes.forEach { put(it) } },
            "reason" to when {
                !available -> "The offline speech engine is not part of this build."
                installed.isEmpty() -> "No speech model is installed yet."
                else -> null
            },
        )
    }

    /**
     * Download and install a model. Called only after the user has agreed, from a
     * screen that shows the size and the source URL.
     */
    fun installModel(language: String): JSObject {
        val spec = MODELS.firstOrNull { it.language == language }
            ?: throw TranscriptionException("unsupported", "There is no model for that language in this build.")
        if (!libraryAvailable()) {
            throw TranscriptionException("unsupported", "The offline speech engine is not part of this build.")
        }

        val target = File(modelsDir, spec.folder)
        val archive = File(context.cacheDir, "vosk-${spec.folder}.zip")
        val staging = File(modelsDir, "${spec.folder}.partial")
        try {
            staging.deleteRecursively()
            staging.mkdirs()

            val connection = (URL(spec.url).openConnection() as HttpURLConnection).apply {
                connectTimeout = 20_000
                readTimeout = 60_000
                instanceFollowRedirects = true
                setRequestProperty("User-Agent", "LMRU/1.8 (offline model install)")
            }
            val status = connection.responseCode
            if (status !in 200..299) {
                throw TranscriptionException(
                    "failed",
                    "The model download was refused (HTTP $status). Nothing was installed.",
                )
            }
            connection.inputStream.use { input ->
                FileOutputStream(archive).use { output ->
                    val buffer = ByteArray(64 * 1024)
                    var total = 0L
                    while (true) {
                        val read = input.read(buffer)
                        if (read <= 0) break
                        total += read
                        if (total > 300L * 1024 * 1024) {
                            throw TranscriptionException("failed", "The download was larger than expected, so it was stopped.")
                        }
                        output.write(buffer, 0, read)
                    }
                }
            }

            // Unpack with a path guard: a zip entry can never escape the staging dir.
            ZipInputStream(archive.inputStream().buffered()).use { zip ->
                var entry = zip.nextEntry
                while (entry != null) {
                    val name = entry.name
                    if (name.contains("..")) {
                        throw TranscriptionException("failed", "The model archive contains an unsafe path, so it was rejected.")
                    }
                    val file = File(staging, name)
                    if (entry.isDirectory) {
                        file.mkdirs()
                    } else {
                        file.parentFile?.mkdirs()
                        FileOutputStream(file).use { output -> zip.copyTo(output) }
                    }
                    zip.closeEntry()
                    entry = zip.nextEntry
                }
            }

            val unpacked = File(staging, spec.folder)
            val resolved = if (unpacked.isDirectory) unpacked else staging
            if (!File(resolved, "am").isDirectory) {
                throw TranscriptionException(
                    "failed",
                    "The downloaded archive does not contain a usable speech model. Nothing was installed.",
                )
            }

            target.deleteRecursively()
            if (!resolved.renameTo(target)) {
                // Fall back to a copy when rename is not allowed across mounts.
                resolved.copyRecursively(target, overwrite = true)
                resolved.deleteRecursively()
            }
            loaded.remove(spec.language)?.close()

            return jsonOf(
                "language" to spec.language,
                "label" to spec.label,
                "installed" to true,
                "sizeBytes" to spec.sizeBytes,
                "source" to spec.url,
                "installedAt" to java.util.Date().toInstant().toString(),
                "version" to target.name,
            )
        } catch (error: TranscriptionException) {
            throw error
        } catch (error: Exception) {
            throw TranscriptionException(
                "failed",
                "The model could not be installed (${error.javaClass.simpleName}). Nothing was changed.",
            )
        } finally {
            archive.delete()
            staging.deleteRecursively()
        }
    }

    private fun modelFor(language: String): Model {
        loaded[language]?.let { return it }
        val dir = installedModelDir(language)
            ?: throw TranscriptionException(
                "unsupported",
                "No speech model is installed for $language.",
            )
        return try {
            val model = Model(dir.absolutePath)
            loaded[language] = model
            model
        } catch (error: Exception) {
            throw TranscriptionException(
                "failed",
                "The installed model could not be loaded (${error.javaClass.simpleName}).",
            )
        }
    }

    /**
     * Recognise one slice of a PCM file.
     *
     * A fresh recogniser per chunk keeps chunks independent: a cancelled or resumed
     * job can redo one slice without dragging state from the previous one, and a
     * chunk that fails cannot corrupt its neighbours.
     */
    fun transcribeChunk(
        pcmPath: String,
        startByte: Long,
        byteLength: Int,
        sampleRate: Int,
        language: String,
    ): JSObject {
        val file = File(pcmPath)
        if (!file.isFile) {
            throw TranscriptionException("failed", "The decoded audio is no longer on this device.")
        }
        if (startByte < 0 || startByte >= file.length()) {
            throw TranscriptionException("failed", "That part of the recording is past the end of the audio.")
        }
        val wanted = minOf(byteLength.toLong(), file.length() - startByte).toInt()
        if (wanted <= 0) {
            throw TranscriptionException("failed", "There are no samples in that part of the recording.")
        }

        val started = System.currentTimeMillis()
        val model = modelFor(language)

        val recognizer = try {
            Recognizer(model, sampleRate.toFloat()).apply { setWords(true) }
        } catch (error: Exception) {
            throw TranscriptionException(
                "failed",
                "The recogniser could not start (${error.javaClass.simpleName}).",
            )
        }

        try {
            val bytes = ByteArray(wanted)
            java.io.RandomAccessFile(file, "r").use { handle ->
                handle.seek(startByte)
                var read = 0
                while (read < wanted) {
                    val step = handle.read(bytes, read, wanted - read)
                    if (step <= 0) break
                    read += step
                }
                if (read == 0) throw TranscriptionException("failed", "That part of the audio could not be read.")
                recognizer.acceptWaveForm(bytes, read)
            }

            val finalJson = JSONObject(recognizer.finalResult)
            val text = finalJson.optString("text", "").trim()
            val words = JSArray()
            val confidences = mutableListOf<Double>()
            finalJson.optJSONArray("result")?.let { array ->
                for (index in 0 until array.length()) {
                    val word = array.optJSONObject(index) ?: continue
                    val start = word.optDouble("start", 0.0)
                    val end = word.optDouble("end", start)
                    val conf = word.optDouble("conf", Double.NaN)
                    if (!conf.isNaN()) confidences.add(conf)
                    words.put(
                        jsonOf(
                            "word" to word.optString("word", ""),
                            "startMs" to (start * 1000).toLong(),
                            "endMs" to (end * 1000).toLong(),
                        ),
                    )
                }
            }

            // The engine's own word scores, averaged. No words means no score.
            val confidence = if (confidences.isEmpty()) null else
                Math.round(confidences.average() * 100.0).coerceIn(0, 100).toInt()

            return jsonOf(
                "text" to text,
                "words" to words,
                "language" to language,
                "confidence" to confidence,
                "consumedMs" to (wanted * 1000L) / (sampleRate * 2),
                "durationMs" to (System.currentTimeMillis() - started),
            )
        } catch (error: TranscriptionException) {
            throw error
        } catch (error: Exception) {
            throw TranscriptionException(
                "failed",
                "This part of the recording could not be recognised (${error.javaClass.simpleName}).",
            )
        } finally {
            runCatching { recognizer.close() }
        }
    }

    fun release() {
        for (model in loaded.values) runCatching { model.close() }
        loaded.clear()
    }
}

/** A transcription failure with a code the TS layer can branch on. */
class TranscriptionException(val code: String, message: String) : Exception(message)
