package dev.phonebox.panel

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
private const val PROTOCOL_HEADER = "X-PhoneBox-Protocol"
private const val CURRENT_PROTOCOL = "6"
private const val PREVIOUS_PROTOCOL = "5"
private const val LEGACY_PROTOCOL = "4"
private const val MAX_LAYOUT_BYTES = 1_048_576L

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

internal class PanelTransport(private val pairing: Pairing, private val port: Int = PORT) {
    private var eventProtocol = CURRENT_PROTOCOL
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
        // Older agents treat unknown protocols as version 1.
        for (protocol in listOf(CURRENT_PROTOCOL, PREVIOUS_PROTOCOL, LEGACY_PROTOCOL)) {
            val response = fetchLayout(protocol)
            if (response.code != 426 || protocol == LEGACY_PROTOCOL) return response
        }
        error("No layout protocol selected")
    }

    private fun fetchLayout(protocol: String): LayoutResponse {
        val request = authorized("https://$HOST:$port/layout", protocol).build()
        return client.newCall(request).execute().use { response ->
            if (response.code != 200) return LayoutResponse(response.code)

            val source = response.body?.source() ?: throw IOException("Missing layout body")
            if (source.request(MAX_LAYOUT_BYTES + 1)) throw IOException("Layout exceeds size limit")
            val negotiated = when (response.header(PROTOCOL_HEADER)) {
                CURRENT_PROTOCOL -> CURRENT_PROTOCOL
                PREVIOUS_PROTOCOL -> PREVIOUS_PROTOCOL
                else -> LEGACY_PROTOCOL
            }
            val layout = PanelLayout.decode(JSONObject(source.readUtf8()), negotiated == CURRENT_PROTOCOL)
            eventProtocol = negotiated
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

    private fun authorized(url: String, protocol: String): Request.Builder {
        return Request.Builder().url(url).header(PROTOCOL_HEADER, protocol).header("Authorization", "Bearer ${pairing.token}")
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
