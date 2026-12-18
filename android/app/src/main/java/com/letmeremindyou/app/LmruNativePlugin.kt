package com.letmeremindyou.app

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import com.letmeremindyou.app.bridges.AudioCaptureBridge
import com.letmeremindyou.app.bridges.AudioDecodeBridge
import com.letmeremindyou.app.bridges.AudioDecodeException
import com.letmeremindyou.app.bridges.TranscriptionBridge
import com.letmeremindyou.app.bridges.TranscriptionException
import com.letmeremindyou.app.bridges.BackgroundTaskBridge
import com.letmeremindyou.app.bridges.CalendarBridge
import com.letmeremindyou.app.bridges.ContactsBridge
import com.letmeremindyou.app.bridges.DeviceInfoBridge
import com.letmeremindyou.app.bridges.DocumentBridge
import com.letmeremindyou.app.bridges.DocumentBytesBridge
import com.letmeremindyou.app.bridges.DocumentReadException
import com.letmeremindyou.app.bridges.OcrBridge
import com.letmeremindyou.app.bridges.OcrException
import com.letmeremindyou.app.bridges.GalleryBridge
import com.letmeremindyou.app.bridges.MediaBridge
import com.letmeremindyou.app.bridges.NotificationBridge
import com.letmeremindyou.app.bridges.PermissionBridge
import com.letmeremindyou.app.bridges.SecureStorageBridge
import com.letmeremindyou.app.bridges.VaultKeyBridge
import com.letmeremindyou.app.bridges.SpeechBridge
import com.letmeremindyou.app.bridges.fail
import com.letmeremindyou.app.bridges.jsonOf
import com.letmeremindyou.app.receivers.NotificationActionReceiver
import com.letmeremindyou.app.work.WorkBridge
import org.json.JSONArray
import android.util.Base64

/**
 * The one native plugin in LMRU.
 *
 * Every method name here is the exact string the TypeScript bridge calls
 * (one module per feature under `src/services/native`). One file, so the whole native surface is
 * reviewable in a single screen and a missing method is obvious.
 *
 * Rules this class keeps:
 *   • No method decides for the user: pickers come from a tap, permissions are
 *     requested only from `requestPermission`/`requestAudioPermission`, and the
 *     microphone only opens inside `startAudioRecording`.
 *   • No method returns data the app did not ask for, and none returns an id.
 *   • `bridgeInfo` exists so the web layer can prove the plugin is registered
 *     before it claims any native capability is active.
 */
@CapacitorPlugin(
    name = "LmruNative",
    permissions = [
        Permission(alias = "mediaImages", strings = [Manifest.permission.READ_MEDIA_IMAGES]),
        Permission(
            alias = "mediaImagesSelected",
            strings = [Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED],
        ),
        Permission(alias = "mediaVideo", strings = [Manifest.permission.READ_MEDIA_VIDEO]),
        Permission(alias = "mediaAudio", strings = [Manifest.permission.READ_MEDIA_AUDIO]),
        Permission(alias = "contacts", strings = [Manifest.permission.READ_CONTACTS]),
        Permission(alias = "calendar", strings = [Manifest.permission.READ_CALENDAR]),
        Permission(alias = "microphone", strings = [Manifest.permission.RECORD_AUDIO]),
        Permission(alias = "notifications", strings = [Manifest.permission.POST_NOTIFICATIONS]),
    ],
)
class LmruNativePlugin : Plugin() {

    private lateinit var deviceInfo: DeviceInfoBridge
    private lateinit var permissions: PermissionBridge
    private lateinit var media: MediaBridge
    /** P27: MediaStore discovery. The only place a whole library is queried. */
    private lateinit var gallery: GalleryBridge
    private lateinit var documents: DocumentBridge
    private lateinit var documentBytes: DocumentBytesBridge
    private lateinit var ocr: OcrBridge
    private lateinit var notifications: NotificationBridge
    private lateinit var background: BackgroundTaskBridge
    private lateinit var audio: AudioCaptureBridge
    private lateinit var audioDecode: AudioDecodeBridge
    private lateinit var transcription: TranscriptionBridge
    private lateinit var speech: SpeechBridge
    private lateinit var secure: SecureStorageBridge
    /** v2.0: Keystore aliases, key wrapping and BiometricPrompt. */
    private lateinit var vault: VaultKeyBridge
    private lateinit var contacts: ContactsBridge
    private lateinit var calendar: CalendarBridge
    private lateinit var work: WorkBridge

    /**
     * File reads and recognition run here, never on the thread that drew the
     * screen: a 3 MB base64 decode or a 30-second ML Kit call must not block it.
     */
    private val ocrWorker = java.util.concurrent.Executors.newSingleThreadExecutor()

    /**
     * Decoding and recognition are long jobs. They run one at a time on their own
     * thread so a 40-minute decode cannot starve the OCR worker or the bridge.
     */
    private val audioWorker = java.util.concurrent.Executors.newSingleThreadExecutor()

    /** Which permission names a pending request covers, keyed by call id. */
    private val pendingPermissionNames = mutableMapOf<String, List<String>>()

