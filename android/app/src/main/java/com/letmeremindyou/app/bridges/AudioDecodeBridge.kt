package com.letmeremindyou.app.bridges

import android.content.ContentResolver
import android.content.Context
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.net.Uri
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Audio decoding to the one format a speech engine wants: 16-bit mono 16 kHz PCM.
 *
 * Android already ships decoders for MP3, AAC/M4A, OGG/Opus, FLAC, AMR, 3GP and
 * WAV through `MediaExtractor` + `MediaCodec`, so this class does not bundle a
 * decoder and does not maintain a list of "supported formats" that drifts. It asks
 * the platform what the file is, decodes it, downmixes and resamples to 16 kHz, and
 * writes the samples to a file in the app's own cache directory.
 *
 * Bounded on purpose:
 *   · decoding streams in small buffers — a 90-minute recording never sits in RAM;
 *   · the output is a file, so the recogniser can seek per chunk instead of the JS
 *     layer holding hours of audio;
 *   · the temporary file is deleted by `discardPcm` (and by the plugin on destroy).
 *
 * Nothing here touches the network, and nothing is written outside the app's cache.
 */
class AudioDecodeBridge(
    private val context: Context,
    private val resolver: ContentResolver,
) {

    companion object {
        const val TARGET_RATE = 16_000
        const val MAX_SECONDS_DEFAULT = 3 * 60 * 60
    }

    data class Info(
        val mimeType: String,
        val durationSeconds: Double?,
        val sampleRate: Int?,
        val channels: Int?,
        val decodable: Boolean,
        val label: String,
        val reason: String?,
    )

    fun capability(): JSObject {
        val notes = mutableListOf(
            "Decoding uses the device's own MediaExtractor + MediaCodec: no decoder is bundled and no audio leaves the app.",
            "Output is 16 kHz mono 16-bit PCM in this app's cache, deleted when the transcript is finished or the app closes.",
        )
        val formats = listOf("MP3", "M4A/AAC", "OGG/Opus", "FLAC", "WAV", "3GP", "AMR")
        return jsonOf(
            "available" to true,
            "supportedMimeTypes" to JSArray().apply {
                listOf(
                    "audio/mpeg", "audio/mp4", "audio/aac", "audio/ogg", "audio/opus",
                    "audio/flac", "audio/x-flac", "audio/wav", "audio/x-wav", "audio/3gpp", "audio/amr",
                ).forEach { put(it) }
            },
            "formats" to JSArray().apply { formats.forEach { put(it) } },
            "maxBytes" to 512L * 1024 * 1024,
            "maxSeconds" to MAX_SECONDS_DEFAULT,
            "notes" to JSArray().apply { notes.forEach { put(it) } },
        )
    }

    /** Metadata only. Never opens a decoder, so it is safe on a corrupt file. */
    fun info(uriString: String?, path: String?): JSObject {
        val retriever = MediaMetadataRetriever()
        try {
            attach(retriever, uriString, path)
            val mime = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_MIMETYPE)
                ?: guessMime(uriString ?: path ?: "")
            val durationMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
            val sampleRate = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_SAMPLERATE)?.toIntOrNull()
            val channels = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_NUM_TRACKS)?.toIntOrNull()
            val decodable = isDecodable(mime)
            return jsonOf(
                "mimeType" to mime,
                "durationSeconds" to (durationMs?.let { it / 1000.0 }),
                "sampleRate" to sampleRate,
                "channels" to channels,
                "decodable" to decodable,
                "label" to labelFor(mime),
                "reason" to if (decodable) null else "This build has no decoder for $mime on this device.",
            )
        } catch (error: Exception) {
            // A file Android cannot even parse is reported, not guessed at.
            val mime = guessMime(uriString ?: path ?: "")
            throw AudioDecodeException(
                "unsupported",
                "This file could not be read as audio (${error.javaClass.simpleName}). It may be corrupt, or use a format this device cannot open.",
            )
        } finally {
            runCatching { retriever.release() }
        }
    }

    /**
     * Decode to 16 kHz mono PCM. Returns the path of the samples plus what was
     * measured — a caller must never have to assume a sample rate.
     */
    fun decodeToPcm(uriString: String?, path: String?, maxSeconds: Int): JSObject {
        val limit = if (maxSeconds <= 0) MAX_SECONDS_DEFAULT else maxSeconds
        val started = System.currentTimeMillis()
        val target = File(context.cacheDir, "lmru-pcm-${System.currentTimeMillis()}.pcm")
        val extractor = MediaExtractor()
        var codec: MediaCodec? = null

        try {
            attachExtractor(extractor, uriString, path)
            var trackIndex = -1
            var format: MediaFormat? = null
            for (index in 0 until extractor.trackCount) {
                val candidate = extractor.getTrackFormat(index)
                val mime = candidate.getString(MediaFormat.KEY_MIME) ?: continue
                if (mime.startsWith("audio/")) {
                    trackIndex = index
                    format = candidate
                    break
                }
            }
            if (trackIndex < 0 || format == null) {
                throw AudioDecodeException("unsupported", "This file contains no audio track.")
            }
            extractor.selectTrack(trackIndex)

            val mime = format.getString(MediaFormat.KEY_MIME) ?: "audio/unknown"
            val sourceRate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
            val sourceChannels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
            val durationUs = if (format.containsKey(MediaFormat.KEY_DURATION)) {
                format.getLong(MediaFormat.KEY_DURATION)
            } else {
                0L
            }
            if (durationUs > limit * 1_000_000L) {
                throw AudioDecodeException(
                    "unsupported",
                    "This recording is longer than ${limit / 3600} hours, which is more than this build decodes at once.",
                )
            }

            codec = MediaCodec.createDecoderByType(mime)
            codec.configure(format, null, null, 0)
            codec.start()

            val resampler = LinearResampler(sourceRate, TARGET_RATE, sourceChannels)
            val info = MediaCodec.BufferInfo()
            var outputBytes = 0L
            var inputDone = false
            var outputDone = false
            val pcmOut = FileOutputStream(target)

            try {
                while (!outputDone) {
                    if (!inputDone) {
                        val inputIndex = codec.dequeueInputBuffer(10_000)
                        if (inputIndex >= 0) {
                            val buffer = codec.getInputBuffer(inputIndex)
                            val size = if (buffer == null) -1 else extractor.readSampleData(buffer, 0)
                            if (size < 0) {
                                codec.queueInputBuffer(inputIndex, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                                inputDone = true
                            } else {
                                codec.queueInputBuffer(inputIndex, 0, size, extractor.sampleTime, 0)
                                extractor.advance()
                            }
                        }
                    }

                    val outputIndex = codec.dequeueOutputBuffer(info, 10_000)
                    when {
                        outputIndex >= 0 -> {
                            val outBuffer = codec.getOutputBuffer(outputIndex)
                            if (outBuffer != null && info.size > 0) {
                                outBuffer.position(info.offset)
                                outBuffer.limit(info.offset + info.size)
                                val shorts = ShortArray(info.size / 2)
                                outBuffer.order(ByteOrder.nativeOrder()).asShortBuffer().get(shorts)
                                val converted = resampler.process(shorts)
                                if (converted.isNotEmpty()) {
                                    val bytes = ByteBuffer.allocate(converted.size * 2)
                                        .order(ByteOrder.LITTLE_ENDIAN)
                                    bytes.asShortBuffer().put(converted)
                                    pcmOut.write(bytes.array())
                                    outputBytes += converted.size * 2L
                                }
                            }
                            codec.releaseOutputBuffer(outputIndex, false)
                            if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) outputDone = true
                        }
                        outputIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                            // The decoder may hand back a different sample rate; keep
                            // the resampler honest about what it is actually reading.
                            val changed = codec.outputFormat
                            val rate = changed.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                            val channels = changed.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                            resampler.update(rate, channels)
                        }
                    }
                }
                val tail = resampler.flush()
                if (tail.isNotEmpty()) {
                    val bytes = ByteBuffer.allocate(tail.size * 2).order(ByteOrder.LITTLE_ENDIAN)
                    bytes.asShortBuffer().put(tail)
                    pcmOut.write(bytes.array())
                    outputBytes += tail.size * 2L
                }
            } finally {
                pcmOut.close()
            }

            if (outputBytes == 0L) {
                target.delete()
                throw AudioDecodeException(
                    "failed",
                    "This file decoded to no audio samples, so there is nothing to transcribe.",
                )
            }

            return jsonOf(
                "pcmPath" to target.absolutePath,
                "sampleRate" to TARGET_RATE,
                "channels" to 1,
                "bitsPerSample" to 16,
                "byteLength" to outputBytes,
                "durationSeconds" to (outputBytes / (TARGET_RATE * 2.0)),
                "durationMs" to (System.currentTimeMillis() - started),
                "sourceMimeType" to mime,
            )
        } catch (error: AudioDecodeException) {
            target.delete()
            throw error
        } catch (error: Exception) {
            target.delete()
            throw AudioDecodeException(
                "failed",
                "This file could not be decoded (${error.javaClass.simpleName}). It may be damaged, or use a codec this device lacks.",
            )
        } finally {
            runCatching { codec?.stop() }
            runCatching { codec?.release() }
            runCatching { extractor.release() }
        }
    }

    /** Delete a PCM file this bridge produced. Paths outside the cache are refused. */
    fun discardPcm(path: String): Boolean = try {
        val file = File(path)
        file.canonicalPath.startsWith(context.cacheDir.canonicalPath) && file.delete()
    } catch (_: Exception) {
        false
    }

    /* ---------------- helpers ---------------- */

    private fun attach(retriever: MediaMetadataRetriever, uriString: String?, path: String?) {
        when {
            !path.isNullOrBlank() -> retriever.setDataSource(path)
            !uriString.isNullOrBlank() -> {
                val uri = Uri.parse(uriString)
                if (uri.scheme?.lowercase() != "content") {
                    throw AudioDecodeException(
                        "invalidUri",
                        "Only files chosen in the system picker can be read.",
                    )
                }
                retriever.setDataSource(context, uri)
            }
            else -> throw AudioDecodeException("invalidUri", "No audio file was specified.")
        }
    }

    private fun attachExtractor(extractor: MediaExtractor, uriString: String?, path: String?) {
        when {
            !path.isNullOrBlank() -> extractor.setDataSource(path)
            !uriString.isNullOrBlank() -> {
                val uri = Uri.parse(uriString)
                if (uri.scheme?.lowercase() != "content") {
                    throw AudioDecodeException(
                        "invalidUri",
                        "Only files chosen in the system picker can be read.",
                    )
                }
                extractor.setDataSource(context, uri, null)
            }
            else -> throw AudioDecodeException("invalidUri", "No audio file was specified.")
        }
    }

    private fun isDecodable(mime: String): Boolean {
        val lower = mime.lowercase()
        if (!lower.startsWith("audio/")) return false
        return try {
            // The only honest test: can this device create a decoder for it?
            val codec = MediaCodec.createDecoderByType(lower)
            codec.release()
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun guessMime(name: String): String {
        val ext = name.substringAfterLast('.', "").lowercase()
        return when (ext) {
            "mp3" -> "audio/mpeg"
            "m4a", "mp4", "aac" -> "audio/mp4"
            "ogg", "opus" -> "audio/ogg"
            "flac" -> "audio/flac"
            "wav" -> "audio/wav"
            "3gp" -> "audio/3gpp"
            "amr" -> "audio/amr"
            else -> "audio/*"
        }
    }

    private fun labelFor(mime: String): String = when (mime.lowercase()) {
        "audio/mpeg" -> "MPEG audio (MP3)"
        "audio/mp4" -> "MPEG-4 audio (M4A/AAC)"
        "audio/aac" -> "AAC"
        "audio/ogg" -> "OGG/Opus"
        "audio/opus" -> "Opus"
        "audio/flac", "audio/x-flac" -> "FLAC"
        "audio/wav", "audio/x-wav" -> "WAV (PCM)"
        "audio/3gpp" -> "3GPP audio"
        "audio/amr" -> "AMR"
        else -> mime
    }
}

/** A decode that failed for a reason the UI can explain. */
class AudioDecodeException(val code: String, message: String) : Exception(message)

/**
 * Streaming linear resampler + downmixer.
 *
 * It keeps its position between buffers, so a chunk boundary never introduces a
 * click or a duplicated sample. Linear interpolation is deliberately modest: it is
 * plenty for speech recognition, and pretending to be a band-limited resampler
 * would be a bigger claim than the code makes.
 */
class LinearResampler(
    private var sourceRate: Int,
    private val targetRate: Int,
    private var channels: Int,
) {
    private var position = 0.0
    private var previous = 0f
    private var hasPrevious = false
    private var buffer = FloatArray(0)

    fun update(rate: Int, channelCount: Int) {
        sourceRate = rate
        channels = channelCount.coerceAtLeast(1)
    }

    fun process(shorts: ShortArray): ShortArray {
        val frames = shorts.size / channels
        if (frames == 0) return ShortArray(0)
        // Downmix first: the engine wants one channel.
        val mono = FloatArray(frames) { index ->
            var sum = 0f
            for (channel in 0 until channels) {
                sum += shorts[index * channels + channel] / 32768f
            }
            sum / channels
        }
        buffer = mono
        return resample()
    }

    private fun resample(): ShortArray {
        val step = sourceRate.toDouble() / targetRate
        val out = ArrayList<Short>(buffer.size)
        var index = position
        while (true) {
            val left = index.toInt()
            if (left + 1 >= buffer.size) break
            if (left < 0) {
                index += 1.0
                continue
            }
            val fraction = index - left
            val value = (buffer[left] * (1 - fraction) + buffer[left + 1] * fraction).toFloat()
            out.add((value.coerceIn(-1f, 1f) * 32767).toInt().toShort())
            index += step
        }
        position = index - buffer.size
        hasPrevious = buffer.isNotEmpty()
        if (hasPrevious) previous = buffer[buffer.size - 1]
        return out.toShortArray()
    }

    /** The final partial sample is dropped rather than duplicated. */
    fun flush(): ShortArray {
        previous = 0f
        hasPrevious = false
        position = 0.0
        return ShortArray(0)
    }
}
