package dev.phoneboard.panel

import org.json.JSONException
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit

internal fun retrySeconds(reason: String, previous: Int): Int = when (reason) {
    "network" -> (previous * 2).coerceIn(1, 30)
    else -> 0
}

internal fun failureReason(error: Exception): String = when {
    error is JSONException -> "incompatible"
    generateSequence<Throwable>(error) { it.cause }.any {
        it.message?.let { text -> "ENOSPC" in text || "No space left" in text } == true
    } -> "space"
    error is DeliveryFailure -> error.reason
    error is java.io.FileNotFoundException || error is java.nio.file.FileSystemException ||
        error is SecurityException -> "storage"
    else -> "network"
}

// A slow HTTPS response must not block WSS telemetry, visibility or commands.
internal class PanelDelivery(
    private val downloads: ScheduledThreadPoolExecutor,
    private val transport: PanelTransport,
    private val copies: PanelCopies,
    private val send: (String) -> Unit,
    private val restoring: (PanelLayout) -> Unit = {},
    private val rollback: (PanelLayout, PanelLayout?) -> Unit = { _, _ -> },
    private val ready: (PanelLayout) -> Unit,
) {
    @Volatile private var target: JSONObject? = null
    @Volatile private var closed = false
    private var reconciled = false
    private var waitingForSpace: JSONObject? = null
    // Only the WSS worker processes visibility and authorizations to present.
    private var committed: PanelLayout? = null
    private var failedPromotion: Long? = null
    private var presenting: Long? = null

    fun present(version: Long) {
        presenting = version
        if (failedPromotion == version) failedPromotion = null
    }

    fun visible(layout: PanelLayout, request: String) {
        val version = layout.version
        if (closed || failedPromotion == version) return
        if (committed?.version == version && presenting != version) return send(request)
        if (presenting == version) presenting = null
        try {
            storage { copies.promote(layout) }
        } catch (error: Exception) {
            failedPromotion = version
            rollback(layout, committed)
            send("""{"type":"failed","version":$version,"reason":"${failureReason(error)}","retry":0}""")
            return
        }
        committed = layout
        send(JSONObject(request).put("committed", true).toString())
        if (!closed) downloads.execute { copies.collect(transport.resources) }
    }

    fun offer(event: JSONObject) {
        if (closed) return
        val version = event.optLong("version")
        if (event.optBoolean("returning")) {
            if (version.isLive || version.olderThan(committed?.version ?: 0L)) return
        } else if (version.olderThan(target?.optLong("version") ?: 1L)) return
        target = event
        downloads.execute { receive(event, 0) }
    }

    fun discard(version: Long) {
        val wanted = target?.optLong("version") ?: return
        if (closed || version == wanted || wanted.olderThan(version)) return
        downloads.execute {
            if (closed || !copies.discard(version)) return@execute
            // A fast space check may have run before WebView cancelled its
            // pending layout. Re-evaluate only after releasing that reference.
            waitingForSpace?.takeIf { it === target }?.let { receive(it, 0) }
        }
    }

    fun close() {
        closed = true
        copies.disconnected()
    }

    private fun receive(event: JSONObject, previous: Int) {
        fun current() = !closed && target === event
        if (!current()) return
        waitingForSpace = null
        val version = event.getLong("version")
        try {
            if (!reconciled) {
                val working = try { transport.previous(copies, version) } catch (_: IOException) { null }
                if (!current()) return
                reconciled = true
                if (working != null) {
                    restoring(working.layout)
                    resume(working.layout.version, working.sha256)
                }
            }
            val result = transport.fetchLayout(event, copies) {
                if (!current()) throw IOException("Superseded")
                send(it.toString())
            }
            if (!current()) return
            val layout = result.layout ?: throw DeliveryFailure(if (result.code == 426) "incompatible" else "network")
            ready(layout)
            if (result.applied && !event.optBoolean("returning")) resume(version, event.getString("sha256"))
            else send("""{"type":"saved","version":$version}""")
        } catch (error: Exception) {
            if (!current()) return
            val reason = failureReason(error)
            if (reason == "space") waitingForSpace = event
            val retry = retrySeconds(reason, previous)
            send("""{"type":"failed","version":$version,"reason":"$reason","retry":$retry}""")
            if (retry > 0) downloads.schedule({ receive(event, retry) }, retry.toLong(), TimeUnit.SECONDS)
        }
    }

    private fun resume(version: Long, hash: String) {
        send("""{"type":"resume","version":$version,"sha256":"$hash"}""")
    }
}