    override fun load() {
        val context = context
        deviceInfo = DeviceInfoBridge(context)
        permissions = PermissionBridge(context)
        media = MediaBridge(context.contentResolver)
        gallery = GalleryBridge(context, permissions)
        documents = DocumentBridge(context.contentResolver)
        documentBytes = DocumentBytesBridge(context.contentResolver)
        ocr = OcrBridge(context)
        notifications = NotificationBridge(context)
        background = BackgroundTaskBridge(context)
        audio = AudioCaptureBridge(context)
        audioDecode = AudioDecodeBridge(context, context.contentResolver)
        transcription = TranscriptionBridge(context)
        secure = SecureStorageBridge(context)
        vault = VaultKeyBridge(context)
        contacts = ContactsBridge(context)
        calendar = CalendarBridge(context)
        work = WorkBridge(context)
        speech = SpeechBridge(context) { payload ->
            // Recognition events are delivered as a plugin event; the TS layer
            // subscribes with addListener('speech', …).
            notifyListeners("speech", payload)
        }
        notifications.ensureChannel()
    }

    override fun handleOnDestroy() {
        // The recogniser holds a native model; it is closed with the plugin.
        ocr.release()
        transcription.release()
        speech.release()
    }

    /* ---------------- 0. registration probe ---------------- */

    @PluginMethod
    fun bridgeInfo(call: PluginCall) {
        call.resolve(
            jsonOf(
                "pluginVersion" to "1.0.0",
                "platform" to "android",
                "appId" to context.packageName,
                "sdkInt" to Build.VERSION.SDK_INT,
                "methods" to JSONArray(METHODS),
            ),
        )
    }

    /* ---------------- 1. device ---------------- */

    @PluginMethod
    fun deviceInfo(call: PluginCall) {
        call.resolve(deviceInfo.snapshot())
    }

    /* ---------------- 2. permissions ---------------- */

    @PluginMethod
    fun permissionState(call: PluginCall) {
        val names = namesFrom(call)
        call.resolve(permissions.stateJson(names))
    }

    @PluginMethod
    fun requestPermission(call: PluginCall) {
        val names = namesFrom(call)
        val aliases = permissions.requestableAliases(names)
        pendingPermissionNames[call.callbackId] = names
        permissions.markAsked(names)

        if (aliases.isEmpty()) {
            // Nothing can be asked on this Android version. Report what the OS
            // actually says (mostly `unsupported`), rather than pretending a
            // dialog appeared.
            call.resolve(permissions.stateJson(names))
            return
        }
        requestPermissionForAliases(aliases, call, "permissionsCallback")
    }

    @PermissionCallback
    private fun permissionsCallback(call: PluginCall) {
        val names = pendingPermissionNames.remove(call.callbackId) ?: namesFrom(call)
        call.resolve(permissions.stateJson(names))
    }

    @PluginMethod
    fun canOpenAppSettings(call: PluginCall) {
        call.resolve(jsonOf("value" to true))
    }

    @PluginMethod
    fun openAppSettings(call: PluginCall) {
        try {
            val intent = Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.fromParts("package", context.packageName, null),
            ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
            call.resolve(jsonOf("opened" to true))
        } catch (error: Exception) {
            call.reject("The system settings screen could not be opened.", "unavailable")
        }
    }

    /* ---------------- 3. media ---------------- */

    @PluginMethod
    fun pickMedia(call: PluginCall) {
        val kind = call.getString("kind") ?: "images"
        val multiple = call.getBoolean("multiple", false) ?: false
        pickMediaRequest = MediaBridge.Request(media.intentFor(kind, multiple).intent, multiple)
        startActivityForResult(call, pickMediaRequest!!.intent, "mediaPicked")
    }

    @ActivityCallback
    private fun mediaPicked(call: PluginCall?, result: androidx.activity.result.ActivityResult) {
        val pending = pickMediaRequest
        pickMediaRequest = null
        if (call == null) return
        val items = media.itemsFrom(result.resultCode, result.data)
        if (items.length() == 0) {
            call.reject("No item was chosen.", "cancelled")
            return
        }
        call.resolve(jsonOf("items" to items))
    }


    /* ---------------- 3b. gallery discovery (P27) ---------------- */

    /**
     * Seven methods, all behind the same permission gate inside GalleryBridge.
     *
     * None of them can be called before READ_MEDIA_IMAGES (or the Android 14
     * subset grant) is held: the bridge refuses with `permission-required`
     * instead of querying. A failure arrives as a rejected call with a code, so
     * the TypeScript layer can tell "no permission" from "no photos".
     */

    @PluginMethod
    fun galleryCapability(call: PluginCall) {
        respond(call) { gallery.capability() }
    }

    @PluginMethod
    fun galleryPermissionState(call: PluginCall) {
        respond(call) { gallery.permissionState() }
    }

    @PluginMethod
    fun galleryCount(call: PluginCall) {
        respond(call) { gallery.count() }
    }

    @PluginMethod
    fun galleryQueryPage(call: PluginCall) {
        val cursor = call.getString("cursor")
        val limit = call.getInt("limit", GalleryBridge.DEFAULT_PAGE_SIZE) ?: GalleryBridge.DEFAULT_PAGE_SIZE
        respond(call) { gallery.queryPage(cursor, limit) }
    }

    @PluginMethod
    fun galleryGetItem(call: PluginCall) {
        val id = call.getString("mediaId")?.toLongOrNull() ?: return call.fail("invalid-argument", "That photo reference is not valid.")
        respond(call) { gallery.getItem(id) }
    }

