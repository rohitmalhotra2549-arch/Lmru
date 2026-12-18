package com.letmeremindyou.app.bridges

import android.content.ContentResolver
import android.net.Uri
import android.util.Base64
import java.io.ByteArrayOutputStream
import java.io.FileNotFoundException
import java.io.IOException

/**
 * Real bytes for a file the user picked — v1.7.
 *
 * The SAF picker hands the app a `content://` URI and a read grant. Until now the
 * app could only read *metadata* and small text files from it (`UriSupport`), so
 * a PDF chosen on Android could be stored but never parsed. This class turns that
 * grant into bytes.
 *
 * What it will not do:
 *   • it never accepts a filesystem path, a `file://` URI or a raw directory —
 *     `content` is the only scheme, which is what the picker returns;
 *   • it never walks a tree grant, and there is no storage permission involved
 *     (`MANAGE_EXTERNAL_STORAGE` does not exist in this app);
 *   • it never returns a partial file as if it were complete: a read over the cap
 *     fails with the real size instead.
 *
 * Transport is chosen by the caller, not guessed: `readAll` for a small file in
 * one message, `readChunk` for a large one in 1 MB slices, so the bridge never
 * carries a whole 40 MB scan across the WebView boundary at once.
 */
class DocumentBytesBridge(private val resolver: ContentResolver) {

    data class Info(
        val displayName: String,
        val mimeType: String,
        val sizeBytes: Long?,
        val readable: Boolean,
    )

    data class Chunk(
        val base64: String,
        val offset: Long,
        val eof: Boolean,
        val displayName: String,
        val mimeType: String,
        val sizeBytes: Long?,
    )

    /** Metadata alone. `readable` proves the grant still resolves right now. */
    fun info(uriString: String): Info {
        val uri = parse(uriString)
        val metadata = UriSupport.metadata(resolver, uri)
        val size = if (metadata.sizeBytes >= 0) metadata.sizeBytes else null
        val readable = try {
            resolver.openInputStream(uri)?.use { true } ?: false
        } catch (_: Exception) {
            false
        }
        return Info(metadata.displayName, metadata.mimeType, size, readable)
    }

    /** The whole file, for a file small enough for one bridge message. */
    fun readAll(uriString: String, maxBytes: Long): Chunk {
        val uri = parse(uriString)
        val metadata = UriSupport.metadata(resolver, uri)
        val size = if (metadata.sizeBytes >= 0) metadata.sizeBytes else null
        if (size != null && size > maxBytes) {
            throw DocumentReadException(
                "unsupported",
                "This file is ${describeSize(size)}. Files larger than ${describeSize(maxBytes)} are not read on this device.",
            )
        }
        val out = ByteArrayOutputStream(if (size != null) size.toInt() else 64 * 1024)
        val buffer = ByteArray(64 * 1024)
        var total = 0L
        try {
            val stream = open(uri)
            stream.use { input ->
                while (true) {
                    val step = input.read(buffer)
                    if (step <= 0) break
                    total += step
                    if (total > maxBytes) {
                        throw DocumentReadException(
                            "unsupported",
                            "This file is larger than ${describeSize(maxBytes)} and was not read.",
                        )
                    }
                    out.write(buffer, 0, step)
                }
            }
        } catch (error: DocumentReadException) {
            throw error
        } catch (error: Exception) {
            throw translate(uri, error)
        }
        val bytes = out.toByteArray()
        return Chunk(
            base64 = Base64.encodeToString(bytes, Base64.NO_WRAP),
            offset = 0,
            eof = true,
            displayName = metadata.displayName,
            mimeType = metadata.mimeType,
            sizeBytes = size ?: bytes.size.toLong(),
        )
    }

