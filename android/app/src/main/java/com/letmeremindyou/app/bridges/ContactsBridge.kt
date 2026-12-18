package com.letmeremindyou.app.bridges

import android.Manifest
import android.content.ContentResolver
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.ContactsContract
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import org.json.JSONArray

/**
 * Read-only access to the Android contacts provider.
 *
 * Three rules, and they are structural rather than stylistic:
 *
 *   1. **Read only.** The only URIs used are the three `CONTENT_URI` readers
 *      (`Contacts`, `Phone`, `Email`). No `insert`, `update`, `delete` or
 *      `applyBatch` call exists in this file, so nothing can modify a phone
 *      contact even by mistake. `WRITE_CONTACTS` is not in the manifest.
 *   2. **Nothing is logged.** Contact names, numbers and addresses never reach
 *      `Log`, an exception message or a capability string. Failures are reported
 *      as codes (`permissionDenied`, `providerUnavailable`, …).
 *   3. **Paged, never dumped.** `page()` returns at most what was asked for,
 *      ordered by `_ID`, with a cursor the caller passes back. The app asks for
 *      the next page only when the user acts.
 *
 * The provider is the source of truth; LMRU's copy lives in its own database and
 * can be deleted without touching the phone book.
 */
class ContactsBridge(private val context: Context) {

    private val resolver: ContentResolver = context.contentResolver

    /** True when the device actually has a contacts provider to talk to. */
    private fun providerAvailable(): Boolean = try {
        val client = resolver.acquireContentProviderClient(ContactsContract.AUTHORITY_URI)
        if (client == null) {
            false
        } else {
            client.close()
            true
        }
    } catch (_: Exception) {
        false
    }

