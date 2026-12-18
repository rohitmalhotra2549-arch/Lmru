package com.letmeremindyou.app.bridges

import android.content.ContentResolver
import android.content.Intent
import android.database.Cursor
import android.net.Uri
import android.provider.OpenableColumns
import com.getcapacitor.JSObject
import java.io.InputStream

/**
 * Shared handling for content:// URIs returned by the system pickers.
 *
 * Everything here is read-only and scoped to the URIs the user picked. There is
 * no directory walking, no MediaStore-wide query and no filesystem scan — the
 * app only ever touches what it was handed.
 */
object UriSupport {

    private const val MAX_TEXT_BYTES = 512 * 1024

    data class Metadata(val displayName: String, val sizeBytes: Long, val mimeType: String)

    fun metadata(resolver: ContentResolver, uri: Uri): Metadata {
        var name = uri.lastPathSegment?.substringAfterLast('/') ?: "Selected file"
        var size = -1L
        try {
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)
                ?.use { cursor: Cursor ->
                    if (cursor.moveToFirst()) {
                        val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
                        if (nameIndex >= 0 && !cursor.isNull(nameIndex)) name = cursor.getString(nameIndex)
                        if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) size = cursor.getLong(sizeIndex)
                    }
                }
        } catch (_: Exception) {
            // A provider that refuses metadata is not an error: the pick still works.
        }
        val mime = resolver.getType(uri) ?: "application/octet-stream"
        return Metadata(name, size, mime)
    }

    /** Read a small plain-text file. Binary files are reported as unread, never guessed. */
    fun readText(resolver: ContentResolver, uri: Uri, mimeType: String, name: String): Pair<String?, Boolean> {
        val looksText = mimeType.startsWith("text/") ||
            name.matches(Regex(".*\\.(txt|md|csv|json|log|srt|vtt|html?|xml|ya?ml)$", RegexOption.IGNORE_CASE))
        if (!looksText) return null to false
        return try {
            val stream: InputStream = resolver.openInputStream(uri) ?: return null to false
            stream.use { input ->
                val buffer = ByteArray(MAX_TEXT_BYTES + 1)
                var read = 0
                while (read < buffer.size) {
                    val step = input.read(buffer, read, buffer.size - read)
                    if (step <= 0) break
                    read += step
                }
                val truncated = read > MAX_TEXT_BYTES
                val text = String(buffer, 0, minOf(read, MAX_TEXT_BYTES), Charsets.UTF_8)
                text to truncated
            }
        } catch (_: Exception) {
            null to false
        }
    }

    /** Persist a read grant when the provider allows it. Returns whether it stuck. */
    fun persistRead(resolver: ContentResolver, uri: Uri): Boolean =
        try {
            resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            true
        } catch (_: SecurityException) {
            false
        } catch (_: Exception) {
            false
        }

    fun releaseRead(resolver: ContentResolver, uriString: String): Boolean =
        try {
            resolver.releasePersistableUriPermission(
                Uri.parse(uriString),
                Intent.FLAG_GRANT_READ_URI_PERMISSION,
            )
            true
        } catch (_: Exception) {
            false
        }

    fun item(
        uri: Uri,
        metadata: Metadata,
        persisted: Boolean,
        text: String? = null,
        truncated: Boolean = false,
    ): JSObject = jsonOf(
        "uri" to uri.toString(),
        "displayName" to metadata.displayName,
        "mimeType" to metadata.mimeType,
        "sizeBytes" to if (metadata.sizeBytes >= 0) metadata.sizeBytes else null,
        "persisted" to persisted,
        "text" to text,
        "textTruncated" to truncated,
    )
}
