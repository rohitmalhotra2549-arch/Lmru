package com.letmeremindyou.app.bridges

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.pdf.PdfRenderer
import android.os.Build
import android.os.ParcelFileDescriptor
import android.util.Base64
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.Text
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.TextRecognizer
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import java.io.File
import java.util.concurrent.TimeUnit

/**
 * On-device text recognition — v1.7.
 *
 * The engine is **ML Kit text recognition (Latin)**, bundled in the APK, running
 * on the phone. There is no key, no account and no network call anywhere in this
 * class: the words never leave the device, and a build without the dependency
 * reports `available: false` rather than pretending.
 *
 * Two entry points, because the two cases are genuinely different:
 *
 *   · `recognizeImage` — one picture (JPG, PNG, WebP, a screenshot, a photo of a
 *     receipt). Decoded with sampling so a 50 MP photo cannot exhaust the heap.
 *   · `recognizePdfPages` — a **scanned** PDF. Only the pages the caller asked
 *     for are rendered, with `PdfRenderer`, into a temporary file that is deleted
 *     in a `finally` block. Page numbers are the caller's, so a document's
 *     original pagination survives: page 7 stays page 7.
 *
 * What the engine does not give us: per-block confidence for Latin script. The
 * payload says `confidence: null` in that case instead of inventing a number, and
 * the UI says "confidence not reported" rather than showing a fake percentage.
 */
class OcrBridge(private val context: Context) {

    data class Block(val text: String, val left: Int, val top: Int, val width: Int, val height: Int)

    data class PageText(val page: Int, val text: String, val blocks: List<Block>)

    private var recognizer: TextRecognizer? = null
    private var recognizerFailed = false

