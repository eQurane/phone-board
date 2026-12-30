package dev.phoneboard.panel

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONException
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

internal class PanelConnection(private val store: PanelStore, private val listener: Listener) {
    interface Listener {
        fun statusChanged(status: PanelStatus)
        fun layoutReceived(layout: PanelLayout)
        fun metricsReceived(metrics: String)
        fun panelEventReceived(message: String)
    }

    private data class DiscordEvent(val version: Long, val message: String)

    private class EventSession(val supportsDiscord: Boolean, val supportsWidgets: Boolean) {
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
    private var latestLayout: PanelLayout? = null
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
                latestLayout = null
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
        worker.shutdownNow()
        main.removeCallbacksAndMessages(null)
    }

    fun sendPanelRequest(message: String): Boolean =
        events?.takeIf { !stopped && it.isOpen }?.socket?.send(message) == true

    fun sendBridgeRequest(message: JSONObject): Boolean {
        val session = events?.takeIf { !stopped && it.isOpen } ?: return false
        if (!session.supportsWidgets) {
            if (message.has("button")) return false
            if (message.opt("type") == "command") message.remove("card")
        }
        val request = PanelMediaProtocol.request(message, session.supportsDiscord) ?: return false
        return session.socket?.send(request) == true
    }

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

        val layout = try {
            client.fetchLayout().layout
        } catch (exception: IOException) {
            if (handleChangedCertificate(exception)) return
            null
        } catch (_: JSONException) {
            null
        }

        if (layout == null) {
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
        publishLayout(layout)
        openEvents(client)
    }

    private fun connect() {
        val saved = pairing ?: return
        val client = transport ?: PanelTransport(saved, store.resources).also(::replaceTransport)
        val layout = fetchLayout(client) ?: return
        publishLayout(layout)
        openEvents(client)
    }

    private fun fetchLayout(client: PanelTransport): PanelLayout? {
        return try {
            val response = client.fetchLayout()
            when (response.code) {
                200 -> response.layout
                426 -> {
                    reconnect("Обновите агент Phone Board на ПК и приложение на телефоне до совместимых версий 0.7.")
                    null
                }
                401, 403 -> {
                    requireReset("Компьютер отозвал доступ. Подключите телефон заново.")
                    null
                }
                else -> {
                    reconnect("Агент пока не может загрузить панель.")
                    null
                }
            }
        } catch (exception: IOException) {
            if (!handleChangedCertificate(exception)) reconnect("Проверьте USB-подключение и Phone Board Agent.")
            null
        } catch (_: JSONException) {
            reconnect("Агент отправил данные панели в неизвестном формате.")
            null
        }
    }

    private fun openEvents(client: PanelTransport) {
        if (stopped) return
        show(PanelStatus.Connecting)
        val session = EventSession(client.supportsDiscord, client.supportsWidgets)
        events = session
        val socket = client.openEvents(object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                session.isOpen = true
                withEvents(session) {
                    if (session.isOpen) {
                        retryDelay = 1_000L
                        show(PanelStatus.Connected)
                    }
                }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                if (text.length <= PanelMediaProtocol.MAX_EVENT_LENGTH) {
                    withEvents(session) {
                        if (session.isOpen) receiveEvent(client, session, text)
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
                        response?.code == 401 || response?.code == 403 -> {
                            requireReset("Компьютер отозвал доступ. Подключите телефон заново.")
                        }
                        !handleChangedCertificate(t) -> reconnect("Связь с компьютером прервалась.")
                    }
                }
            }
        })
        session.socket = socket
        if (stopped) socket.cancel()
    }

    private fun receiveEvent(client: PanelTransport, session: EventSession, text: String) {
        val event = PanelMediaProtocol.parse(text) ?: return
        when (event.optString("type")) {
            "metrics" -> if (event.optJSONObject("metrics") != null) deliver {
                if (events === session && session.isOpen) metricsReceived(text)
            }
            "layout" -> if (event.optLong("version", -1) != latestLayout?.version) {
                fetchLayout(client)?.let(::publishLayout)
            }
            "media" -> if (event.optJSONObject("media") != null) {
                session.media = text
                deliverPanelEvent(session, text)
            }
            "discord" -> {
                val version = latestLayout?.version ?: return
                if (!session.supportsDiscord || !PanelMediaProtocol.validDiscord(event, version)) return
                session.discord = DiscordEvent(version, text)
                deliver {
                    if (events === session && session.isOpen && session.discord?.version == version) {
                        panelEventReceived(text)
                    }
                }
            }
            "ack" -> if (PanelMediaProtocol.validAck(event)) deliverPanelEvent(session, text)
            "openPage" -> if (latestLayout?.let { PanelMediaProtocol.validOpenPage(event, it) } == true) {
                deliverPanelEvent(session, text)
            }
        }
    }

    private fun deliverPanelEvent(session: EventSession, message: String) {
        deliver {
            if (events === session && session.isOpen) panelEventReceived(message)
        }
    }

    private fun publishLayout(layout: PanelLayout) {
        if (latestLayout?.version != layout.version) events?.discord = null
        latestLayout = layout
        try {
            store.saveLayout(layout)
        } catch (_: IOException) {
            // A cache write failure does not invalidate the live layout.
        }
        deliver { layoutReceived(layout) }
    }

    private fun reconnect(detail: String) {
        closeEvents()
        show(PanelStatus.Offline(detail))
        schedule(retryDelay) { if (pairing == null) findAgent() else connect() }
        retryDelay = (retryDelay * 2).coerceAtMost(8_000)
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
