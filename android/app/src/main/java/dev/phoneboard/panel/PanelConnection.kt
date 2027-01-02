package dev.phoneboard.panel

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit

internal sealed interface PanelStatus {
    data object Searching : PanelStatus
    data object Connecting : PanelStatus
    data class Offline(val detail: String) : PanelStatus
    data class Offer(val code: String, val detail: String? = null) : PanelStatus
    data class AwaitingApproval(val code: String) : PanelStatus
    data class ResetRequired(val detail: String) : PanelStatus
    data object Connected : PanelStatus
}

internal class PanelConnection(private val store: PanelStore, private val listener: Listener, private val supportsLive: Boolean) {
    interface Listener {
        fun afterGesture(action: () -> Unit)
        fun applySettings(values: JSONObject)
        fun behavior(action: String, enable: Boolean)
        fun reportBehavior()
        fun statusChanged(status: PanelStatus)
        fun layoutTarget(version: Long, returning: Boolean)
        fun layoutReceived(layout: PanelLayout)
        fun restoreLayout(previous: PanelLayout?)
        fun metricsReceived(metrics: String)
        fun panelEventReceived(message: String)
    }

    private data class DiscordEvent(val version: Long, val message: String)

    private class EventSession {
        lateinit var delivery: PanelDelivery
        @Volatile var wanted = 0L
        @Volatile var restoring: PanelLayout? = null
        @Volatile var downloaded: PanelLayout? = null
        @Volatile var prepared: PanelLayout? = null
        @Volatile var shown: PanelLayout? = null
        @Volatile var socket: WebSocket? = null
        @Volatile var isOpen = false
        @Volatile var media: String? = null
        @Volatile var discord: DiscordEvent? = null
    }

    private val main = Handler(Looper.getMainLooper())
    private val worker = ScheduledThreadPoolExecutor(1).apply {
        removeOnCancelPolicy = true
    }
    private var status: PanelStatus = PanelStatus.Searching
    private var pairing: Pairing? = null
    private var offer: Pairing? = null
    private val downloads = ScheduledThreadPoolExecutor(1)
    private var approvalDeadline = 0L
    private var retryDelay = 1_000L
    private var scheduled: ScheduledFuture<*>? = null

    @Volatile private var transport: PanelTransport? = null
    @Volatile private var events: EventSession? = null
    @Volatile private var stopped = false

    fun start() = execute {
        pairing = store.loadPairing()
        if (pairing == null) findAgent() else connect()
    }

    fun performAction() = execute {
        when (status) {
            is PanelStatus.Offline -> {
                cancelScheduled()
                retryDelay = 1_000L
                show(PanelStatus.Searching)
                if (pairing == null) findAgent() else connect()
            }
            is PanelStatus.Offer -> requestApproval()
            is PanelStatus.ResetRequired -> {
                store.reset()
                pairing = null
                offer = null
                replaceTransport(null)
                retryDelay = 1_000L
                show(PanelStatus.Searching)
                findAgent()
            }
            else -> Unit
        }
    }

    fun stop() {
        stopped = true
        closeEvents()
        transport?.close()
        downloads.shutdownNow()
        worker.shutdownNow()
        main.removeCallbacksAndMessages(null)
    }

    fun sendPanelRequest(message: String): Boolean {
        val session = events?.takeIf { !stopped && it.isOpen } ?: return false
        withEvents(session) { if (session.isOpen) session.socket?.send(message) }
        return true
    }

    fun sendBridgeRequest(message: JSONObject): Boolean {
        val session = events?.takeIf { !stopped && it.isOpen } ?: return false
        if (message.optString("type") == "endPreview") {
            val version = session.shown?.version ?: return false
            if (!version.isLive || version != message.optLong("version")) return false
            return sendPanelRequest("""{"type":"endPreview","version":$version}""")
        }
        if (message.optString("type") == "discard") {
            val version = message.optLong("version")
            if (version > 0 && version != session.shown?.version) session.delivery.discard(version)
            return true
        }
        val request = PanelMediaProtocol.request(message, supportsDiscord = true) ?: return false
        if (message.optString("type") == "visibility" && message.optBoolean("visible")) {
            return visible(message.getLong("version"), request)
        }
        withEvents(session) { if (session.isOpen) session.socket?.send(request) }
        return true
    }

    fun presenting(layout: PanelLayout): Boolean {
        val session = events?.takeIf { !stopped && it.isOpen } ?: return false
        if (session.shown !== layout && session.prepared !== layout) return false
        store.copies.presenting(layout)
        return true
    }

    fun visible(version: Long, request: String): Boolean {
        val session = events?.takeIf { !stopped && it.isOpen } ?: return false
        if (version.olderThan(session.shown?.version ?: 0L)) return false
        val layout = session.shown?.takeIf { it.version == version }
            ?: store.copies.presented(version) ?: return false
        if (session.shown !== layout) {
            session.shown = layout
            session.discord = null
        }
        withEvents(session) { if (session.isOpen) session.delivery.visible(layout, request) }
        return true
    }