    /**
     * One slice. `eof` is decided from the provider's own size when it reports
     * one, so the caller never has to guess whether a short read was the end.
     */
    fun readChunk(uriString: String, offset: Long, length: Int): Chunk {
        if (offset < 0) throw DocumentReadException("invalidUri", "The read offset is not valid.")
        val wanted = length.coerceIn(1, MAX_CHUNK_BYTES)
        val uri = parse(uriString)
        val metadata = UriSupport.metadata(resolver, uri)
        val size = if (metadata.sizeBytes >= 0) metadata.sizeBytes else null

        if (size != null) {
            if (offset > size) throw DocumentReadException("readFailed", "The file is shorter than expected.")
            if (offset == size) {
                return Chunk("", offset, true, metadata.displayName, metadata.mimeType, size)
            }
        }

        val buffer = ByteArray(wanted)
        var read = 0
        try {
            open(uri).use { input ->
                var remaining = offset
                val scratch = ByteArray(16 * 1024)
                while (remaining > 0) {
                    val step = input.read(scratch, 0, minOf(scratch.size.toLong(), remaining).toInt())
                    if (step <= 0) {
                        // The provider ended earlier than it claimed.
                        return Chunk("", offset, true, metadata.displayName, metadata.mimeType, size)
                    }
                    remaining -= step
                }
                while (read < wanted) {
                    val step = input.read(buffer, read, wanted - read)
                    if (step <= 0) break
                    read += step
                }
            }
        } catch (error: DocumentReadException) {
            throw error
        } catch (error: Exception) {
            throw translate(uri, error)
        }

        val next = offset + read
        val eof = if (size != null) next >= size else read < wanted
        return Chunk(
            base64 = if (read > 0) Base64.encodeToString(buffer, 0, read, Base64.NO_WRAP) else "",
            offset = offset,
            eof = eof,
            displayName = metadata.displayName,
            mimeType = metadata.mimeType,
            sizeBytes = size ?: if (eof) next else null,
        )
    }

    /* ---------------- guarded open ---------------- */

    private fun open(uri: Uri) =
        try {
            resolver.openInputStream(uri)
                ?: throw DocumentReadException("missing", "That file is no longer available.")
        } catch (error: DocumentReadException) {
            throw error
        } catch (error: Exception) {
            throw translate(uri, error)
        }

    private fun parse(uriString: String): Uri {
        if (uriString.isBlank()) throw DocumentReadException("invalidUri", "No file was specified.")
        val uri = try {
            Uri.parse(uriString)
        } catch (_: Exception) {
            throw DocumentReadException("invalidUri", "That file reference is not valid.")
        }
        if (uri.scheme?.lowercase() != "content") {
            // Only what the picker returned. A path or file:// URI is refused
            // outright rather than being resolved through the filesystem.
            throw DocumentReadException(
                "invalidUri",
                "Only files chosen in the system picker can be read. This reference is not a picker grant.",
            )
        }
        return uri
    }

    private fun translate(uri: Uri, error: Exception): DocumentReadException = when (error) {
        is SecurityException -> DocumentReadException(
            "permissionDenied",
            "Access to that file has been withdrawn. Choose it again to grant access.",
        )
        is FileNotFoundException -> DocumentReadException(
            "missing",
            "That file could not be found. It may have been moved or deleted.",
        )
        is IOException -> DocumentReadException(
            "readFailed",
            "The file could not be read from its provider.",
        )
        else -> DocumentReadException("readFailed", "The file could not be read (${error.javaClass.simpleName}).")
    }

    private fun describeSize(bytes: Long): String = when {
        bytes >= 1024L * 1024L -> String.format("%.1f MB", bytes.toDouble() / (1024 * 1024))
        bytes >= 1024L -> "${Math.round(bytes / 1024.0)} KB"
        else -> "$bytes B"
    }

    companion object {
        /** 1 MB of file per message; base64 makes it about 1.4 MB of JSON. */
        const val MAX_CHUNK_BYTES = 1024 * 1024
        /** Mirrors `MAX_DOCUMENT_BYTES` in `src/services/native/documentBytes.ts`. */
        const val MAX_DOCUMENT_BYTES = 64L * 1024 * 1024
    }
}

/** A read that failed for a reason the UI can explain — never a silent empty file. */
class DocumentReadException(val code: String, message: String) : Exception(message)