    @PluginMethod
    fun galleryOpenThumbnail(call: PluginCall) {
        val id = call.getString("mediaId")?.toLongOrNull() ?: return call.fail("invalid-argument", "That photo reference is not valid.")
        val maxPx = call.getInt("maxPx", 320) ?: 320
        respond(call) { gallery.openThumbnail(id, maxPx) }
    }

    @PluginMethod
    fun galleryReadBytes(call: PluginCall) {
        val id = call.getString("mediaId")?.toLongOrNull() ?: return call.fail("invalid-argument", "That photo reference is not valid.")
        respond(call) { gallery.readBytes(id) }
    }

    /**
     * One shape for every gallery answer.
     *
     * A bridge failure inside GalleryBridge is an object with `failed: true` and
     * a code; it becomes a real rejection here so the JS wrapper can surface the
     * code without inventing a success. Anything thrown becomes `unavailable`
     * with a message that contains no path, id or exception text.
     */
    private fun respond(call: PluginCall, produce: () -> JSObject) {
        val result = try {
            produce()
        } catch (error: Exception) {
            return call.fail("unavailable", "The gallery bridge could not complete that request.")
        }
        if (result.optBoolean("failed", false)) {
            call.reject(result.optString("message"), result.optString("code"))
        } else {
            call.resolve(result)
        }
    }

    /* ---------------- 4. documents ---------------- */

    @PluginMethod
    fun pickDocuments(call: PluginCall) {
        val requested = call.getArray("mimeTypes")
        val mimeTypes: List<String> = if (requested == null) {
            listOf("*/*")
        } else {
            (0 until requested.length()).mapNotNull { index ->
                requested.optString(index)?.takeIf { it.isNotBlank() }
            }
        }
        val multiple = call.getBoolean("multiple", false) ?: false
        val readText = call.getBoolean("readText", true) ?: true
        documentReadText = readText
        startActivityForResult(call, documents.pickIntent(mimeTypes, multiple), "documentsPicked")
    }

    @ActivityCallback
    private fun documentsPicked(call: PluginCall?, result: androidx.activity.result.ActivityResult) {
        if (call == null) return
        val items = documents.itemsFrom(result.resultCode, result.data, documentReadText)
        documentReadText = true
        if (items.length() == 0) {
            call.reject("No document was chosen.", "cancelled")
            return
        }
        call.resolve(jsonOf("items" to items))
    }

    @PluginMethod
    fun pickFolder(call: PluginCall) {
        startActivityForResult(call, documents.folderIntent(), "folderPicked")
    }

    @ActivityCallback
    private fun folderPicked(call: PluginCall?, result: androidx.activity.result.ActivityResult) {
        if (call == null) return
        val folder = documents.folderFrom(result.resultCode, result.data)
        if (folder == null) {
            call.reject("No folder was chosen.", "cancelled")
            return
        }
        call.resolve(folder)
    }

    /* ---------------- v1.7: real bytes of a picked file ---------------- */

    @PluginMethod
    fun documentInfo(call: PluginCall) {
        val uri = call.getString("uri")
        if (uri.isNullOrBlank()) {
            call.fail("invalidUri", "No file was specified.")
            return
        }
        ocrWorker.execute {
            try {
                val info = documentBytes.info(uri)
                call.resolve(
                    jsonOf(
                        "displayName" to info.displayName,
                        "mimeType" to info.mimeType,
                        // -1 means "the provider did not report a size".
                        "sizeBytes" to (info.sizeBytes ?: -1L),
                        "readable" to info.readable,
                    ),
                )
            } catch (error: DocumentReadException) {
                call.fail(error.code, error.message ?: "That file could not be inspected.")
            } catch (error: Exception) {
                call.fail("readFailed", "That file could not be inspected.")
            }
        }
    }

    @PluginMethod
    fun readDocumentBytes(call: PluginCall) {
        val uri = call.getString("uri")
        if (uri.isNullOrBlank()) {
            call.fail("invalidUri", "No file was specified.")
            return
        }
        val requested = call.getDouble("maxBytes")?.toLong() ?: DocumentBytesBridge.MAX_DOCUMENT_BYTES
        val maxBytes = requested.coerceAtMost(DocumentBytesBridge.MAX_DOCUMENT_BYTES)
        ocrWorker.execute {
            try {
                val chunk = documentBytes.readAll(uri, maxBytes)
                call.resolve(chunkJson(chunk))
            } catch (error: DocumentReadException) {
                call.fail(error.code, error.message ?: "That file could not be read.")
            } catch (error: Exception) {
                call.fail("readFailed", "That file could not be read.")
            }
        }
    }

    @PluginMethod
    fun readDocumentChunk(call: PluginCall) {
        val uri = call.getString("uri")
        if (uri.isNullOrBlank()) {
            call.fail("invalidUri", "No file was specified.")
            return
        }
        val offset = call.getDouble("offset")?.toLong() ?: 0L
        val length = call.getInt("length") ?: DocumentBytesBridge.MAX_CHUNK_BYTES
        ocrWorker.execute {
            try {
                call.resolve(chunkJson(documentBytes.readChunk(uri, offset, length)))
            } catch (error: DocumentReadException) {
                call.fail(error.code, error.message ?: "That file could not be read.")
            } catch (error: Exception) {
                call.fail("readFailed", "That file could not be read.")
            }
        }
    }