    private fun hasPermission(): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.READ_CONTACTS) ==
            PackageManager.PERMISSION_GRANTED

    fun capability(): JSObject {
        val permission = when {
            hasPermission() -> "granted"
            else -> "denied"
        }
        val notes = mutableListOf(
            "Contacts are read through Android's contacts provider, read-only. This app cannot edit or delete a contact.",
            "Only the contacts you pick are stored, and they are stored on this device.",
            "Nothing from the address book is uploaded, and contact details are never written to a log.",
        )
        return JSObject().apply {
            put("available", providerAvailable())
            put("permission", permission)
            put("canRead", providerAvailable() && hasPermission())
            put("paged", true)
            put("pageSizeMax", MAX_PAGE)
            put("notes", JSONArray(notes))
        }
    }

    /**
     * One page of contacts, ordered by id.
     *
     * `afterId` is the cursor: 0 for the first page. `query` filters by display
     * name (the provider's own case-insensitive match) and never by a phone
     * number, so a search box cannot become a way to enumerate numbers.
     */
    fun page(afterId: Long, limit: Int, query: String?): JSObject {
        if (!hasPermission()) return failure("permissionDenied")
        if (!providerAvailable()) return failure("providerUnavailable")

        val size = limit.coerceIn(1, MAX_PAGE)
        val projection = arrayOf(
            ContactsContract.Contacts._ID,
            ContactsContract.Contacts.DISPLAY_NAME_PRIMARY,
            ContactsContract.Contacts.HAS_PHONE_NUMBER,
            ContactsContract.Contacts.CONTACT_LAST_UPDATED_TIMESTAMP,
        )

        val selectionParts = mutableListOf("${ContactsContract.Contacts._ID} > ?")
        val args = mutableListOf(afterId.toString())
        if (!query.isNullOrBlank()) {
            selectionParts.add("${ContactsContract.Contacts.DISPLAY_NAME_PRIMARY} LIKE ?")
            args.add("%${query.trim().replace("%", "")}%")
        }
        val selection = selectionParts.joinToString(" AND ")

        val rows = JSONArray()
        var lastId = afterId
        var scanned = 0
        try {
            resolver.query(
                ContactsContract.Contacts.CONTENT_URI,
                projection,
                selection,
                args.toTypedArray(),
                "${ContactsContract.Contacts._ID} ASC",
            )?.use { cursor ->
                val idIndex = cursor.getColumnIndexOrThrow(ContactsContract.Contacts._ID)
                val nameIndex = cursor.getColumnIndexOrThrow(ContactsContract.Contacts.DISPLAY_NAME_PRIMARY)
                val phoneIndex = cursor.getColumnIndexOrThrow(ContactsContract.Contacts.HAS_PHONE_NUMBER)
                val updatedIndex = cursor.getColumnIndex(ContactsContract.Contacts.CONTACT_LAST_UPDATED_TIMESTAMP)

                while (cursor.moveToNext() && rows.length() < size) {
                    scanned += 1
                    val id = cursor.getLong(idIndex)
                    lastId = id
                    val name = cursor.getString(nameIndex)?.trim().orEmpty()
                    val hasPhone = cursor.getInt(phoneIndex) > 0
                    val updated = if (updatedIndex >= 0 && !cursor.isNull(updatedIndex)) cursor.getLong(updatedIndex) else 0L

                    val phones = if (hasPhone) phonesFor(id) else emptyList()
                    val emails = emailsFor(id)
                    // A row with no name, no number and no address carries nothing
                    // to import, so it is skipped instead of becoming an empty record.
                    if (name.isEmpty() && phones.isEmpty() && emails.isEmpty()) continue

                    rows.put(
                        JSObject().apply {
                            put("id", id.toString())
                            put("name", name)
                            put("phones", JSONArray(phones))
                            put("emails", JSONArray(emails))
                            put("providerUpdatedAt", if (updated > 0) IsoTime.fromMillis(updated) else null)
                        },
                    )
                }
            }
        } catch (_: SecurityException) {
            return failure("permissionDenied")
        } catch (_: Exception) {
            return failure("readFailed")
        }

        val hasMore = rows.length() == size
        return JSObject().apply {
            put("ok", true)
            put("contacts", rows)
            put("nextCursor", lastId)
            put("hasMore", hasMore)
            put("scanned", scanned)
        }
    }

    /** How many contacts the provider holds. Requires permission; read-only. */
    fun count(): JSObject {
        if (!hasPermission()) return failure("permissionDenied")
        return try {
            var total = 0
            resolver.query(
                ContactsContract.Contacts.CONTENT_URI,
                arrayOf(ContactsContract.Contacts._ID),
                null,
                null,
                null,
            )?.use { cursor -> total = cursor.count }
            JSObject().apply {
                put("ok", true)
                put("count", total)
            }
        } catch (_: SecurityException) {
            failure("permissionDenied")
        } catch (_: Exception) {
            failure("readFailed")
        }
    }

    private fun phonesFor(contactId: Long): List<JSObject> = readDetail(
        ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
        ContactsContract.CommonDataKinds.Phone.CONTACT_ID,
        ContactsContract.CommonDataKinds.Phone.NUMBER,
        ContactsContract.CommonDataKinds.Phone.TYPE,
        ContactsContract.CommonDataKinds.Phone.LABEL,
        contactId,
    )

    private fun emailsFor(contactId: Long): List<JSObject> = readDetail(
        ContactsContract.CommonDataKinds.Email.CONTENT_URI,
        ContactsContract.CommonDataKinds.Email.CONTACT_ID,
        ContactsContract.CommonDataKinds.Email.ADDRESS,
        ContactsContract.CommonDataKinds.Email.TYPE,
        ContactsContract.CommonDataKinds.Email.LABEL,
        contactId,
    )

    /**
     * Phone numbers and addresses for one contact.
     *
     * Duplicates are dropped here (the same number stored twice by two accounts),
     * because a person seeing "+91 …" twice in the import preview has no way to
     * tell which one the app will use.
     */
    private fun readDetail(
        uri: Uri,
        idColumn: String,
        valueColumn: String,
        typeColumn: String,
        labelColumn: String,
        contactId: Long,
    ): List<JSObject> {
        val seen = mutableSetOf<String>()
        val rows = mutableListOf<JSObject>()
        try {
            resolver.query(
                uri,
                arrayOf(valueColumn, typeColumn, labelColumn),
                "$idColumn = ?",
                arrayOf(contactId.toString()),
                null,
            )?.use { cursor ->
                val valueIndex = cursor.getColumnIndexOrThrow(valueColumn)
                val typeIndex = cursor.getColumnIndex(typeColumn)
                val labelIndex = cursor.getColumnIndex(labelColumn)
                while (cursor.moveToNext()) {
                    val value = cursor.getString(valueIndex)?.trim().orEmpty()
                    if (value.isEmpty()) continue
                    val key = value.lowercase()
                    if (!seen.add(key)) continue
                    rows.add(
                        JSObject().apply {
                            put("value", value)
                            put("type", if (typeIndex >= 0) cursor.getInt(typeIndex) else 0)
                            put("label", if (labelIndex >= 0) cursor.getString(labelIndex) ?: "" else "")
                        },
                    )
                }
            }
        } catch (_: Exception) {
            // A provider that refuses one detail row must not fail the page.
        }
        return rows
    }

    private fun failure(code: String): JSObject = JSObject().apply {
        put("ok", false)
        put("code", code)
        put("message", when (code) {
            "permissionDenied" -> "Contacts permission is not granted."
            "providerUnavailable" -> "This device has no contacts provider to read."
            else -> "The contacts provider could not be read."
        })
    }

    companion object {
        const val MAX_PAGE = 200
    }
}
