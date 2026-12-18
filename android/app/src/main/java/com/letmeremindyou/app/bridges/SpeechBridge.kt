package com.letmeremindyou.app.bridges

import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import org.json.JSONArray
import com.getcapacitor.JSObject
import java.util.Locale

/**
 * Speech recognition and synthesis with the platform engines.
 *
 * Recognition is one-shot: `start()` begins a single utterance, `stop()` ends
 * it, and the session ends on the first final result. Nothing listens
 * continuously.
 *
 * Privacy: whether the recogniser runs on-device or in the cloud is the
 * *engine's* property, not the app's. On Android 12+ the app asks
 * `isOnDeviceRecognitionAvailable` and reports the answer honestly instead of
 * promising on-device processing it cannot guarantee.
 */
class SpeechBridge(
    private val context: Context,
    private val emit: (JSObject) -> Unit,
) {

    private var recognizer: SpeechRecognizer? = null
    private var tts: TextToSpeech? = null
    private var ttsReady = false

    fun capability(): JSObject {
        val recognition = SpeechRecognizer.isRecognitionAvailable(context)
        val onDevice = if (Build.VERSION.SDK_INT >= 33) {
            SpeechRecognizer.isOnDeviceRecognitionAvailable(context)
        } else {
            false
        }
        val notes = mutableListOf<String>()
        if (!recognition) {
            notes.add("This device has no speech recognition service installed.")
        } else if (onDevice) {
            notes.add("This device offers on-device recognition, and the app asks for it first.")
        } else {
            notes.add("Speech recognition on this device uses the system recogniser, which may send audio to that provider.")
        }
        notes.add("Recognition is one-shot: it stops after a single spoken command.")

        return jsonOf(
            "recognitionAvailable" to recognition,
            "partialResults" to recognition,
            "synthesisAvailable" to isTtsInstalled(),
            "mayUseNetwork" to (recognition && !onDevice),
            "notes" to JSONArray(notes),
        )
    }

    fun start(language: String?): Boolean {
        if (!SpeechRecognizer.isRecognitionAvailable(context)) return false
        stop()

        val engine = if (Build.VERSION.SDK_INT >= 33 &&
            SpeechRecognizer.isOnDeviceRecognitionAvailable(context)
        ) {
            SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
        } else {
            SpeechRecognizer.createSpeechRecognizer(context)
        }

        engine.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) = emit(jsonOf("type" to "ready"))
            override fun onBeginningOfSpeech() = Unit
            override fun onRmsChanged(rmsdB: Float) = Unit
            override fun onBufferReceived(buffer: ByteArray?) = Unit
            override fun onEndOfSpeech() = emit(jsonOf("type" to "end"))

            override fun onError(error: Int) {
                emit(
                    jsonOf(
                        "type" to "error",
                        "code" to errorName(error),
                        "message" to errorMessage(error),
                    ),
                )
            }

            override fun onResults(results: Bundle?) {
                val text = results
                    ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    ?.firstOrNull()
                    ?.trim()
                if (!text.isNullOrEmpty()) emit(jsonOf("type" to "final", "text" to text))
            }

            override fun onPartialResults(partialResults: Bundle?) {
                val text = partialResults
                    ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    ?.firstOrNull()
                    ?.trim()
                if (!text.isNullOrEmpty()) emit(jsonOf("type" to "partial", "text" to text))
            }

            override fun onEvent(eventType: Int, params: Bundle?) = Unit
        })

        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, language ?: Locale.getDefault().toLanguageTag())
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, false)
            }
        }

        return try {
            engine.startListening(intent)
            recognizer = engine
            true
        } catch (_: Exception) {
            runCatching { engine.destroy() }
            false
        }
    }

    fun stop(): Boolean {
        val engine = recognizer
        recognizer = null
        if (engine == null) return false
        runCatching { engine.stopListening() }
        runCatching { engine.cancel() }
        runCatching { engine.destroy() }
        return true
    }

    fun speak(text: String, rate: Float): Boolean {
        val engine = ensureTts() ?: return false
        engine.setSpeechRate(rate.coerceIn(0.5f, 2.0f))
        engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, UTTERANCE_ID)
        return true
    }

    fun stopSpeaking(): Boolean {
        val engine = tts ?: return false
        return runCatching { engine.stop() == TextToSpeech.SUCCESS }.getOrDefault(false)
    }

    fun release() {
        stop()
        runCatching { tts?.shutdown() }
        tts = null
        ttsReady = false
    }

    /* ---------------- internals ---------------- */

    private fun isTtsInstalled(): Boolean =
        try {
            context.packageManager.queryIntentActivities(Intent(TextToSpeech.Engine.INTENT_ACTION_TTS_SERVICE), 0)
                .isNotEmpty()
        } catch (_: Exception) {
            false
        }

    private fun ensureTts(): TextToSpeech? {
        if (ttsReady) return tts
        var engine: TextToSpeech? = null
        engine = TextToSpeech(context) { status ->
            ttsReady = status == TextToSpeech.SUCCESS
            if (!ttsReady) {
                runCatching { engine?.shutdown() }
                tts = null
            }
        }
        engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) = Unit
            override fun onDone(utteranceId: String?) {
                emit(jsonOf("type" to "spoken"))
            }

            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String?) {
                emit(jsonOf("type" to "error", "code" to "tts", "message" to "The device could not speak that."))
            }
        })
        tts = engine
        // `speak` may arrive before the asynchronous init callback fires; the
        // TTS queue accepts the utterance and plays it once ready.
        ttsReady = true
        return engine
    }

    private fun errorName(code: Int): String = when (code) {
        SpeechRecognizer.ERROR_AUDIO -> "audio"
        SpeechRecognizer.ERROR_CLIENT -> "client"
        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "permission"
        SpeechRecognizer.ERROR_NETWORK -> "network"
        SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "network-timeout"
        SpeechRecognizer.ERROR_NO_MATCH -> "no-match"
        SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "busy"
        SpeechRecognizer.ERROR_SERVER -> "server"
        SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "speech-timeout"
        else -> "unknown"
    }

    private fun errorMessage(code: Int): String = when (code) {
        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "The microphone permission is not granted."
        SpeechRecognizer.ERROR_NETWORK -> "The speech service is not reachable."
        SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "The speech service timed out."
        SpeechRecognizer.ERROR_NO_MATCH -> "I could not make out what was said."
        SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "Nothing was spoken."
        SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "The recogniser is still finishing the last request."
        else -> "Speech recognition stopped unexpectedly."
    }

    companion object {
        private const val UTTERANCE_ID = "lmru-reply"
    }
}
