package com.letmeremindyou.app.bridges

import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall

/**
 * Small helpers so every bridge answers in the same shape as the TypeScript
 * contracts in `src/services/native/types.ts`.
 *
 * The JS side wraps these in `{ ok, source, data }`. Kotlin never decides
 * whether a call "succeeded" in the abstract — it resolves with the payload, or
 * rejects with a message that becomes a `BridgeError`.
 */

/** Human-safe failure. The message reaches the UI, so it must not leak paths or ids. */
fun PluginCall.fail(code: String, message: String) {
    reject(message, code)
}

fun jsonOf(vararg pairs: Pair<String, Any?>): JSObject {
    val out = JSObject()
    for ((key, value) in pairs) out.put(key, value)
    return out
}

/** Compact, non-identifying summary used by the diagnostics screen. */
fun describeSdk(sdk: Int): String = when {
    sdk >= 35 -> "Android 15+"
    sdk == 34 -> "Android 14"
    sdk == 33 -> "Android 13"
    sdk == 32 -> "Android 12L"
    sdk == 31 -> "Android 12"
    sdk == 30 -> "Android 11"
    sdk == 29 -> "Android 10"
    sdk == 28 -> "Android 9"
    sdk == 27 -> "Android 8.1"
    sdk == 26 -> "Android 8.0"
    sdk >= 23 -> "Android 6.0–7.1"
    else -> "Android $sdk"
}