    /** True only when the bundled model can actually be loaded on this device. */
    fun capability(): JSObject {
        val available = ensureRecognizer() != null
        val notes = mutableListOf(
            "The Latin model ships inside the APK; nothing is downloaded or uploaded.",
            "Confidence is not reported by the Latin model, so recognised text is marked as recognised rather than scored.",
        )
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) {
            notes.add("This Android version is too old to render PDF pages for recognition.")
        }
        if (!available) {
            notes.add("The recogniser could not be created on this device, so no text recognition is offered.")
        }
        return jsonOf(
            "available" to available,
            "engine" to ENGINE,
            "bundled" to true,
            "onDeviceOnly" to true,
            "languages" to JSArray().apply { put("en"); put("latin") },
            "pdfPages" to (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP),
            "notes" to JSArray().apply { notes.forEach { put(it) } },
            "reason" to if (available) null else "No on-device text recogniser could be loaded in this build.",
        )
    }

    /** One picture. Returns the whole recognised text plus its lines. */
    fun recognizeImage(base64: String, mimeType: String): JSObject {
        val started = System.currentTimeMillis()
        val bytes = decode(base64)
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
            throw OcrException(
                "unsupported",
                "This picture could not be decoded. Supported formats are JPEG, PNG, WebP and bitmap variants.",
            )
        }
        val sample = sampleSize(bounds.outWidth, bounds.outHeight, MAX_IMAGE_DIMENSION)
        val options = BitmapFactory.Options().apply {
            inSampleSize = sample
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
            ?: throw OcrException("unsupported", "This picture could not be decoded.")
        return try {
            val page = recognize(bitmap, 1, mimeType)
            jsonOf(
                "text" to page.text,
                "blocks" to blocksJson(page.blocks),
                "width" to bitmap.width,
                "height" to bitmap.height,
                "confidence" to null,
                "engine" to ENGINE,
                "durationMs" to (System.currentTimeMillis() - started),
            )
        } finally {
            bitmap.recycle()
        }
    }

    /**
     * Recognise the named pages of a scanned PDF (1-based, as the reader shows
     * them). Pages are rendered at ~150 dpi into a temporary file that is always
     * deleted, and each rendered bitmap is recycled as soon as it is read.
     */
    fun recognizePdfPages(base64: String, pages: IntArray): JSObject {
        val started = System.currentTimeMillis()
        if (pages.isEmpty()) throw OcrException("failed", "No pages were selected for recognition.")
        if (pages.size > MAX_PAGES_PER_CALL) {
            throw OcrException(
                "unsupported",
                "At most $MAX_PAGES_PER_CALL pages are recognised at once.",
            )
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) {
            throw OcrException("unsupported", "This Android version cannot render PDF pages.")
        }

        val bytes = decode(base64)
        val temp = File.createTempFile("lmru-scan-", ".pdf", context.cacheDir)
        val results = JSArray()
        val failed = JSArray()
        try {
            temp.writeBytes(bytes)
            ParcelFileDescriptor.open(temp, ParcelFileDescriptor.MODE_READ_ONLY).use { descriptor ->
                val renderer = PdfRenderer(descriptor)
                try {
                    val count = renderer.pageCount
                    for (pageNumber in pages) {
                        if (pageNumber < 1 || pageNumber > count) {
                            failed.put(pageNumber)
                            results.put(
                                jsonOf(
                                    "page" to pageNumber,
                                    "text" to "",
                                    "blocks" to JSArray(),
                                    "confidence" to null,
                                    "error" to "This document has $count page${if (count == 1) "" else "s"}.",
                                ),
                            )
                            continue
                        }
                        var bitmap: Bitmap? = null
                        try {
                            val page = renderer.openPage(pageNumber - 1)
                            val scale = 2f
                            bitmap = Bitmap.createBitmap(
                                (page.width * scale).toInt().coerceAtLeast(1),
                                (page.height * scale).toInt().coerceAtLeast(1),
                                Bitmap.Config.ARGB_8888,
                            )
                            bitmap.eraseColor(android.graphics.Color.WHITE)
                            page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                            page.close()
                            val text = recognize(bitmap, pageNumber, "image/png")
                            results.put(
                                jsonOf(
                                    "page" to pageNumber,
                                    "text" to text.text,
                                    "blocks" to blocksJson(text.blocks),
                                    "confidence" to null,
                                ),
                            )
                        } catch (error: Exception) {
                            failed.put(pageNumber)
                            results.put(
                                jsonOf(
                                    "page" to pageNumber,
                                    "text" to "",
                                    "blocks" to JSArray(),
                                    "confidence" to null,
                                    "error" to (error.message ?: "That page could not be recognised."),
                                ),
                            )
                        } finally {
                            bitmap?.recycle()
                        }
                    }
                } finally {
                    renderer.close()
                }
            }
        } catch (error: OcrException) {
            throw error
        } catch (error: Exception) {
            throw OcrException(
                "readFailed",
                "This PDF could not be opened for recognition (${error.javaClass.simpleName}).",
            )
        } finally {
            // Nothing of the document is left behind on disk.
            temp.delete()
        }

        return jsonOf(
            "pages" to results,
            "failed" to failed,
            "engine" to ENGINE,
            "durationMs" to (System.currentTimeMillis() - started),
        )
    }

    fun release() {
        try {
            recognizer?.close()
        } catch (_: Exception) {
            // A closed recogniser is not worth reporting.
        }
        recognizer = null
    }

    /* ---------------- internals ---------------- */

    private fun recognize(bitmap: Bitmap, page: Int, mimeType: String): PageText {
        val client = ensureRecognizer()
            ?: throw OcrException(
                "unsupported",
                "No on-device text recogniser is available in this build.",
            )
        val image = InputImage.fromBitmap(bitmap, 0)
        val task = client.process(image)
        val result: Text = try {
            Tasks.await(task, RECOGNIZE_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        } catch (error: Exception) {
            throw OcrException(
                "failed",
                "Text recognition did not finish on this page (${error.javaClass.simpleName}).",
            )
        }
        val blocks = mutableListOf<Block>()
        for (block in result.textBlocks) {
            for (line in block.lines) {
                val box = line.boundingBox
                blocks.add(
                    Block(
                        text = line.text,
                        left = box?.left ?: 0,
                        top = box?.top ?: 0,
                        width = box?.width() ?: 0,
                        height = box?.height() ?: 0,
                    ),
                )
            }
        }
        return PageText(page, result.text, blocks)
    }

    private fun ensureRecognizer(): TextRecognizer? {
        recognizer?.let { return it }
        if (recognizerFailed) return null
        return try {
            // Accessing the client is what proves the model is in this build: a
            // missing dependency throws here, once, and the answer is "no".
            val created = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
            recognizer = created
            created
        } catch (_: Throwable) {
            recognizerFailed = true
            null
        }
    }

    private fun blocksJson(blocks: List<Block>): JSArray {
        val array = JSArray()
        for (block in blocks) {
            if (block.text.isBlank()) continue
            array.put(
                jsonOf(
                    "text" to block.text,
                    "confidence" to null,
                    "box" to jsonOf(
                        "left" to block.left,
                        "top" to block.top,
                        "width" to block.width,
                        "height" to block.height,
                    ),
                ),
            )
        }
        return array
    }

    private fun decode(base64: String): ByteArray {
        if (base64.isBlank()) throw OcrException("failed", "There is nothing to recognise.")
        return try {
            Base64.decode(base64, Base64.DEFAULT)
        } catch (_: Exception) {
            throw OcrException("invalidUri", "The file data could not be decoded.")
        }
    }

    /** Largest power of two that keeps the longest side under `max`. */
    private fun sampleSize(width: Int, height: Int, max: Int): Int {
        var sample = 1
        var longest = maxOf(width, height)
        while (longest / sample > max) sample *= 2
        return sample
    }

    companion object {
        const val ENGINE = "ML Kit Text Recognition v2 (Latin) — on device"
        const val MAX_IMAGE_DIMENSION = 2400
        const val MAX_PAGES_PER_CALL = 40
        private const val RECOGNIZE_TIMEOUT_SECONDS = 30L
    }
}

/** A recognition that failed for a reason the UI can explain. */
class OcrException(val code: String, message: String) : Exception(message)
