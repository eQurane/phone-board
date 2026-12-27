package dev.phonebox.panel

import java.io.File
import java.io.IOException
import java.net.URI
import java.nio.file.Files
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class PanelTransportTest {
    // Real Kotlin transport, isolated Windows agent and temporary DPAPI profile.
    // Run only when the caller provides an explicitly selected test executable.
    @Test(timeout = 30000)
    fun pairAndReceiveLayoutAndMetrics() {
        val exe = System.getenv("PHONEBOX_EXE")
        assumeTrue(!exe.isNullOrEmpty())
        val dir = Files.createTempDirectory("phonebox-jvm").toFile()
        val agent = ProcessBuilder(exe, "--headless", "--no-adb")
            .redirectError(ProcessBuilder.Redirect.INHERIT)
            .apply { environment()["PHONEBOX_TEST_PROFILE"] = dir.absolutePath }.start()
        var client: PanelTransport? = null
        val editorClient = OkHttpClient.Builder().proxy(java.net.Proxy.NO_PROXY)
            .callTimeout(4,TimeUnit.SECONDS).build()
        try {
            val editor = URI(requireNotNull(agent.inputStream.bufferedReader().readLine()))
            fun admin(path: String, body: JSONObject? = null): JSONObject {
                val request = Request.Builder().url(editor.resolve("/api/$path").toString())
                    .header("Authorization", "Bearer " + editor.fragment)
                if (body != null) request.post(body.toString().toRequestBody("application/json".toMediaType()))
                return editorClient.newCall(request.build()).execute().use {
                    assertEquals(200, it.code)
                    JSONObject(requireNotNull(it.body).string())
                }
            }
            val port = editor.query.substringAfter("testPort=").toInt()
            val pair = Pairing.create(probeLeaf(port))
            val transport = PanelTransport(pair, port)
            client = transport
            assertEquals(403, transport.fetchLayout().code)
            assertEquals(202, transport.requestPairing("Kotlin integration"))
            val pending = admin("state").getJSONObject("pending")
            assertEquals(pair.verificationCode, pending.getString("code"))
            admin("approve", JSONObject().put("code", pair.verificationCode))
            val layout = requireNotNull(transport.fetchLayout().layout)
            assertEquals(1L, layout.version)
            val messages = LinkedBlockingQueue<JSONObject>()
            val ws = transport.openEvents(object : WebSocketListener() {
                override fun onMessage(webSocket: WebSocket, text: String) {
                    messages.offer(JSONObject(text))
                }
            })
            fun next(type: String): JSONObject {
                repeat(10) {
                    val message = requireNotNull(messages.poll(5, TimeUnit.SECONDS)) { "Missing $type" }
                    if (message.getString("type") == type) return message
                }
                error("Expected $type")
            }
            assertEquals(1L, next("layout").getLong("version"))
            val metrics = next("metrics").getJSONObject("metrics")
            assertTrue(metrics.getDouble("cpu") in 0.0..100.0)
            assertTrue(metrics.getLong("totalMiB") > 0)
            layout.json.getJSONArray("cards").getJSONObject(0)
                .put("metric", "ram.used").put("label", "Проверка")
            admin("publish", layout.json)
            assertEquals(2L, next("layout").getLong("version"))
            val values = generateSequence { next("metrics").getJSONObject("metrics").getJSONObject("values") }
                .take(5).first { it.has("ram.used") }
            assertTrue(values.getJSONObject("ram.used").getDouble("value") > 0)
            assertEquals("ГиБ", values.getJSONObject("ram.used").getString("unit"))
            assertEquals("Проверка", transport.fetchLayout().layout!!.json
                .getJSONArray("cards").getJSONObject(0).getString("label"))
            ws.cancel()
            val wrong = PanelTransport(Pairing(pair.token, byteArrayOf(0)), port)
            try {
                assertThrows(IOException::class.java) { wrong.fetchLayout() }
            } finally { wrong.close() }
            admin("revoke", JSONObject())
            assertEquals(403, transport.fetchLayout().code)
        } finally {
            editorClient.connectionPool.evictAll()
            client?.close()
            if (!agent.isAlive) error("Phone Box exited unexpectedly: ${agent.exitValue()}")
            agent.destroyForcibly().waitFor(4, TimeUnit.SECONDS)
            File(dir, "profile.db").delete()
            dir.delete()
        }
    }
}
