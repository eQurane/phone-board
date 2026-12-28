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
import org.json.JSONArray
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
        val agent = ProcessBuilder(exe, "--headless", "--no-adb", "--exit-on-eof")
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
            fun subscribeToLayout(version: Long): PanelLayout {
                assertEquals(version, next("layout").getLong("version"))
                val published = requireNotNull(transport.fetchLayout().layout)
                assertEquals(version, published.version)
                val cards = published.json.getJSONArray("cards")
                val ids = JSONArray()
                for (index in 0 until cards.length()) ids.put(cards.getJSONObject(index).getString("id"))
                val request = JSONObject().put("type", "visibility").put("version", published.version)
                    .put("visible", true).put("cards", ids)
                assertTrue(ws.send(requireNotNull(PanelMediaProtocol.request(request.toString()))))
                return published
            }
            subscribeToLayout(1L)
            assertEquals(DISCORD_PROTOCOL, admin("state").getInt("panelProtocol"))
            val metrics = next("metrics").getJSONObject("metrics")
            assertTrue(metrics.getDouble("cpu") in 0.0..100.0)
            assertTrue(metrics.getLong("totalMiB") > 0)
            layout.json.getJSONArray("cards").getJSONObject(0)
                .put("metric", "ram.used").put("label", "Проверка").put("chart", true)
            val wide = JSONObject(layout.json.getJSONArray("cards").getJSONObject(0).toString())
                .put("id", "wide").put("rect", JSONObject("""{"x":100,"y":0,"w":900,"h":1000}"""))
            layout.json.put("landscape", JSONArray().put(wide))
            admin("publish", layout.json)
            val published = subscribeToLayout(2L)
            assertEquals(900, published.json.getJSONArray("landscape").getJSONObject(0).getJSONObject("rect").getInt("w"))
            val ram = generateSequence { next("metrics").getJSONObject("metrics").getJSONObject("values") }
                .take(5).mapNotNull { it.optJSONObject("ram.used") }.first()
            assertTrue(ram.getDouble("value") > 0)
            assertEquals("ГиБ", ram.getString("unit"))
            assertNotNull(ram.getJSONArray("series"))
            assertEquals("Проверка", published.json
                .getJSONArray("cards").getJSONObject(0).getString("label"))
            val mediaLayout = published.json
            mediaLayout.getJSONArray("cards").getJSONObject(0)
                .put("metric", "media.mixer").put("bar", false).put("chart", false)
            admin("publish", mediaLayout)
            val discordLayout = subscribeToLayout(3L).json
            assertTrue(next("media").getJSONObject("media").has("mixer"))
            val command = PanelMediaProtocol.request(
                """{"type":"command","id":5,"version":3,"action":"volume","target":"missing-session","value":50}"""
            )
            assertTrue(ws.send(requireNotNull(command)))
            val ack = next("ack")
            assertEquals(5, ack.getInt("id"))
            assertFalse(ack.getBoolean("ok"))

            val card = discordLayout.getJSONArray("cards").getJSONObject(0)
                .put("metric", "discord.voice").put("parts", JSONArray(listOf("channel", "controls")))
            discordLayout.put("cards", JSONArray().put(card))
            discordLayout.remove("landscape")
            admin("publish", discordLayout)
            subscribeToLayout(4L)
            val event = next("discord")
            assertTrue(PanelMediaProtocol.validDiscord(event, 4))
            val discord = event.getJSONObject("discord")
            assertEquals("disabled", discord.getString("status"))
            val mute = JSONObject().put("type", "discordCommand").put("id", 6).put("version", 4)
                .put("card", card.getString("id")).put("revision", discord.getLong("revision"))
                .put("action", "mute").put("target", "").put("value", 1)
            assertTrue(ws.send(requireNotNull(PanelMediaProtocol.request(mute.toString()))))
            val discordAck = next("ack")
            assertEquals(6, discordAck.getInt("id"))
            assertFalse(discordAck.getBoolean("ok"))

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
            agent.outputStream.close()
            if (!agent.waitFor(8, TimeUnit.SECONDS)) {
                agent.destroyForcibly().waitFor(4, TimeUnit.SECONDS)
                fail("Agent shutdown timed out")
            }
            assertEquals(0, agent.exitValue())
            File(dir, "profile.db").delete()
            dir.delete()
        }
    }
}