    private fun chunkJson(chunk: DocumentBytesBridge.Chunk): JSObject = jsonOf(
        "base64" to chunk.base64,
        "offset" to chunk.offset,
        "eof" to chunk.eof,
        "displayName" to chunk.displayName,
        "mimeType" to chunk.mimeType,
        "sizeBytes" to (chunk.sizeBytes ?: -1L),
    )

    /* ---------------- v1.7: on-device text recognition ---------------- */

    @PluginMethod
    fun ocrCapability(call: PluginCall) {
        ocrWorker.execute {
            try {
                call.resolve(ocr.capability())
            } catch (error: Exception) {
                // Not an error state: the answer is simply "no OCR here".
                call.resolve(
                    jsonOf(
                        "available" to false,
                        "engine" to "none",
                        "bundled" to false,
                        "onDeviceOnly" to true,
                        "languages" to org.json.JSONArray(),
                        "pdfPages" to false,
                        "notes" to org.json.JSONArray().put("The recogniser could not be loaded in this build."),
                        "reason" to "On-device text recognition is not available in this build.",
                    ),
                )
            }
        }
    }

    @PluginMethod
    fun recognizeTextImage(call: PluginCall) {
        val base64 = call.getString("base64")
        if (base64.isNullOrBlank()) {
            call.fail("failed", "There is no image to read.")
            return
        }
        val mimeType = call.getString("mimeType") ?: "image/*"
        ocrWorker.execute {
            try {
                call.resolve(ocr.recognizeImage(base64, mimeType))
            } catch (error: OcrException) {
                call.fail(error.code, error.message ?: "That picture could not be recognised.")
            } catch (error: Exception) {
                call.fail("failed", "That picture could not be recognised.")
            }
        }
    }

    @PluginMethod
    fun ocrPdfPages(call: PluginCall) {
        val base64 = call.getString("base64")
        if (base64.isNullOrBlank()) {
            call.fail("failed", "There is no document to read.")
            return
        }
        val pagesArray = call.getArray("pages")
        val pages = if (pagesArray == null) {
            IntArray(0)
        } else {
            IntArray(pagesArray.length()) { index -> pagesArray.optInt(index, 0) }
        }
        ocrWorker.execute {
            try {
                call.resolve(ocr.recognizePdfPages(base64, pages))
            } catch (error: OcrException) {
                call.fail(error.code, error.message ?: "Those pages could not be recognised.")
            } catch (error: Exception) {
                call.fail("failed", "Those pages could not be recognised.")
            }
        }
    }


    /* ---------------- v1.8 (Prompt 20): audio decoding ---------------- */

    @PluginMethod
    fun audioDecodeCapability(call: PluginCall) {
        audioWorker.execute {
            try {
                call.resolve(audioDecode.capability())
            } catch (error: Exception) {
                call.fail("unsupported", "Audio decoding is not available in this build.")
            }
        }
    }

    @PluginMethod
    fun audioFileInfo(call: PluginCall) {
        val uri = call.getString("uri")
        val path = call.getString("path")
        if (uri.isNullOrBlank() && path.isNullOrBlank()) {
            call.fail("invalidUri", "No audio file was specified.")
            return
        }
        audioWorker.execute {
            try {
                call.resolve(audioDecode.info(uri, path))
            } catch (error: AudioDecodeException) {
                call.fail(error.code, error.message ?: "That file could not be read as audio.")
            } catch (error: Exception) {
                call.fail("failed", "That file could not be read as audio.")
            }
        }
    }

    @PluginMethod
    fun decodeAudioToPcm(call: PluginCall) {
        val uri = call.getString("uri")
        val path = call.getString("path")
        if (uri.isNullOrBlank() && path.isNullOrBlank()) {
            call.fail("invalidUri", "No audio file was specified.")
            return
        }
        val maxSeconds = call.getInt("maxSeconds") ?: 0
        audioWorker.execute {
            try {
                call.resolve(audioDecode.decodeToPcm(uri, path, maxSeconds))
            } catch (error: AudioDecodeException) {
                call.fail(error.code, error.message ?: "That file could not be decoded.")
            } catch (error: Exception) {
                call.fail("failed", "That file could not be decoded.")
            }
        }
    }

    /* ---------------- v1.8: offline transcription ---------------- */

    @PluginMethod
    fun transcriptionCapability(call: PluginCall) {
        audioWorker.execute {
            try {
                call.resolve(transcription.capability())
            } catch (error: Exception) {
                // The answer is "no engine here", not a crash.
                call.resolve(
                    jsonOf(
                        "available" to false,
                        "engine" to "none",
                        "onDeviceOnly" to true,
                        "modelReady" to false,
                        "installedLanguages" to org.json.JSONArray(),
                        "availableLanguages" to org.json.JSONArray(),
                        "models" to org.json.JSONArray(),
                        "defaultLanguage" to "en-US",
                        "reportsConfidence" to false,
                        "wordTimings" to false,
                        "notes" to org.json.JSONArray().put("The offline speech engine could not be loaded in this build."),
                        "reason" to "Offline transcription is not available in this build.",
                    ),
                )
            }
        }
    }

