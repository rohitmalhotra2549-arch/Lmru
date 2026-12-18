package com.letmeremindyou.app.bridges

import android.content.ContentResolver
import android.content.ContentUris
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import java.io.ByteArrayOutputStream

/**
 * Gallery discovery over the Android MediaStore (P27).
 *
 * This is the first class in the app that enumerates a photo library, so the
 * rules are written here and enforced below:
 *
 *   • every public method checks the media permission first and refuses with
 *     `permission-required` when it is absent — there is no code path that
 *     queries first and asks later;
 *   • only `MediaStore.Images` is queried. Never video, audio, downloads, other
 *     apps' private storage, and never the deprecated `DATA` path;
 *   • pagination is keyset pagination over `(DATE_ADDED, _ID)`, so a page cannot
 *     repeat or skip a row when the library changes underneath it;
 *   • image bytes are read only on request, only for one id, only up to 12 MB,
 *     and are never written to disk by this class;
 *   • no method returns a filesystem path or a raw exception message.
 *
 * What this class deliberately does not do: OCR, classification, embeddings,
 * thumbnails that survive the call, or any network access.
 */
class GalleryBridge(
    private val context: android.content.Context,
    private val permissions: PermissionBridge,
) {

    private val resolver: ContentResolver get() = context.contentResolver

    /* ------------------------------------------------------------------ */
    /* Capability                                                          */
    /* ------------------------------------------------------------------ */

    /** Whether a MediaStore query is possible right now, and why not if it is not. */
    fun capability(): JSObject {
        val sdk = Build.VERSION.SDK_INT
        val images = permissions.stateOf("READ_MEDIA_IMAGES")
        val state = images.getString("state") ?: "unsupported"
        val canQuery = sdk >= MIN_SDK && (state == "granted" || state == "partial")
        val notes = JSArray()
        if (sdk < MIN_SDK) {
            notes.put("This Android version has no scoped photo permission, and LMRU does not request the all-files storage permission. Only the system picker is available.")
        }
        if (sdk >= PARTIAL_SDK && state == "partial") {
            notes.put("Partial photo access: only the photos you selected can be listed.")
        }
        if (state == "permanently-denied") {
            notes.put("Gallery access was refused permanently; only Android Settings can change it.")
        }
        return jsonOf(
            "supported" to (sdk >= MIN_SDK),
            "sdkInt" to sdk,
            "permissionState" to state,
            "canQuery" to canQuery,
            "partial" to (state == "partial"),
            "pageSize" to DEFAULT_PAGE_SIZE,
            "maxPageSize" to MAX_PAGE_SIZE,
            "maxImageBytes" to MAX_IMAGE_BYTES,
            "collection" to "images",
            "notes" to notes,
        )
    }

    /** The three media permissions, as the permission bridge reports them. */
    fun permissionState(): JSObject {
        val reports = JSArray()
        listOf("READ_MEDIA_IMAGES", "READ_MEDIA_VISUAL_USER_SELECTED", "READ_MEDIA_VIDEO").forEach { name ->
            reports.put(permissions.stateOf(name))
        }
        return jsonOf("sdkInt" to Build.VERSION.SDK_INT, "reports" to reports)
    }

    /* ------------------------------------------------------------------ */
    /* Counting                                                            */
    /* ------------------------------------------------------------------ */

    /**
     * How many images the permission covers.
     *
     * `exact` is false when the provider refuses the count — some OEM providers
     * do — and the caller must then not display a total as if it were counted.
     */
    fun count(): JSObject {
        requireAccess()?.let { return it }
        return try {
            val total = resolver.query(
                MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
                arrayOf(MediaStore.Images.Media._ID),
                null,
                null,
                null,
            )?.use { cursor -> cursor.count } ?: 0
            jsonOf("total" to total, "exact" to true)
        } catch (error: SecurityException) {
            failure("permission-required", "Gallery access is not currently available.")
        } catch (error: Exception) {
            jsonOf("total" to org.json.JSONObject.NULL, "exact" to false, "note" to "This phone's media provider did not report a count.")
        }
    }

    /* ------------------------------------------------------------------ */
    /* Paged query                                                         */
    /* ------------------------------------------------------------------ */

    /**
     * One page of metadata, newest first.
     *
     * Keyset pagination on `(DATE_ADDED DESC, _ID DESC)`: the caller passes the
     * last row it saw back as `cursor`, and the next page starts strictly after
     * it. Offset pagination would re-read rows that shifted when a new photo was
     * taken mid-scan; this cannot.
     */
    fun queryPage(cursor: String?, limit: Int): JSObject {
        requireAccess()?.let { return it }
        val size = limit.coerceIn(1, MAX_PAGE_SIZE)
        val args = mutableListOf<String>()
        val selection = buildString {
            if (Build.VERSION.SDK_INT >= MIN_SDK) append("${MediaStore.Images.Media.MIME_TYPE} LIKE 'image/%'")
            if (!cursor.isNullOrBlank()) {
                val (dateAdded, id) = parseCursor(cursor)
                    ?: return failure("invalid-argument", "The scan cursor is not valid, so the scan must start again.")
                if (isNotEmpty()) append(" AND ")
                append("(${MediaStore.Images.Media.DATE_ADDED} < ? OR (${MediaStore.Images.Media.DATE_ADDED} = ? AND ${MediaStore.Images.Media._ID} < ?))")
                args.add(dateAdded.toString())
                args.add(dateAdded.toString())
                args.add(id.toString())
            }
        }
        val sortOrder = "${MediaStore.Images.Media.DATE_ADDED} DESC, ${MediaStore.Images.Media._ID} DESC"

        return try {
            val items = JSArray()
            var lastCursor: String? = null
            resolver.query(
                MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
                PROJECTION,
                selection.ifBlank { null },
                args.takeIf { it.isNotEmpty() }?.toTypedArray(),
                "$sortOrder LIMIT ${size + 1}",
            )?.use { cursorRow ->
                val hasExtra = cursorRow.count > size
                var read = 0
                while (cursorRow.moveToNext() && read < size) {
                    val item = readItem(cursorRow)
                    items.put(item)
                    lastCursor = "${item.optLong("dateAdded")}:${item.optLong("mediaId")}"
                    read += 1
                }
                jsonOf(
                    "items" to items,
                    "count" to read,
                    "nextCursor" to (lastCursor ?: org.json.JSONObject.NULL),
                    "hasMore" to hasExtra,
                    "pageSize" to size,
                )
            } ?: jsonOf("items" to JSArray(), "count" to 0, "nextCursor" to org.json.JSONObject.NULL, "hasMore" to false, "pageSize" to size)
        } catch (error: SecurityException) {
            failure("permission-required", "Gallery access was withdrawn while reading the library.")
        } catch (error: Exception) {
            failure("unavailable", "The gallery could not be read on this phone.")
        }
    }

    /** Metadata for one id, or `not-found` when it is gone. */
    fun getItem(mediaId: Long): JSObject {
        requireAccess()?.let { return it }
        if (mediaId <= 0L) return failure("invalid-argument", "That photo reference is not valid.")
        return try {
            resolver.query(
                contentUriFor(mediaId),
                PROJECTION,
                null,
                null,
                null,
            )?.use { cursor ->
                if (!cursor.moveToFirst()) {
                    failure("not-found", "That photo is no longer in the gallery.")
                } else {
                    jsonOf("item" to readItem(cursor))
                }
            } ?: failure("not-found", "That photo is no longer in the gallery.")
        } catch (error: SecurityException) {
            failure("permission-required", "Access to that photo was withdrawn.")
        } catch (error: Exception) {
            failure("unavailable", "That photo could not be read.")
        }
    }

    /* ------------------------------------------------------------------ */
    /* Bytes                                                               */
    /* ------------------------------------------------------------------ */

    /**
     * Bounded read of one image, base64 for the WebView.
     *
     * Refuses anything over 12 MB with `too-large` — it never truncates and
     * reports success, because half a JPEG is not a smaller photo, it is a
     * corrupt one. The caller keeps no copy: these bytes are decoded, used and
     * dropped.
     */
    fun readBytes(mediaId: Long): JSObject {
        requireAccess()?.let { return it }
        if (mediaId <= 0L) return failure("invalid-argument", "That photo reference is not valid.")
        val uri = contentUriFor(mediaId)
        return try {
            val declared = sizeOf(uri)
            if (declared != null && declared > MAX_IMAGE_BYTES) {
                return failure(
                    "too-large",
                    "That photo is larger than 12 MB, which this build does not read.",
                )
            }
            val bytes = resolver.openInputStream(uri)?.use { stream ->
                val buffer = ByteArrayOutputStream()
                val chunk = ByteArray(64 * 1024)
                var total = 0
                while (true) {
                    val read = stream.read(chunk)
                    if (read <= 0) break
                    total += read
                    if (total > MAX_IMAGE_BYTES) return failure(
                        "too-large",
                        "That photo is larger than 12 MB, which this build does not read.",
                    )
                    buffer.write(chunk, 0, read)
                }
                buffer.toByteArray()
            } ?: return failure("not-found", "That photo could not be opened.")
            jsonOf(
                "base64" to android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP),
                "sizeBytes" to bytes.size,
                "mimeType" to (resolver.getType(uri) ?: "image/jpeg"),
                "truncated" to false,
            )
        } catch (error: SecurityException) {
            failure("permission-required", "Access to that photo was withdrawn.")
        } catch (error: OutOfMemoryError) {
            failure("too-large", "That photo is too large to open on this phone.")
        } catch (error: Exception) {
            failure("unavailable", "That photo could not be read.")
        }
    }

    /* ------------------------------------------------------------------ */
    /* Thumbnail                                                           */
    /* ------------------------------------------------------------------ */

    /**
     * A small JPEG (base64 data URI) for display — decoded downsampled, never at
     * full resolution, and never written anywhere.
     *
     * `BitmapFactory` is used rather than `loadThumbnail()` so the same bounded
     * strategy works on every API this app supports, and so the output size is a
     * property of the request instead of the platform's cache.
     */
    fun openThumbnail(mediaId: Long, maxPx: Int): JSObject {
        requireAccess()?.let { return it }
        if (mediaId <= 0L) return failure("invalid-argument", "That photo reference is not valid.")
        val target = maxPx.coerceIn(THUMB_MIN, THUMB_MAX)
        val uri = contentUriFor(mediaId)
        var bitmap: Bitmap? = null
        return try {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            resolver.openInputStream(uri)?.use { stream -> BitmapFactory.decodeStream(stream, null, bounds) }
                ?: return failure("not-found", "That photo could not be opened.")
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
                return failure("unavailable", "That photo's preview could not be decoded.")
            }
            val options = BitmapFactory.Options().apply {
                inSampleSize = sampleSize(bounds.outWidth, bounds.outHeight, target)
                inPreferredConfig = Bitmap.Config.RGB_565
            }
            bitmap = resolver.openInputStream(uri)?.use { stream ->
                BitmapFactory.decodeStream(stream, null, options)
            } ?: return failure("not-found", "That photo could not be opened.")

            val decoded = bitmap!!
            val scaled = scaleToFit(decoded, target)
            val outWidth = scaled.width
            val outHeight = scaled.height
            val out = ByteArrayOutputStream()
            scaled.compress(Bitmap.CompressFormat.JPEG, THUMB_QUALITY, out)
            if (scaled !== decoded) scaled.recycle()
            val bytes = out.toByteArray()
            jsonOf(
                "dataUri" to "data:image/jpeg;base64," + android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP),
                "width" to outWidth,
                "height" to outHeight,
                "bytes" to bytes.size,
                "sourceWidth" to bounds.outWidth,
                "sourceHeight" to bounds.outHeight,
                "downsampled" to true,
            )
        } catch (error: SecurityException) {
            failure("permission-required", "Access to that photo was withdrawn.")
        } catch (error: OutOfMemoryError) {
            failure("too-large", "That photo's preview is too large to decode on this phone.")
        } catch (error: Exception) {
            failure("unavailable", "That photo's preview could not be produced.")
        } finally {
            bitmap?.recycle()
        }
    }

    /* ------------------------------------------------------------------ */
    /* Internals                                                           */
    /* ------------------------------------------------------------------ */

    /** The content URI for an id, built from the Images collection — never from a path. */
    private fun contentUriFor(mediaId: Long): Uri =
        ContentUris.withAppendedId(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, mediaId)

    /**
     * The permission gate every public method calls first.
     *
     * Returns a failure object when access is not allowed, or null when the
     * caller may continue. Nothing queries MediaStore before this returns null.
     */
    private fun requireAccess(): JSObject? {
        val sdk = Build.VERSION.SDK_INT
        if (sdk < MIN_SDK) {
            return failure(
                "unavailable",
                "Gallery scanning needs Android 13 or newer. Below that, LMRU only reads photos you pick.",
            )
        }
        val state = permissions.stateOf("READ_MEDIA_IMAGES").getString("state") ?: "unsupported"
        if (state == "granted" || state == "partial") return null
        return when (state) {
            "permanently-denied" -> failure("permission-required", "Gallery access is blocked. Only Android Settings can allow it again.")
            "denied" -> failure("permission-required", "Gallery access has not been granted.")
            "prompt" -> failure("permission-required", "Gallery access has not been requested yet.")
            else -> failure("permission-required", "Gallery access is not available on this device.")
        }
    }

    private fun readItem(cursor: android.database.Cursor): JSObject {
        val id = cursor.getLongOrNull(MediaStore.Images.Media._ID) ?: 0L
        return jsonOf(
            "mediaId" to id,
            "contentUri" to contentUriFor(id).toString(),
            "displayName" to cursor.getStringOrNull(MediaStore.Images.Media.DISPLAY_NAME),
            "mimeType" to cursor.getStringOrNull(MediaStore.Images.Media.MIME_TYPE),
            "width" to cursor.getIntOrNull(MediaStore.Images.Media.WIDTH),
            "height" to cursor.getIntOrNull(MediaStore.Images.Media.HEIGHT),
            "sizeBytes" to cursor.getLongOrNull(MediaStore.Images.Media.SIZE),
            "dateAdded" to cursor.getLongOrNull(MediaStore.Images.Media.DATE_ADDED),
            "dateModified" to cursor.getLongOrNull(MediaStore.Images.Media.DATE_MODIFIED),
            "dateTaken" to cursor.getLongOrNull(MediaStore.Images.Media.DATE_TAKEN),
            "relativePath" to if (Build.VERSION.SDK_INT >= 29) {
                cursor.getStringOrNull(MediaStore.Images.Media.RELATIVE_PATH)
            } else {
                null
            },
            "bucketName" to cursor.getStringOrNull(MediaStore.Images.Media.BUCKET_DISPLAY_NAME),
        )
    }

    private fun sizeOf(uri: Uri): Long? = try {
        resolver.query(uri, arrayOf(MediaStore.Images.Media.SIZE), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) cursor.getLongOrNull(MediaStore.Images.Media.SIZE) else null
        }
    } catch (_: Exception) {
        null
    }

    private fun sampleSize(width: Int, height: Int, target: Int): Int {
        var sample = 1
        var longest = maxOf(width, height)
        while (longest / 2 >= target) {
            longest /= 2
            sample *= 2
        }
        return sample
    }

    private fun scaleToFit(bitmap: Bitmap, target: Int): Bitmap {
        val longest = maxOf(bitmap.width, bitmap.height)
        if (longest <= target) return bitmap
        val ratio = target.toFloat() / longest.toFloat()
        val width = (bitmap.width * ratio).toInt().coerceAtLeast(1)
        val height = (bitmap.height * ratio).toInt().coerceAtLeast(1)
        return Bitmap.createScaledBitmap(bitmap, width, height, true)
    }

    /** Cursor helpers kept here so a null column can never throw or invent a value. */
    private fun android.database.Cursor.getLongOrNull(column: String): Long? {
        val index = getColumnIndex(column)
        if (index < 0 || isNull(index)) return null
        return try { getLong(index) } catch (_: Exception) { null }
    }

    private fun android.database.Cursor.getIntOrNull(column: String): Int? {
        val index = getColumnIndex(column)
        if (index < 0 || isNull(index)) return null
        return try { getInt(index) } catch (_: Exception) { null }
    }

    private fun android.database.Cursor.getStringOrNull(column: String): String? {
        val index = getColumnIndex(column)
        if (index < 0 || isNull(index)) return null
        return try { getString(index) } catch (_: Exception) { null }
    }

    private fun parseCursor(cursor: String): Pair<Long, Long>? {
        val parts = cursor.split(":")
        if (parts.size != 2) return null
        val dateAdded = parts[0].toLongOrNull() ?: return null
        val id = parts[1].toLongOrNull() ?: return null
        if (dateAdded < 0 || id < 0) return null
        return dateAdded to id
    }

    private fun failure(code: String, message: String): JSObject = jsonOf(
        "failed" to true,
        "code" to code,
        "message" to message,
    )

    companion object {
        /** Scoped media permissions start at Android 13. */
        const val MIN_SDK = 33
        const val PARTIAL_SDK = 34
        const val DEFAULT_PAGE_SIZE = 50
        const val MAX_PAGE_SIZE = 200
        const val MAX_IMAGE_BYTES = 12 * 1024 * 1024
        private const val THUMB_MIN = 64
        private const val THUMB_MAX = 512
        private const val THUMB_QUALITY = 80

        private val PROJECTION = arrayOf(
            MediaStore.Images.Media._ID,
            MediaStore.Images.Media.DISPLAY_NAME,
            MediaStore.Images.Media.MIME_TYPE,
            MediaStore.Images.Media.WIDTH,
            MediaStore.Images.Media.HEIGHT,
            MediaStore.Images.Media.SIZE,
            MediaStore.Images.Media.DATE_ADDED,
            MediaStore.Images.Media.DATE_MODIFIED,
            MediaStore.Images.Media.DATE_TAKEN,
            MediaStore.Images.Media.RELATIVE_PATH,
            MediaStore.Images.Media.BUCKET_DISPLAY_NAME,
        )
    }
}
