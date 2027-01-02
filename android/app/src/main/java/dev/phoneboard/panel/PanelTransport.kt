package dev.phoneboard.panel

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.Socket
import java.nio.charset.StandardCharsets.US_ASCII
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.Locale
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket
import javax.net.ssl.X509TrustManager

private const val HOST = "127.0.0.1"
private const val PORT = 43821
private const val PROTOCOL_HEADER = "X-PhoneBoard-Protocol"
private const val LEGACY_PROTOCOL_HEADER = "X-PhoneBox-Protocol"
private const val PANEL_PROTOCOL = 10
internal const val MAX_LAYOUT_BYTES = 1_048_576L

internal class Pairing(val token: String, val leaf: ByteArray) {
    val verificationCode: String
        get() = MessageDigest.getInstance("SHA-256").run {
            update(leaf)
            digest(token.toByteArray(US_ASCII)).copyOf(4).hex().uppercase(Locale.ROOT)
        }

    companion object {
        fun create(leaf: ByteArray): Pairing {
            val token = ByteArray(32).also(SecureRandom()::nextBytes).hex()
            return Pairing(token, leaf)
        }
    }
}

private fun ByteArray.hex(): String = joinToString("") { "%02x".format(it) }

internal fun probeLeaf(port: Int = PORT): ByteArray {
    val trust = LeafTrust { certificate ->
        val hasLoopbackSan = certificate.subjectAlternativeNames.orEmpty().any { san ->
            san.getOrNull(0) == 7 && san.getOrNull(1) == HOST
        }
        if (!hasLoopbackSan) throw CertificateException("Missing loopback IP subject alternative name")
    }
    val factory = sslContext(trust).socketFactory

    Socket(Proxy.NO_PROXY).use { socket ->
        socket.connect(InetSocketAddress(HOST, port), 2_000)
        socket.soTimeout = 3_000
        (factory.createSocket(socket, HOST, port, true) as SSLSocket).use { tls ->
            tls.startHandshake()
            return tls.session.peerCertificates.first().encoded
        }
    }
}

