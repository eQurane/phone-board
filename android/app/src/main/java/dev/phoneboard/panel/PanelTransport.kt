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
private const val PANEL_PROTOCOL = 8
private const val DISCORD_PROTOCOL = 7
private const val PAGED_PROTOCOL = 6
private const val MAX_LAYOUT_BYTES = 1_048_576L
private const val UPGRADE_REQUIRED = 426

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

internal class PanelTransport(private val pairing: Pairing, private val resources: PanelResources, private val port: Int = PORT) {
    private var eventProtocol = PANEL_PROTOCOL
    val supportsDiscord: Boolean get() = eventProtocol >= DISCORD_PROTOCOL
    var supportsWidgets: Boolean = false
        private set
    private val trust = LeafTrust { certificate ->
        if (!MessageDigest.isEqual(certificate.encoded, pairing.leaf)) {
            throw ChangedCertificateException()
        }
    }

    private val client = OkHttpClient.Builder()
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

    fun fetchLayout(): LayoutResponse {
        for (protocol in PANEL_PROTOCOL downTo PAGED_PROTOCOL) {
            val response = fetchLayout(protocol)
            if (response.code != UPGRADE_REQUIRED) return response
        }
        return LayoutResponse(UPGRADE_REQUIRED)
    }

    private fun fetchLayout(protocol: Int): LayoutResponse {
        val request = authorized("https://$HOST:$port/layout", protocol).build()
        return client.newCall(request).execute().use { response ->
            if (response.code != 200) return LayoutResponse(response.code)

            val version = response.header(PROTOCOL_HEADER) ?: response.header(LEGACY_PROTOCOL_HEADER)
            if (version != protocol.toString()) return LayoutResponse(UPGRADE_REQUIRED)
            val source = response.body?.source() ?: throw IOException("Missing layout body")
            if (source.request(MAX_LAYOUT_BYTES + 1)) throw IOException("Layout exceeds size limit")
            val json = JSONObject(source.readUtf8())
            val layout = if (protocol == PANEL_PROTOCOL) {
                PanelLayout.decode(json, paged = true, supportsDiscord = true)
            } else {
                PanelLayout.fromPreviousAgent(json, supportsDiscord = protocol >= DISCORD_PROTOCOL)
            }
            resources.prepare(layout.resources) { key ->
                val download = authorized("https://$HOST:$port/resources/$key", protocol).build()
                client.newCall(download).execute().use { file ->
                    if (file.code != 200) throw IOException("Resource unavailable")
                    val data = file.body?.source() ?: throw IOException("Missing resource body")
                    if (data.request(PanelResources.MAX_BYTES + 1)) throw IOException("Resource too large")
                    data.readByteArray()
                }
            }
            eventProtocol = protocol
            supportsWidgets = protocol >= PANEL_PROTOCOL && response.header("X-PhoneBoard-Controls") == "1"
            LayoutResponse(response.code, layout)
        }
    }

    fun openEvents(listener: WebSocketListener): WebSocket {
        return client.newWebSocket(authorized("wss://$HOST:$port/events", eventProtocol).build(), listener)
    }

    fun close() {
        client.dispatcher.cancelAll()
        client.connectionPool.evictAll()
    }

    private fun authorized(url: String, protocol: Int): Request.Builder {
        return Request.Builder().url(url).header(PROTOCOL_HEADER, protocol.toString())
            .header(LEGACY_PROTOCOL_HEADER, protocol.toString())
            .header("Authorization", "Bearer ${pairing.token}")
    }
}

internal data class LayoutResponse(val code: Int, val layout: PanelLayout? = null)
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