    fun displayedLayout(): PanelLayout? = events?.shown

    fun currentMedia(): String? = events?.takeIf { it.isOpen }?.media

    fun currentDiscord(version: Long): String? =
        events?.takeIf { it.isOpen }?.discord?.takeIf { it.version == version }?.message

    private fun findAgent() {
        try {
            val candidate = Pairing.create(probeLeaf())
            if (stopped) return
            offer = candidate
            replaceTransport(PanelTransport(candidate, store.resources))
            show(PanelStatus.Offer(candidate.verificationCode))
        } catch (_: IOException) {
            reconnect("Подключите телефон к компьютеру по USB и запустите Phone Board Agent.")
        }
    }

    private fun requestApproval() {
        val candidate = offer ?: return
        val client = transport ?: return
        show(PanelStatus.AwaitingApproval(candidate.verificationCode))
        try {
            when (client.requestPairing(android.os.Build.MODEL)) {
                200, 202 -> {
                    approvalDeadline = SystemClock.elapsedRealtime() + 90_000
                    pollApproval()
                }
                409 -> show(PanelStatus.Offer(candidate.verificationCode, "На ПК уже есть привязка или другой запрос. Проверьте раздел «Телефон» в редакторе."))
                else -> show(PanelStatus.Offer(candidate.verificationCode, "Агент отклонил запрос."))
            }
        } catch (exception: IOException) {
            if (!handleChangedCertificate(exception)) {
                show(PanelStatus.Offer(candidate.verificationCode, "Агент недоступен. Проверьте подключение по USB."))
            }
        }
    }

    private fun pollApproval() {
        val candidate = offer ?: return
        val client = transport ?: return
        val remaining = approvalDeadline - SystemClock.elapsedRealtime()
        if (remaining <= 0) {
            show(PanelStatus.Offer(candidate.verificationCode, "Время ожидания истекло. Повторите запрос."))
            return
        }

        val approved = try {
            // The agent checks the pairing token before protocol compatibility.
            client.approvalStatus() in setOf(200, 426)
        } catch (exception: IOException) {
            if (handleChangedCertificate(exception)) return
            false
        }

        if (!approved) {
            schedule(minOf(1_500, remaining)) { pollApproval() }
            return
        }

        try {
            store.savePairing(candidate)
        } catch (_: IOException) {
            show(PanelStatus.Offer(candidate.verificationCode, "Не удалось сохранить подключение. Повторите запрос."))
            return
        }

        pairing = candidate
        offer = null
        openEvents(client)
    }

    private fun connect() {
        val saved = pairing ?: return
        val client = transport ?: PanelTransport(saved, store.resources).also(::replaceTransport)
        openEvents(client)
    }

