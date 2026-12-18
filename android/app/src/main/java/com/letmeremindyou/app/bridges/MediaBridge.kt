package com.letmeremindyou.app.bridges

import android.app.Activity
import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import org.json.JSONArray

/**
 * User-authorised media access.
 *
 * Android 13+ ships the photo picker, which hands the app exactly the items the
 * user tapped — no library-wide grant, no storage permission. Below 13 the same
 * effect is achieved with `ACTION_GET_CONTENT`, which is also permissionless.
 *
 * Audio has no photo-picker equivalent, so it always goes through
 * `ACTION_GET_CONTENT` with an audio-type filter.
 *
 * Nothing here lists a gallery, opens a MediaStore cursor over the whole device
 * or reads a thumbnail the user did not choose.
 */
class MediaBridge(private val resolver: ContentResolver) {

    data class Request(val intent: Intent, val multiple: Boolean)

    fun intentFor(kind: String, multiple: Boolean): Request {
        val intent = when (kind) {
            "images", "videos" -> {
                val mime = if (kind == "images") "image/*" else "video/*"
                if (Build.VERSION.SDK_INT >= 33) {
                    Intent(MediaStore.ACTION_PICK_IMAGES).apply {
                        type = mime
                        if (multiple) {
                            putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, MAX_PICKS)
                        }
                    }
                } else {
                    Intent(Intent.ACTION_GET_CONTENT).apply {
                        type = mime
                        addCategory(Intent.CATEGORY_OPENABLE)
                        putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple)
                    }
                }
            }
            else -> Intent(Intent.ACTION_GET_CONTENT).apply {
                type = "audio/*"
                addCategory(Intent.CATEGORY_OPENABLE)
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple)
            }
        }
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        return Request(intent, multiple)
    }

    fun itemsFrom(resultCode: Int, data: Intent?): JSONArray {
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
            array.put(UriSupport.item(uri, metadata, persisted))
        }
        return array
    }

    companion object {
        /** The picker's own ceiling for a single selection round. */
        const val MAX_PICKS = 10
    }
}