    @PluginMethod
    fun installTranscriptionModel(call: PluginCall) {
        val language = call.getString("language")
        if (language.isNullOrBlank()) {
            call.fail("invalidUri", "No language was specified.")
            return
        }
        audioWorker.execute {
            try {
                call.resolve(transcription.installModel(language))
            } catch (error: TranscriptionException) {
                call.fail(error.code, error.message ?: "The model could not be installed.")
            } catch (error: Exception) {
                call.fail("failed", "The model could not be installed.")
            }
        }
    }

    @PluginMethod
    fun transcribePcmChunk(call: PluginCall) {
        val pcmPath = call.getString("pcmPath")
        if (pcmPath.isNullOrBlank()) {
            call.fail("invalidUri", "No decoded audio was specified.")
            return
        }
        val startByte = call.getDouble("startByte")?.toLong() ?: 0L
        val byteLength = call.getInt("byteLength") ?: 0
        val sampleRate = call.getInt("sampleRate") ?: 16_000
        val language = call.getString("language") ?: "en-US"
        audioWorker.execute {
            try {
                call.resolve(transcription.transcribeChunk(pcmPath, startByte, byteLength, sampleRate, language))
            } catch (error: TranscriptionException) {
                call.fail(error.code, error.message ?: "That part of the recording could not be recognised.")
            } catch (error: Exception) {
                call.fail("failed", "That part of the recording could not be recognised.")
            }
        }
    }

    /* ---------------- v1.8: recording controls ---------------- */

    @PluginMethod
    fun pauseAudioRecording(call: PluginCall) {
        val sessionId = call.getString("sessionId")
        if (sessionId.isNullOrBlank()) {
            call.fail("invalidUri", "No recording was specified.")
            return
        }
        val status = audio.pause(sessionId)
        if (status == null) {
            call.fail("unsupported", "This recording cannot be paused on this device.")
            return
        }
        call.resolve(status)
    }

    @PluginMethod
    fun resumeAudioRecording(call: PluginCall) {
        val sessionId = call.getString("sessionId")
        if (sessionId.isNullOrBlank()) {
            call.fail("invalidUri", "No recording was specified.")
            return
        }
        val status = audio.resume(sessionId)
        if (status == null) {
            call.fail("unsupported", "This recording cannot be resumed on this device.")
            return
        }
        call.resolve(status)
    }

    @PluginMethod
    fun audioRecordingStatus(call: PluginCall) {
        val sessionId = call.getString("sessionId")
        if (sessionId.isNullOrBlank()) {
            call.fail("invalidUri", "No recording was specified.")
            return
        }
        val status = audio.statusOf(sessionId)
        if (status == null) {
            call.fail("not-found", "That recording has already ended.")
            return
        }
        call.resolve(status)
    }

    @PluginMethod
    fun releaseUri(call: PluginCall) {
        val uri = call.getString("uri") ?: run {
            call.reject("A uri is required.", "failed")
            return
        }
        val released = documents.release(uri)
        call.resolve(jsonOf("released" to released))
    }

    /* ---------------- 5. notifications ---------------- */

    @PluginMethod
    fun notificationCapability(call: PluginCall) {
        call.resolve(notifications.capability())
    }

    @PluginMethod
    fun requestNotificationPermission(call: PluginCall) {
        if (Build.VERSION.SDK_INT >= 33 &&
            getPermissionState("notifications") != PermissionState.GRANTED
        ) {
            requestPermissionForAlias("notifications", call, "notificationPermissionCallback")
            return
        }
        call.resolve(notifications.capability())
    }

    @PermissionCallback
    private fun notificationPermissionCallback(call: PluginCall) {
        call.resolve(notifications.capability())
    }

    @PluginMethod
    fun postNotification(call: PluginCall) {
        val title = call.getString("title") ?: run {
            call.reject("A title is required.", "failed")
            return
        }
        val body = call.getString("body") ?: ""
        val id = call.getInt("id") ?: (title.hashCode() and 0xFFFF)
        val route = call.getString("route")
        val alarmId = call.getString("alarmId")
        val withActions = call.getBoolean("actions") == true && !alarmId.isNullOrBlank()
        val posted = notifications.post(id, title, body, route, withActions, alarmId)
        if (!posted) {
            call.reject("Notifications are not allowed for this app.", "permission-denied")
            return
        }
        call.resolve(jsonOf("posted" to true))
    }

    @PluginMethod
    fun cancelNotifications(call: PluginCall) {
        notifications.cancelAll()
        call.resolve(jsonOf("cancelled" to true))
    }

    /* ---------------- 6. background ---------------- */

    @PluginMethod
    fun backgroundCapability(call: PluginCall) {
        call.resolve(background.capability())
    }

    @PluginMethod
    fun scheduleBackgroundTask(call: PluginCall) {
        val atIso = call.getString("atIso") ?: run {
            call.reject("A time is required.", "failed")
            return
        }
        val title = call.getString("title") ?: "Reminder"
        val body = call.getString("body") ?: ""
        val requestedId = call.getString("id")
        val id = if (requestedId.isNullOrBlank() || requestedId == "null") background.newId() else requestedId

        val scheduled = background.schedule(id, atIso, title, body)
        if (scheduled == null) {
            call.reject("This device could not schedule that reminder.", "failed")
            return
        }
        call.resolve(scheduled)
    }

