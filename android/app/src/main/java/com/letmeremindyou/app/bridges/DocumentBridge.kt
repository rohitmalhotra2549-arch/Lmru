package com.letmeremindyou.app.bridges

import android.app.Activity
import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import org.json.JSONArray
import com.getcapacitor.JSObject

/**
 * Storage Access Framework access for documents and folders.
 *
 *   ACTION_OPEN_DOCUMENT       → one or more files the user chose
 *   ACTION_OPEN_DOCUMENT_TREE  → one folder the user chose
 *
 * Both requests take a persisted read grant, so a saved reference still resolves
 * after a restart. No storage permission is involved and there is no
 * `MANAGE_EXTERNAL_STORAGE` anywhere in this app: the SAF grant *is* the
 * permission, and it only covers what the user selected.
 *
 * No directory enumeration happens here. A folder grant is stored as an opaque
 * URI; deciding what to do with it is a product decision that has not been made
 * yet, so this class does not read its contents.
 */
class DocumentBridge(private val resolver: ContentResolver) {

    fun pickIntent(mimeTypes: List<String>, multiple: Boolean): Intent {
        val cleaned = mimeTypes.filter { it.contains('/') }
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            if (cleaned.size == 1 && cleaned.first() != "*/*") {
                type = cleaned.first()
            } else {
                type = "*/*"
                if (cleaned.isNotEmpty()) {
                    putExtra(Intent.EXTRA_MIME_TYPES, cleaned.toTypedArray())
                }
            }
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple)
            addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION or
                    Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or
                    Intent.FLAG_GRANT_PREFIX_URI_PERMISSION,
            )
        }
        return intent
    }

    fun folderIntent(): Intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
        addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION or
                Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or
                Intent.FLAG_GRANT_PREFIX_URI_PERMISSION,
        )
    }

    fun itemsFrom(resultCode: Int, data: Intent?, readText: Boolean): JSONArray {
        val array = JSONArray()
        if (resultCode != Activity.RESULT_OK || data == null) return array

        val uris = mutableListOf<Uri>()
        data.clipData?.let { clip ->
            for (index in 0 until clip.itemCount) {
                clip.getItemAt(index)?.uri?.let { uris.add(it) }
            }
        }
        data.data?.let { uris.add(it) }

        uris.distinct().forEach { uri ->
            val metadata = UriSupport.metadata(resolver, uri)
            val persisted = UriSupport.persistRead(resolver, uri)
            val (text, truncated) = if (readText) {
                UriSupport.readText(resolver, uri, metadata.mimeType, metadata.displayName)
            } else {
                null to false
            }
            array.put(UriSupport.item(uri, metadata, persisted, text, truncated))
        }
        return array
    }

    fun folderFrom(resultCode: Int, data: Intent?): JSObject? {
        if (resultCode != Activity.RESULT_OK) return null
        val uri = data?.data ?: return null
        val persisted = UriSupport.persistRead(resolver, uri)
        val name = runCatching {
            DocumentsContract.getTreeDocumentId(uri)?.substringAfterLast(':')
        }.getOrNull()?.takeIf { it.isNotBlank() } ?: "Selected folder"
        return jsonOf(
            "uri" to uri.toString(),
            "displayName" to name,
            "persisted" to persisted,
        )
    }

    fun release(uriString: String): Boolean = UriSupport.releaseRead(resolver, uriString)
}