    private fun openEvents(client: PanelTransport) {
        if (stopped) return
        show(PanelStatus.Connecting)
        val session = EventSession()
        session.delivery = PanelDelivery(downloads, client, store.copies, { message ->
            if (events === session && session.isOpen) session.socket?.send(message)
        }, restoring = { session.restoring = it }, rollback = { failed, previous ->
            deliver {
                if (events === session && session.isOpen && session.shown === failed &&
                    session.prepared === failed) {
                    session.shown = previous
                    session.prepared = previous
                    store.copies.discard(failed.version)
                    restoreLayout(previous)
                }
            }
        }) { layout -> session.downloaded = layout }
        events = session
        val socket = client.openEvents(object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                session.isOpen = true
                withEvents(session) {
                    if (session.isOpen) {
                        retryDelay = 1_000L
                    }
                }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                if (text.length <= PanelMediaProtocol.MAX_EVENT_LENGTH) {
                    withEvents(session) {
                        if (session.isOpen) receiveEvent(session, text)
                    }
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                session.isOpen = false
                withEvents(session) { reconnect("Связь с компьютером прервалась.") }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                session.isOpen = false
                withEvents(session) {
                    when {
                        response?.code == 426 -> {
                            closeEvents()
                            show(PanelStatus.Offline("Обновите агент Phone Board на ПК до 0.9."))
                        }
                        response?.code == 401 || response?.code == 403 -> {
                            requireReset("Компьютер отозвал доступ. Подключите телефон заново.")
                        }
                        !handleChangedCertificate(t) -> reconnect("Связь с компьютером прервалась.")
                    }
                }
            }
        }, supportsLive)
        session.socket = socket
        if (stopped) socket.cancel()
    }

    private fun receiveEvent(session: EventSession, text: String) {
        val event = PanelMediaProtocol.parse(text) ?: return
        when (event.optString("type")) {
            "behavior" -> deliver {
                val enable = event.opt("enable") as? Boolean ?: return@deliver
                if (events === session && session.isOpen) behavior(event.optString("action"), enable)
            }
            "panelSettings" -> deliver {
                if (events === session && session.isOpen) afterGesture {
                    if (events !== session || !session.isOpen) return@afterGesture
                    if (event.optBoolean("behavior")) reportBehavior()
                    val reply = JSONObject().put("type", "panelSettingsResult").put("revision", event.optLong("revision"))
                    try {
                        applySettings(event.getJSONObject("values"))
                    } catch (error: Exception) {
                        reply.put("error", "Android не применил настройки окна. " + (error.message ?: error.javaClass.simpleName).take(120))
                    }
                    withEvents(session) { if (session.isOpen) session.socket?.send(reply.toString()) }
                }
            }
            "metrics" -> if (event.optJSONObject("metrics") != null) deliver {
                if (events === session && session.isOpen) metricsReceived(text)
            }
            "layout" -> {
                val version = event.optLong("version", -1)
                val returning = event.optBoolean("returning")
                if (version <= 0 || version.olderThan(session.wanted) && !returning) return
                if (returning && (version.isLive || version.olderThan(session.shown?.version ?: 0L))) return
                session.wanted = version
                deliver {
                    if (events === session && session.isOpen) layoutTarget(version, returning)
                }
                session.delivery.offer(event)
            }
            "present" -> {
                val version = event.optLong("version")
                val previous = session.restoring?.takeIf { it.version == version && session.prepared == null }
                val layout = previous ?: session.downloaded?.takeIf {
                    it.version == version && version == session.wanted
                } ?: return
                session.restoring = null
                session.delivery.present(version)
                session.prepared = layout
                show(PanelStatus.Connected)
                deliver {
                    if (events === session && session.isOpen && session.prepared === layout &&
                        (previous != null || layout.version == session.wanted)) layoutReceived(layout)
                }
            }
            "media" -> if (event.optJSONObject("media") != null) {
                session.media = text
                deliverPanelEvent(session, text)
            }
            "discord" -> {
                val version = session.shown?.version ?: return
                if (!PanelMediaProtocol.validDiscord(event, version)) return
                session.discord = DiscordEvent(version, text)
                deliver {
                    if (events === session && session.isOpen && session.discord?.version == version) {
                        panelEventReceived(text)
                    }
                }
            }
            "ack" -> if (PanelMediaProtocol.validAck(event)) deliverPanelEvent(session, text)
            "openPage" -> if (session.shown?.let { PanelMediaProtocol.validOpenPage(event, it) } == true) {
                deliverPanelEvent(session, text)
            }
        }
    }

    private fun deliverPanelEvent(session: EventSession, message: String) {
        deliver {
            if (events === session && session.isOpen) panelEventReceived(message)
        }
    }

    private fun reconnect(detail: String) {
        closeEvents()
        show(PanelStatus.Offline(detail))
        schedule(retryDelay) { if (pairing == null) findAgent() else connect() }
        retryDelay = (retryDelay * 2).coerceAtMost(30_000)
    }

    private fun handleChangedCertificate(error: Throwable): Boolean {
        val changed = generateSequence(error) { it.cause }.any { it is ChangedCertificateException }
        if (changed) requireReset("Сертификат агента изменился. Сверьте новый код на компьютере.")
        return changed
    }

    private fun requireReset(detail: String) {
        cancelScheduled()
        closeEvents()
        show(PanelStatus.ResetRequired(detail))
    }

    private fun replaceTransport(replacement: PanelTransport?) {
        transport?.close()
        transport = replacement
    }

    private fun closeEvents() {
        val oldEvents = events
        events = null
        oldEvents?.delivery?.close()
        oldEvents?.socket?.cancel()
    }

    private fun show(next: PanelStatus) {
        if (next == status) return
        status = next
        deliver { statusChanged(next) }
    }

    private fun deliver(block: Listener.() -> Unit) {
        main.post { if (!stopped) listener.block() }
    }

    private fun withEvents(session: EventSession, block: () -> Unit) = execute {
        if (events === session) block()
    }

    private fun execute(block: () -> Unit) {
        if (stopped) return
        try {
            worker.execute { if (!stopped) block() }
        } catch (_: RejectedExecutionException) {
            // The activity may have been destroyed while a callback was being queued.
        }
    }

    private fun schedule(delay: Long, block: () -> Unit) {
        cancelScheduled()
        if (stopped) return
        try {
            scheduled = worker.schedule({ if (!stopped) block() }, delay, TimeUnit.MILLISECONDS)
        } catch (_: RejectedExecutionException) {
            // The activity may have been destroyed while a retry was being queued.
        }
    }

    private fun cancelScheduled() {
        scheduled?.cancel(false)
        scheduled = null
    }
}