    @PluginMethod
    fun cancelBackgroundTask(call: PluginCall) {
        val id = call.getString("id") ?: run {
            call.reject("An id is required.", "failed")
            return
        }
        call.resolve(jsonOf("cancelled" to background.cancel(id)))
    }

    @PluginMethod
    fun cancelAllBackgroundTasks(call: PluginCall) {
        call.resolve(jsonOf("cancelled" to background.cancelAll()))
    }

    @PluginMethod
    fun listBackgroundTasks(call: PluginCall) {
        call.resolve(jsonOf("items" to background.list()))
    }

    /** Re-arm every stored reminder that is still ahead. Idempotent. */
    @PluginMethod
    fun rearmReminders(call: PluginCall) {
        call.resolve(background.rescheduleAll())
    }

    /** Snooze one scheduled reminder by a number of minutes. */
    @PluginMethod
    fun snoozeReminder(call: PluginCall) {
        val id = call.getString("id") ?: run {
            call.reject("An id is required.", "failed")
            return
        }
        val minutes = call.getInt("minutes") ?: 10
        val result = background.snooze(id, minutes)
        if (result == null) {
            call.reject("That reminder is not scheduled on this device.", "not-found")
            return
        }
        call.resolve(result)
    }

    /** The screen a notification tap asked for, handed over once. */
    @PluginMethod
    fun pendingNotificationRoute(call: PluginCall) {
        call.resolve(jsonOf("route" to notifications.takePendingRoute()))
    }

    /** Snooze/Done presses made from a notification while the app was closed. */
    @PluginMethod
    fun takeNotificationActions(call: PluginCall) {
        call.resolve(jsonOf("actions" to NotificationActionReceiver.takeActions(context)))
    }

    /* ---------------- 6b. contacts (read-only) ---------------- */

    @PluginMethod
    fun contactsCapability(call: PluginCall) {
        call.resolve(contacts.capability())
    }

    @PluginMethod
    fun contactsCount(call: PluginCall) {
        call.resolve(contacts.count())
    }

    @PluginMethod
    fun contactsPage(call: PluginCall) {
        val after = call.getString("afterId")?.toLongOrNull() ?: 0L
        val limit = call.getInt("limit") ?: 100
        val query = call.getString("query")
        call.resolve(contacts.page(after, limit, query))
    }

    /* ---------------- 6c. calendar (read-only) ---------------- */

    @PluginMethod
    fun calendarCapability(call: PluginCall) {
        call.resolve(calendar.capability())
    }

    @PluginMethod
    fun calendarList(call: PluginCall) {
        call.resolve(calendar.calendars())
    }

    @PluginMethod
    fun calendarInstances(call: PluginCall) {
        val from = call.getString("fromIso") ?: run {
            call.reject("A start of range is required.", "failed")
            return
        }
        val to = call.getString("toIso") ?: run {
            call.reject("An end of range is required.", "failed")
            return
        }
        val ids = mutableListOf<String>()
        val raw = call.getArray("calendarIds")
        if (raw != null) {
            for (index in 0 until raw.length()) {
                val value = raw.optString(index)
                if (value.isNotBlank()) ids.add(value)
            }
        }
        val limit = call.getInt("limit") ?: CalendarBridge.MAX_INSTANCES
        call.resolve(calendar.instances(from, to, ids, limit))
    }

    @PluginMethod
    fun calendarReminders(call: PluginCall) {
        val eventId = call.getString("eventId") ?: run {
            call.reject("An event id is required.", "failed")
            return
        }
        call.resolve(calendar.reminders(eventId))
    }

    /* ---------------- 6d. background jobs (WorkManager) ---------------- */

    @PluginMethod
    fun workCapability(call: PluginCall) {
        call.resolve(work.capability())
    }

    @PluginMethod
    fun workEnqueue(call: PluginCall) {
        val kind = call.getString("kind") ?: run {
            call.reject("A job kind is required.", "failed")
            return
        }
        val result = work.enqueue(
            kind,
            requiresCharging = call.getBoolean("requiresCharging") == true,
            requiresBatteryNotLow = call.getBoolean("requiresBatteryNotLow") == true,
            delayMinutes = call.getInt("delayMinutes")?.toLong() ?: 0L,
        )
        call.resolve(result)
    }

    @PluginMethod
    fun workCancel(call: PluginCall) {
        val kind = call.getString("kind") ?: run {
            call.reject("A job kind is required.", "failed")
            return
        }
        call.resolve(work.cancel(kind))
    }

    @PluginMethod
    fun workStatus(call: PluginCall) {
        call.resolve(work.status())
    }

    /* ---------------- 7. audio ---------------- */

    @PluginMethod
    fun audioCapability(call: PluginCall) {
        call.resolve(audio.capability())
    }

    @PluginMethod
    fun requestAudioPermission(call: PluginCall) {
        if (audio.hasPermission()) {
            call.resolve(audio.capability())
            return
        }
        requestPermissionForAlias("microphone", call, "audioPermissionCallback")
    }

    @PermissionCallback
    private fun audioPermissionCallback(call: PluginCall) {
        call.resolve(audio.capability())
    }