internal class PanelTransport(
    private val pairing: Pairing,
    val resources: PanelResources,
    private val port: Int = PORT,
    events: okhttp3.EventListener = okhttp3.EventListener.NONE,
) {
    private val trust = LeafTrust { certificate ->
        if (!MessageDigest.isEqual(certificate.encoded, pairing.leaf)) {
            throw ChangedCertificateException()
        }
    }

    private val client = OkHttpClient.Builder()
        .eventListener(events)
        .sslSocketFactory(sslContext(trust).socketFactory, trust)
        .proxy(Proxy.NO_PROXY)
        .followRedirects(false)
        .followSslRedirects(false)
        .callTimeout(8, TimeUnit.SECONDS)
        .connectTimeout(2, TimeUnit.SECONDS)
        .readTimeout(4, TimeUnit.SECONDS)
        .writeTimeout(4, TimeUnit.SECONDS)
        .pingInterval(10, TimeUnit.SECONDS)
        .build()

    fun requestPairing(model: String): Int {
        val body = JSONObject()
            .put("token", pairing.token)
            .put("name", model)
            .toString()
            .toRequestBody("application/json".toMediaType())

        val request = Request.Builder().url("https://$HOST:$port/pair").post(body).build()
        return client.newCall(request).execute().use { it.code }
    }

    fun approvalStatus(): Int = client.newCall(authorized("https://$HOST:$port/layout").head().build())
        .execute().use { it.code }

    fun previous(copies: PanelCopies, target: Long): WorkingCopy? {
        val copy = copies.previous(target) ?: return null
        if (resources.missing(copy.layout.resources).isNotEmpty()) return null
        resources.expose(copy.layout.resources)
        return copy
    }

    fun fetchLayout(
        announcement: JSONObject? = null,
        copies: PanelCopies? = null,
        progress: (JSONObject) -> Unit = {},
    ): LayoutResponse {
        val hash = announcement?.getString("sha256")
        val version = announcement?.getLong("version")
        val live = version?.isLive == true
        if (live != (announcement?.optBoolean("live") == true)) throw DeliveryFailure("incompatible")
        val path = if (live) "live/$version" else "layout"
        val cached = if (hash == null || live) null else storage { copies?.cached(announcement.getLong("version"), hash) }
        val bytes = cached?.bytes ?: client.newCall(authorized("https://$HOST:$port/$path").build())
            .execute().use { response ->
                if (response.code != 200) return LayoutResponse(response.code)
                if (response.header(PROTOCOL_HEADER) != PANEL_PROTOCOL.toString()) return LayoutResponse(426)
                val source = response.body?.source() ?: throw IOException("Missing layout body")
                if (source.request(MAX_LAYOUT_BYTES + 1)) throw DeliveryFailure("incompatible")
                source.readByteArray()
            }
        if (hash != null && digest(bytes) != hash) throw DeliveryFailure("checksum")
        val layout = PanelLayout.decode(JSONObject(bytes.decodeToString()), paged = true, supportsDiscord = true)
        if (announcement != null && layout.version != announcement.getLong("version")) throw DeliveryFailure("incompatible")

        val missing = storage { resources.missing(layout.resources) }
        fun resource(key: String) = authorized("https://$HOST:$port/resources/$key")
        val sizes = missing.associateWith { key ->
            client.newCall(resource(key).head().build()).execute().use { response ->
                checkResource(response.code)
                response.header("Content-Length")?.toLongOrNull()?.takeIf { it in 1..PanelResources.MAX_BYTES }
                    ?: throw DeliveryFailure("incompatible")
            }
        }
        val total = sizes.values.sum()
        copies?.requireSpace(total + if (cached == null && !live) bytes.size else 0, layout, resources)
        var received = 0L
        fun report(files: Int) = progress(JSONObject().put("type", "progress").put("version", layout.version)
            .put("files", files).put("totalFiles", missing.size).put("bytes", received).put("totalBytes", total))
        report(0)
        missing.forEachIndexed { index, key ->
            val size = sizes.getValue(key).toInt()
            val data = ByteArray(size)
            client.newCall(resource(key).build()).execute().use { response ->
                checkResource(response.code)
                val source = java.io.DataInputStream(response.body?.byteStream() ?: throw IOException("Missing resource body"))
                var offset = 0
                while (offset < size) {
                    val length = minOf(256 * 1024, size - offset)
                    source.readFully(data, offset, length)
                    offset += length
                    received += length
                    if (offset < size) report(index)
                }
                if (source.read() != -1) throw DeliveryFailure("checksum")
            }
            report(index + 1)
            storage { resources.store(key, data) }
        }
        val origin = cached?.source ?: CopySource.DOWNLOADED
        storage { copies?.save(layout, bytes, origin) }
        if (live) layout.json.put("livePage", announcement?.opt("page") as? String)
            .put("liveSelection", announcement?.optLong("selection") ?: 0L)
        resources.expose(layout.resources)
        return LayoutResponse(200, layout, origin == CopySource.APPLIED)
    }

    private fun checkResource(code: Int) {
        if (code != 200) throw DeliveryFailure(when (code) {
            426 -> "incompatible"
            404 -> "resource"
            else -> "network"
        })
    }

    fun openEvents(listener: WebSocketListener, supportsLive: Boolean = true): WebSocket =
        client.newWebSocket(authorized("wss://$HOST:$port/events")
            .header("X-PhoneBoard-Live", if (supportsLive) "1" else "0").build(), listener)

    fun close() {
        client.dispatcher.cancelAll()
        client.connectionPool.evictAll()
    }

    private fun authorized(url: String): Request.Builder {
        return Request.Builder().url(url).header(PROTOCOL_HEADER, PANEL_PROTOCOL.toString())
            .header(LEGACY_PROTOCOL_HEADER, PANEL_PROTOCOL.toString())
            .header("Authorization", "Bearer ${pairing.token}")
    }
}

internal data class LayoutResponse(val code: Int, val layout: PanelLayout? = null, val applied: Boolean = false)
internal class ChangedCertificateException : CertificateException("The paired certificate changed")

private class LeafTrust(private val verifyLeaf: (X509Certificate) -> Unit) : X509TrustManager {
    override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
        val leaf = chain?.firstOrNull() ?: throw CertificateException("Missing server certificate")
        verifyLeaf(leaf)
        leaf.checkValidity()
    }

    override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
        throw CertificateException("Client certificates are unsupported")
    }

    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
}

private fun sslContext(trust: X509TrustManager): SSLContext {
    return SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
}
