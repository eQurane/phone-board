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
    private val ready: (PanelLayout) -> Unit,
) {
    @Volatile private var target: JSONObject? = null
    @Volatile private var closed = false

    fun offer(event: JSONObject) {
        if (closed || event.optLong("version") < (target?.optLong("version") ?: 1L)) return
        target = event
        downloads.execute { receive(event, 0) }
    }

    fun close() { closed = true }

    private fun receive(event: JSONObject, previous: Int) {
        fun current() = !closed && target === event
        if (!current()) return
        val version = event.getLong("version")
        try {
            val result = transport.fetchLayout(event, copies) {
                if (!current()) throw IOException("Superseded")
                send(it.toString())
            }
            if (!current()) return
            val layout = result.layout ?: throw DeliveryFailure(if (result.code == 426) "incompatible" else "network")
            val type = if (result.applied) "resume" else "saved"
            ready(layout)
            send("""{"type":"$type","version":$version}""")
        } catch (error: Exception) {
            if (!current()) return
            val reason = failureReason(error)
            val retry = retrySeconds(reason, previous)
            send("""{"type":"failed","version":$version,"reason":"$reason","retry":$retry}""")
            if (retry > 0) downloads.schedule({ receive(event, retry) }, retry.toLong(), TimeUnit.SECONDS)
        }
    }
}