    @PluginMethod
    fun startAudioRecording(call: PluginCall) {
        if (!audio.hasPermission()) {
            call.reject("The microphone permission is not granted.", "permission-denied")
            return
        }
        val (sessionId, error) = audio.start()
        if (sessionId == null) {
            call.reject(
                if (error == "unsupported") "Recording is not supported on this Android version." else "Recording could not start.",
                if (error == "unsupported") "unsupported" else "failed",
            )
            return
        }
        call.resolve(jsonOf("sessionId" to sessionId))
    }

    @PluginMethod
    fun stopAudioRecording(call: PluginCall) {
        val sessionId = call.getString("sessionId") ?: run {
            call.reject("A session id is required.", "failed")
            return
        }
        val result = audio.stop(sessionId)
        if (result == null) {
            call.reject("That recording could not be finished.", "failed")
            return
        }
        call.resolve(result)
    }

    @PluginMethod
    fun discardAudioRecording(call: PluginCall) {
        val sessionId = call.getString("sessionId") ?: run {
            call.reject("A session id is required.", "failed")
            return
        }
        call.resolve(jsonOf("discarded" to audio.discard(sessionId)))
    }

    @PluginMethod
    fun deleteAudioRecording(call: PluginCall) {
        val filePath = call.getString("filePath") ?: run {
            call.reject("A file path is required.", "failed")
            return
        }
        call.resolve(jsonOf("deleted" to audio.delete(filePath)))
    }

    /* ---------------- 8. speech ---------------- */

    @PluginMethod
    fun speechCapability(call: PluginCall) {
        call.resolve(speech.capability())
    }

    @PluginMethod
    fun startSpeechRecognition(call: PluginCall) {
        if (!audio.hasPermission()) {
            // The recogniser needs the microphone too; asking here would be a
            // prompt from a non-tap path, so the app is told to request first.
            call.reject("The microphone permission is not granted.", "permission-denied")
            return
        }
        val started = speech.start(call.getString("language"))
        if (!started) {
            call.reject("Speech recognition is not available on this device.", "unsupported")
            return
        }
        call.resolve(jsonOf("started" to true))
    }

    @PluginMethod
    fun stopSpeechRecognition(call: PluginCall) {
        call.resolve(jsonOf("stopped" to speech.stop()))
    }

    @PluginMethod
    fun speak(call: PluginCall) {
        val text = call.getString("text") ?: run {
            call.reject("Some text is required.", "failed")
            return
        }
        val rate = call.getFloat("rate") ?: 1.0f
        val spoken = speech.speak(text, rate)
        if (!spoken) {
            call.reject("This device has no text-to-speech engine.", "unsupported")
            return
        }
        call.resolve(jsonOf("spoken" to true))
    }

    @PluginMethod
    fun stopSpeaking(call: PluginCall) {
        call.resolve(jsonOf("stopped" to speech.stopSpeaking()))
    }

    /* ---------------- 9. secure storage ---------------- */

    @PluginMethod
    fun secureCapability(call: PluginCall) {
        call.resolve(secure.capability())
    }

    @PluginMethod
    fun secureGet(call: PluginCall) {
        val key = call.getString("key") ?: run {
            call.reject("A key is required.", "failed")
            return
        }
        call.resolve(jsonOf("value" to secure.get(key)))
    }

    @PluginMethod
    fun secureSet(call: PluginCall) {
        val key = call.getString("key") ?: run {
            call.reject("A key is required.", "failed")
            return
        }
        val value = call.getString("value") ?: ""
        val stored = secure.set(key, value)
        if (!stored) {
            call.reject("The value could not be stored securely.", "failed")
            return
        }
        call.resolve(jsonOf("stored" to true))
    }

    @PluginMethod
    fun secureRemove(call: PluginCall) {
        val key = call.getString("key") ?: run {
            call.reject("A key is required.", "failed")
            return
        }
        call.resolve(jsonOf("removed" to secure.remove(key)))
    }

    @PluginMethod
    fun secureKeys(call: PluginCall) {
        call.resolve(jsonOf("keys" to secure.keys()))
    }

    /* ---------------- 12. vault keys, biometrics and screen security (v2.0) ---- */

    @PluginMethod
    fun vaultCapability(call: PluginCall) {
        call.resolve(vault.capability())
    }

    @PluginMethod
    fun biometricCapability(call: PluginCall) {
        call.resolve(vault.biometricCapability())
    }

    @PluginMethod
    fun vaultWrap(call: PluginCall) {
        val alias = call.getString("alias") ?: "plain"
        val kid = call.getString("kid") ?: ""
        val plaintextB64 = call.getString("plaintextB64") ?: run {
            call.reject("Key material is required.", "failed")
            return
        }
        try {
            val plaintext = Base64.decode(plaintextB64, Base64.NO_WRAP)
            if (plaintext.size != 32) {
                call.reject("A data key must be 32 bytes.", "failed")
                return
            }
            val sealed = vault.wrap(alias, kid, plaintext)
            plaintext.fill(0)
            call.resolve(jsonOf("sealed" to sealed, "alias" to alias))
        } catch (error: Throwable) {
            call.reject("The device key could not wrap the data key: ${error.message}", "failed")
        }
    }

    @PluginMethod
    fun vaultUnwrap(call: PluginCall) {
        val alias = call.getString("alias") ?: "plain"
        val kid = call.getString("kid") ?: ""
        val sealed = call.getString("sealed") ?: run {
            call.reject("The wrapped key is required.", "failed")
            return
        }
        try {
            val plain = vault.unwrap(alias, kid, sealed)
            call.resolve(jsonOf("plaintextB64" to Base64.encodeToString(plain, Base64.NO_WRAP)))
            plain.fill(0)
        } catch (error: Throwable) {
            val invalidated = error is android.security.keystore.KeyPermanentlyInvalidatedException ||
                error.cause is android.security.keystore.KeyPermanentlyInvalidatedException
            call.reject(
                if (invalidated) {
                    "The device key has been invalidated by a biometric or screen-lock change."
                } else {
                    "The device key could not unwrap the vault: ${error.message}"
                },
                if (invalidated) "invalidated" else "failed",
            )
        }
    }

    @PluginMethod
    fun vaultUnwrapBiometric(call: PluginCall) {
        val activity = activity ?: run {
            call.reject("There is no activity to show a prompt in.", "failed")
            return
        }
        val fragmentActivity = activity as? androidx.fragment.app.FragmentActivity ?: run {
            call.reject("The host activity cannot host a BiometricPrompt.", "unsupported")
            return
        }
        val alias = call.getString("alias") ?: "auth"
        val kid = call.getString("kid") ?: ""
        val sealed = call.getString("sealed") ?: run {
            call.reject("The wrapped key is required.", "failed")
            return
        }
        vault.unwrapWithBiometric(
            activity = fragmentActivity,
            call = call,
            aliasKind = alias,
            kid = kid,
            sealed = sealed,
            title = call.getString("title") ?: "Unlock LMRU",
            subtitle = call.getString("subtitle") ?: "",
            allowDeviceCredential = call.getBoolean("allowDeviceCredential", true) ?: true,
        )
    }

    @PluginMethod
    fun vaultDeleteAlias(call: PluginCall) {
        val alias = call.getString("alias") ?: "plain"
        call.resolve(jsonOf("deleted" to vault.deleteAlias(alias)))
    }

    @PluginMethod
    fun secureScreenSet(call: PluginCall) {
        val enabled = call.getBoolean("enabled", false) ?: false
        val host = activity as? MainActivity ?: run {
            call.reject("The native window is not available.", "failed")
            return
        }
        val applied = host.setSecureScreen(enabled)
        call.resolve(jsonOf("enabled" to applied))
    }

    @PluginMethod
    fun secureScreenState(call: PluginCall) {
        val host = activity as? MainActivity
        call.resolve(jsonOf("enabled" to (host?.isSecureScreenEnabled() ?: false)))
    }

    /* ---------------- helpers ---------------- */

    private var pickMediaRequest: MediaBridge.Request? = null
    private var documentReadText: Boolean = true

    private fun namesFrom(call: PluginCall): List<String> {
        val array = call.getArray("permissions")
            ?: return emptyList()
        val names = mutableListOf<String>()
        for (index in 0 until array.length()) {
            val name = array.optString(index)
            if (!name.isNullOrBlank()) names.add(name)
        }
        return names
    }

    companion object {
        /** Kept in sync with the TS contract by `scripts/verify-native-contract.mjs`. */
        val METHODS = listOf(
            "bridgeInfo",
            "deviceInfo",
            "permissionState",
            "requestPermission",
            "canOpenAppSettings",
            "openAppSettings",
            "pickMedia",
            "galleryCapability",
            "galleryPermissionState",
            "galleryCount",
            "galleryQueryPage",
            "galleryGetItem",
            "galleryOpenThumbnail",
            "galleryReadBytes",
            "pickDocuments",
            "pickFolder",
            "releaseUri",
            "documentInfo",
            "readDocumentBytes",
            "readDocumentChunk",
            "ocrCapability",
            "recognizeTextImage",
            "ocrPdfPages",
            "audioDecodeCapability",
            "audioFileInfo",
            "decodeAudioToPcm",
            "transcriptionCapability",
            "installTranscriptionModel",
            "transcribePcmChunk",
            "pauseAudioRecording",
            "resumeAudioRecording",
            "audioRecordingStatus",
            "notificationCapability",
            "requestNotificationPermission",
            "postNotification",
            "cancelNotifications",
            "backgroundCapability",
            "scheduleBackgroundTask",
            "cancelBackgroundTask",
            "cancelAllBackgroundTasks",
            "listBackgroundTasks",
            "rearmReminders",
            "snoozeReminder",
            "pendingNotificationRoute",
            "takeNotificationActions",
            "contactsCapability",
            "contactsCount",
            "contactsPage",
            "calendarCapability",
            "calendarList",
            "calendarInstances",
            "calendarReminders",
            "workCapability",
            "workEnqueue",
            "workCancel",
            "workStatus",
            "audioCapability",
            "requestAudioPermission",
            "startAudioRecording",
            "stopAudioRecording",
            "discardAudioRecording",
            "deleteAudioRecording",
            "speechCapability",
            "startSpeechRecognition",
            "stopSpeechRecognition",
            "speak",
            "stopSpeaking",
            "secureCapability",
            "secureGet",
            "secureSet",
            "secureRemove",
            "secureKeys",
            "vaultCapability",
            "vaultWrap",
            "vaultUnwrap",
            "vaultUnwrapBiometric",
            "vaultDeleteAlias",
            "biometricCapability",
            "secureScreenSet",
            "secureScreenState",
        )
    }
}
