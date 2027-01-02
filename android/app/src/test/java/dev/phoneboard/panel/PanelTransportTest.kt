package dev.phoneboard.panel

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
        val exe = System.getenv("PHONEBOARD_EXE")
        assumeTrue(!exe.isNullOrEmpty())
        val dir = Files.createTempDirectory("phoneboard-jvm").toFile()
        val agent = ProcessBuilder(exe, "--headless", "--no-adb", "--exit-on-eof")
            .redirectError(ProcessBuilder.Redirect.INHERIT)
            .apply { environment()["PHONEBOARD_TEST_PROFILE"] = dir.absolutePath }.start()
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
            val files = PanelResources(File(dir, "panel-resources"))
            val requests = java.util.concurrent.CopyOnWriteArrayList<String>()
            var interrupt: String? = null
            var resourceCall: okhttp3.Call? = null
            val transport = PanelTransport(pair, files, port, object : okhttp3.EventListener() {
                override fun responseBodyStart(call: okhttp3.Call) {
                    val path = call.request().url.encodedPath
                    requests.add(path)
                    if (path.startsWith("/resources/") && call.request().method == "GET") resourceCall = call
                    if (path == interrupt) call.cancel()
                }
            })
            client = transport
            assertEquals(403, transport.fetchLayout().code)
            assertEquals(202, transport.requestPairing("Kotlin integration"))
            val pending = admin("state").getJSONObject("pending")
            assertEquals(pair.verificationCode, pending.getString("code"))
            admin("approve", JSONObject().put("code", pair.verificationCode))
            val layout = requireNotNull(transport.fetchLayout().layout)
            assertEquals(1L, layout.version)
            // Older agents lack quickAdd. Verify the APK's local filter against the current catalog.
            val catalog = admin("state").getJSONArray("catalog")
            for (index in 0 until catalog.length()) {
                val item = catalog.getJSONObject(index)
                val copy = PanelLayout(layout.version, JSONObject(layout.json.toString()))
                val metric = item.getString("id")
                copy.firstPageCards(false).getJSONObject(0).put("metric", metric)
                val compatible = PanelLayout.fromPreviousAgent(copy.json, supportsDiscord = true)
                assertEquals(metric, if (item.getBoolean("quickAdd")) 2 else 1, compatible.firstPageCards(false).length())
            }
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
                assertTrue(ws.send("""{"type":"saved","version":$version}"""))
                assertEquals(version, next("present").getLong("version"))
                val cards = published.firstPageCards(false)
                val ids = JSONArray()
                for (index in 0 until cards.length()) ids.put(cards.getJSONObject(index).getString("id"))
                val request = JSONObject().put("type", "visibility").put("version", published.version)
                    .put("visible", true).put("cards", ids)
                assertTrue(ws.send(requireNotNull(PanelMediaProtocol.request(request.toString()))))
                return published
            }
            subscribeToLayout(1L)
            assertEquals(10, admin("state").getInt("panelProtocol"))
            val metrics = next("metrics").getJSONObject("metrics")
            assertTrue(metrics.getDouble("cpu") in 0.0..100.0)
            assertTrue(metrics.getLong("totalMiB") > 0)
            // A temporary screen must never become a reconnect candidate.
            val editorMessages = LinkedBlockingQueue<JSONObject>()
            val writer = editorClient.newWebSocket(Request.Builder()
                .url(editor.resolve("/api/draft").toString())
                .header("Origin", "http://${editor.authority}").build(), object : WebSocketListener() {
                override fun onMessage(webSocket: WebSocket, text: String) {
                    editorMessages.offer(JSONObject(text))
                }
            })
            writer.send(editor.fragment)
            val opened = requireNotNull(editorMessages.poll(3, TimeUnit.SECONDS))
            val liveRequest = JSONObject().put("type","preview").put("generation",opened.getLong("generation"))
                .put("session",admin("state").getLong("panelSession")).put("layout",layout.json)
            writer.send(liveRequest.toString())
            val announcement = next("layout")
            val liveVersion = announcement.getLong("version")
            assertTrue(announcement.getBoolean("live"))
            val previewCopies = PanelCopies(dir)
            val temporary = requireNotNull(transport.fetchLayout(announcement, previewCopies).layout)
            assertEquals(liveVersion, temporary.version)
            assertTrue(requests.contains("/live/$liveVersion"))
            assertFalse(File(dir,"layout.next.$liveVersion").exists())
            ws.send("""{"type":"saved","version":$liveVersion}""")
            assertEquals(liveVersion,next("present").getLong("version"))
            ws.send("""{"type":"visibility","version":$liveVersion,"visible":true,"cards":[],"committed":true}""")
            writer.close(1000,null)
            assertEquals(1L,next("layout").getLong("version"))
            ws.send("""{"type":"saved","version":1}""")
            assertEquals(1L,next("present").getLong("version"))
            ws.send("""{"type":"visibility","version":1,"visible":true,"cards":[],"committed":true}""")
            layout.firstPageCards(false).getJSONObject(0)
                .put("metric", "ram.used").put("label", "Проверка").put("chart", true)
            val wide = JSONObject(layout.firstPageCards(false).getJSONObject(0).toString())
                .put("id", "wide").put("rect", JSONObject("""{"x":100,"y":0,"w":900,"h":1000}"""))
            layout.json.getJSONObject("dashboards").getJSONObject("landscape")
                .getJSONArray("pages").getJSONObject(0).put("cards", JSONArray().put(wide))
            admin("publish", layout.json)
            val published = subscribeToLayout(2L)
            assertEquals(900, published.firstPageCards(true).getJSONObject(0).getJSONObject("rect").getInt("w"))
            val ram = generateSequence { next("metrics").getJSONObject("metrics").getJSONObject("values") }
                .take(5).mapNotNull { it.optJSONObject("ram.used") }.first()
            assertTrue(ram.getDouble("value") > 0)
            assertEquals("ГиБ", ram.getString("unit"))
            assertNotNull(ram.getJSONArray("series"))
            assertEquals("Проверка", published.firstPageCards(false).getJSONObject(0).getString("label"))
            val mediaLayout = published.json
            published.firstPageCards(false).getJSONObject(0)
                .put("metric", "media.mixer").put("bar", false).put("chart", false)
            admin("publish", mediaLayout)
            val discordLayout = subscribeToLayout(3L)
            assertTrue(next("media").getJSONObject("media").has("mixer"))
            val command = PanelMediaProtocol.request(
                """{"type":"command","id":5,"version":3,"action":"volume","target":"missing-session","value":50}"""
            )
            assertTrue(ws.send(requireNotNull(command)))
            val ack = next("ack")
            assertEquals(5, ack.getInt("id"))
            assertFalse(ack.getBoolean("ok"))
            val card = discordLayout.firstPageCards(false).getJSONObject(0)
                .put("metric", "discord.voice").put("parts", JSONArray(listOf("channel", "controls")))
            admin("publish", discordLayout.json)
            subscribeToLayout(4L)
            val event = next("discord")
            assertTrue(PanelMediaProtocol.validDiscord(event, 4))
            val discord = event.getJSONObject("discord")
            assertEquals("disabled", discord.getString("status"))
            val mute = JSONObject().put("type", "discordCommand").put("id", 6).put("version", 4)
                .put("card", card.getString("id")).put("revision", discord.getLong("revision"))
                .put("action", "mute").put("target", "").put("value", 1)
            assertTrue(ws.send(requireNotNull(PanelMediaProtocol.request(mute.toString(), supportsDiscord = true))))
            val discordAck = next("ack")
            assertEquals(6, discordAck.getInt("id"))
            assertFalse(discordAck.getBoolean("ok"))

            fun cardId(view: String, page: Int, card: Int) = "$view-$page-$card-".padEnd(47, 'x')
            fun makeDashboard(prefix: String): JSONObject {
                val pages = JSONArray()
                repeat(32) { page ->
                    val cards = JSONArray()
                    repeat(12) { card ->
                        val metric = when {
                            prefix == "portrait" && page == 0 && card == 11 -> "ram.used"
                            prefix == "portrait" && page == 1 && card == 11 -> "ram"
                            else -> "cpu"
                        }
                        cards.put(JSONObject().put("id", cardId(prefix, page, card)).put("metric", metric)
                            .put("label", "Загрузка процессора").put("color", "#70e3ba").put("bar", true))
                    }
                    pages.put(JSONObject().put("id", "$prefix-$page").put("name", "Страница "+(page + 1)).put("cards", cards))
                }
                return JSONObject().put("pages", pages)
            }
            val maximum = JSONObject().put("version", 4).put("dashboards",
                JSONObject().put("portrait", makeDashboard("portrait")).put("landscape", makeDashboard("landscape")))
            assertTrue(maximum.toString().toByteArray().size > 32_768)
            admin("publish", maximum)
            val full = subscribeToLayout(5L)
            val dashboards = full.json.getJSONObject("dashboards")
            for (view in listOf("portrait", "landscape")) {
                val pages = dashboards.getJSONObject(view).getJSONArray("pages")
                assertEquals(32, pages.length())
                repeat(pages.length()) { page ->
                    val cards = pages.getJSONObject(page).getJSONArray("cards")
                    assertEquals(12, cards.length())
                    assertEquals(cardId(view, page, 11), cards.getJSONObject(11).getString("id"))
                }
            }
            val transitionIds = JSONArray()
            val portraitPages = dashboards.getJSONObject("portrait").getJSONArray("pages")
            for (index in 0..1) {
                val cards = portraitPages.getJSONObject(index).getJSONArray("cards")
                for (card in 0 until cards.length()) transitionIds.put(cards.getJSONObject(card).getString("id"))
            }
            assertEquals(24, transitionIds.length())
            val transition = JSONObject().put("type", "visibility").put("version", full.version)
                .put("visible", true).put("cards", transitionIds)
            assertTrue(transition.toString().length > 1024)
            assertTrue(ws.send(requireNotNull(PanelMediaProtocol.request(transition.toString()))))
            // CPU needs two samples after collection resumes. Memory can be reported first.
            val transitionMetrics = generateSequence { next("metrics").getJSONObject("metrics").getJSONObject("values") }
                .take(5).firstOrNull {
                    (it.optJSONObject("ram.used")?.optDouble("value") ?: Double.NaN) > 0 &&
                        (it.optJSONObject("ram")?.optDouble("value") ?: Double.NaN) > 0 &&
                        (it.optJSONObject("cpu")?.optDouble("value") ?: Double.NaN) in 0.0..100.0
                }
            assertNotNull("Expected readings from both pages during the transition", transitionMetrics)
            val screen = requireNotNull(PanelScreenReport.measure(1080, 2200, 2.75, PanelInsets()))
            assertTrue(ws.send(screen.message()))
            val current = awaitState({ admin("state") }) { it.optJSONObject("screen") != null }
            val destination = portraitPages.getJSONObject(1).getString("id")
            admin("open-page", JSONObject().put("version", full.version).put("session", current.getLong("panelSession"))
                .put("orientation", "portrait").put("pageId", destination))
            val openPage = next("openPage")
            assertEquals(destination, openPage.getString("pageId"))
            assertEquals("portrait", openPage.getString("orientation"))
            assertTrue(PanelMediaProtocol.validOpenPage(openPage, full))
            assertFalse(PanelMediaProtocol.validOpenPage(JSONObject(openPage.toString()).put("version", full.version - 1), full))
            assertFalse(PanelMediaProtocol.validOpenPage(JSONObject(openPage.toString()).put("orientation", "landscape"), full))
            assertEquals(full.version, transport.fetchLayout().layout?.version)
            verifyScreenReports(transport, ws) { admin("state") }
            val logo = """<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>""" + " ".repeat(600_000)
            fun upload(name: String, revision: Int, data: String): String {
                val request = Request.Builder().url(editor.resolve("/api/resources?name=$name&revision=$revision").toString())
                    .header("Authorization", "Bearer " + editor.fragment)
                    .post(data.toRequestBody("image/svg+xml".toMediaType())).build()
                return editorClient.newCall(request).execute().use {
                    assertEquals(200, it.code)
                    JSONObject(requireNotNull(it.body).string()).getJSONArray("resources")
                        .getJSONObject(revision).getString("id")
                }
            }
            val key = upload("logo.svg", 0, logo)
            val hidden = upload("hidden.svg", 1, logo.replace("16", "32"))
            val art = JSONObject("""{"id":"art","width":50,"height":50,"name":"Art","layers":[
                {"id":"logo","kind":"icon","w":50,"h":50,"x":0,"y":0,"color":"#FFFFFF","open":[],"resource":"$key"},
                {"id":"hide","kind":"group","w":50,"h":50,"x":0,"y":0,"color":"#FFFFFF","open":[],"hidden":true},
                {"id":"asset","kind":"image","w":50,"h":50,"x":0,"y":0,"color":"#FFFFFF","open":[],"parent":"hide","resource":"$hidden"}
            ]}""")
            full.firstPageCards(true).getJSONObject(0).put("metric","widget").put("bar",false).put("widget",art)
            admin("publish", full.json)
            fun announcement(): JSONObject {
                val queue = LinkedBlockingQueue<JSONObject>()
                val connection = transport.openEvents(object : WebSocketListener() {
                    override fun onMessage(webSocket: WebSocket, text: String) {
                        val event = JSONObject(text)
                        if (event.optString("type") == "layout") queue.offer(event)
                    }
                })
                return try {
                    requireNotNull(queue.poll(3, TimeUnit.SECONDS))
                } finally { connection.cancel() }
            }
            val copies = PanelCopies(dir)
            val revision = announcement()
            interrupt = "/layout"
            assertThrows(IOException::class.java) { transport.fetchLayout(revision, copies) }
            interrupt = null
            assertThrows(IOException::class.java) {
                transport.fetchLayout(announcement(), copies) {
                    if (it.getLong("bytes") in 1L until logo.length.toLong()) requireNotNull(resourceCall).cancel()
                }
            }
            val progress = mutableListOf<JSONObject>()
            val downloaded = requireNotNull(transport.fetchLayout(announcement(), copies) { progress.add(it) }.layout)
            assertEquals(logo.length, progress.last().getInt("bytes"))
            assertEquals(1, progress.last().getInt("files"))
            // USB lost after writing but before the gesture ended.
            requests.clear()
            val staged = transport.fetchLayout(announcement(), copies)
            assertFalse(staged.applied)
            assertFalse(requests.contains("/layout"))
            assertFalse(requests.contains("/resources/$key"))
            copies.promote(requireNotNull(staged.layout))
            copies.collect(files)
            // Lost acknowledgement after switch. Also exercise a fresh process.
            requests.clear()
            assertTrue(transport.fetchLayout(announcement(), PanelCopies(dir)).applied)
            assertFalse(requests.contains("/layout"))
            assertFalse(requests.contains("/resources/$key"))
            File(dir, "layout.applied").writeText("damaged")
            val repaired = transport.fetchLayout(announcement(), copies)
            assertFalse(repaired.applied)
            copies.promote(requireNotNull(repaired.layout))
            assertTrue(transport.fetchLayout(announcement(), PanelCopies(dir)).applied)
            assertEquals(6L, downloaded.version)
            val cache = File(dir, "panel-resources")
            assertEquals(listOf(key), cache.list()?.toList())
            assertEquals(logo, File(cache, key).readText())
            File(cache, key).writeText("damaged")
            requests.clear()
            assertTrue(transport.fetchLayout(announcement(), copies).applied)
            assertFalse(requests.contains("/layout"))
            assertTrue(requests.contains("/resources/$key"))
            assertEquals(logo, File(cache, key).readText())
            // An in-memory preview may reference a different image. Even a
            // space check during that preview must retain the working files.
            val previewImage = logo.replace("16", "32").toByteArray()
            files.store(hidden, previewImage)
            files.expose(setOf(hidden))
            val liveCopy = temporary.copy(resources=setOf(hidden))
            copies.save(liveCopy, liveCopy.json.toString().toByteArray(), CopySource.DOWNLOADED)
            copies.promote(liveCopy)
            copies.collect(files)
            assertTrue(files.missing(setOf(key,hidden)).isEmpty())
            assertTrue(transport.fetchLayout(revision, PanelCopies(dir)).applied)
            val workingCopy = requireNotNull(transport.fetchLayout(revision, copies).layout)
            copies.promote(workingCopy)
            copies.collect(files)
            assertTrue(files.missing(setOf(key)).isEmpty())
            assertEquals(listOf(hidden),files.missing(setOf(hidden)))
            // Preparing a newer snapshot must not evict files under the user's finger.
            admin("publish", maximum.put("version", 6).apply {
                getJSONObject("dashboards").getJSONObject("landscape").getJSONArray("pages")
                    .getJSONObject(0).getJSONArray("cards").getJSONObject(0)
                    .put("metric","cpu").apply { remove("widget") }
            })
            val latest = announcement()
            // Reconnect while a newer publication cannot fit. The verified
            // working copy must be announced before requesting the new one.
            val reconnect = java.util.concurrent.ScheduledThreadPoolExecutor(1)
            val reports = LinkedBlockingQueue<JSONObject>()
            try {
                val fullPhone = PanelDelivery(reconnect, transport, PanelCopies(dir) { 0L },
                    { reports.offer(JSONObject(it)) }, ready = { fail("New layout should not fit") })
                fullPhone.offer(latest)
                val resume = requireNotNull(reports.poll(3, TimeUnit.SECONDS))
                assertEquals("resume", resume.getString("type"))
                assertEquals(6L, resume.getLong("version"))
                assertEquals(revision.getString("sha256"), resume.getString("sha256"))
                assertEquals("space", reports.poll(3, TimeUnit.SECONDS)?.getString("reason"))
                fullPhone.close()
            } finally { reconnect.shutdownNow() }
            // A full phone requires user action. A temporary transport failure backs off.
            val timer = object : java.util.concurrent.ScheduledThreadPoolExecutor(1) {
                override fun schedule(task: Runnable, delay: Long, unit: TimeUnit) =
                    super.schedule(task, 5, TimeUnit.MILLISECONDS)
            }
            val failures = LinkedBlockingQueue<JSONObject>()
            fun attempt(storage: PanelCopies, target: JSONObject = latest): PanelDelivery =
                PanelDelivery(timer, transport, storage, { text ->
                    val event = JSONObject(text)
                    if (event.getString("type") == "failed") failures.offer(event)
                }, ready = { fail("Unexpected switch") }).also { it.offer(target) }
            fun permanent(target: JSONObject, reason: String) {
                val delivery = attempt(copies, target)
                try {
                    val error = requireNotNull(failures.poll(3, TimeUnit.SECONDS))
                    assertEquals(reason, error.getString("reason"))
                    assertEquals(0, error.getInt("retry"))
                    assertNull(failures.poll(100, TimeUnit.MILLISECONDS))
                    assertEquals(logo, files.open(key)?.bufferedReader()?.use { it.readText() })
                } finally { delivery.close() }
            }
            try {
                val blocked = File(dir, "layout.next.7")
                assertTrue(blocked.mkdir())
                permanent(latest, "storage")
                assertTrue(blocked.delete())
                val fullPhone = attempt(PanelCopies(dir) { 0L })
                val error = requireNotNull(failures.poll(3, TimeUnit.SECONDS))
                assertEquals("space", error.getString("reason"))
                assertEquals(0, error.getInt("retry"))
                assertNull(failures.poll(100, TimeUnit.MILLISECONDS))
                fullPhone.close()
                assertEquals(logo, files.open(key)?.bufferedReader()?.use { it.readText() })
                interrupt = "/layout"
                val disconnected = attempt(copies)
                for (seconds in listOf(1, 2, 4, 8, 16, 30, 30)) {
                    assertEquals(seconds, failures.poll(3, TimeUnit.SECONDS)?.getInt("retry"))
                }
                disconnected.close()
                interrupt = null
                art.getJSONArray("layers").getJSONObject(0).put("resource", hidden)
                admin("publish", full.json.put("version", 7))
                val damaged = announcement()
                // Alter only a source in the temporary EXE profile.
                val source = File(dir, "resources/$hidden")
                val original = source.readBytes()
                source.writeText("bad")
                permanent(damaged, "checksum")
                assertTrue(source.delete())
                permanent(damaged, "resource")
                source.writeBytes(original)
            } finally { timer.shutdownNow() }
            val replacement = requireNotNull(transport.fetchLayout(announcement(), copies).layout)
            assertEquals(8L, replacement.version)
            assertEquals(logo, File(cache, key).readText())
            copies.promote(replacement)
            copies.collect(files)
            assertFalse(File(cache, key).exists())
            // #9 reached WebView, but #10 finished downloading before #9's
            // visibility callback could run. Both copies must survive restart.
            admin("publish", full.json.put("version", 8))
            val ninth = announcement()
            val onScreen = requireNotNull(transport.fetchLayout(ninth, copies).layout)
            copies.presenting(onScreen)
            admin("publish", maximum.put("version", 9))
            val tenth = announcement()
            val pendingLayout = requireNotNull(transport.fetchLayout(tenth, copies).layout)
            copies.promote(onScreen)
            copies.collect(files)
            requests.clear()
            val restarted = PanelCopies(dir)
            assertTrue("lost the committed version after overlapping downloads",
                transport.fetchLayout(ninth, restarted).applied)
            assertFalse(transport.fetchLayout(tenth, restarted).applied)
            assertTrue("unexpected retransmission: $requests", requests.isEmpty())
            restarted.promote(pendingLayout)
            restarted.collect(files)
            // The phone fits the latest publication only after reclaiming
            // the superseded download. The applied #10 must stay recoverable.
            val limited = PanelCopies(dir) { if (File(cache, hidden).exists()) 0L else Long.MAX_VALUE }
            assertTrue(transport.fetchLayout(tenth, limited).applied)
            admin("publish", full.json.put("version", 10))
            val superseded = requireNotNull(transport.fetchLayout(announcement(), limited).layout)
            limited.presenting(superseded)
            assertTrue(File(cache, hidden).isFile)
            admin("publish", maximum.put("version", 11))
            val twelfth = announcement()
            assertEquals("space", assertThrows(DeliveryFailure::class.java) {
                transport.fetchLayout(twelfth, limited)
            }.reason)
            assertTrue(limited.discard(superseded.version))
            assertEquals(12L, transport.fetchLayout(twelfth, limited).layout?.version)
            assertFalse(File(cache, hidden).exists())
            assertTrue(transport.fetchLayout(tenth, PanelCopies(dir)).applied)
            // The final rename can fail even after the staged copy was verified.
            val targetDir = Files.createTempDirectory(dir.toPath(), "promotion").toFile()
            val blockedTarget = File(targetDir, "layout.applied")
            val retryCopies = PanelCopies(targetDir)
            val worker = java.util.concurrent.ScheduledThreadPoolExecutor(1)
            try {
                assertTrue(blockedTarget.mkdir())
                val retryLayout = requireNotNull(transport.fetchLayout(twelfth, retryCopies).layout)
                val sent = mutableListOf<JSONObject>()
                val rejected = mutableListOf<Long>()
                val delivery = PanelDelivery(worker, transport, retryCopies,
                    { sent.add(JSONObject(it)) }, rollback = { failed, _ -> rejected.add(failed.version) }, ready = {})
                val visible = PanelMediaProtocol.wholePage(retryLayout)
                delivery.present(retryLayout.version)
                delivery.visible(retryLayout, visible)
                delivery.visible(retryLayout, visible)
                assertEquals("failed", sent.single().getString("type"))
                assertEquals("storage", sent.single().getString("reason"))
                assertEquals(listOf(retryLayout.version), rejected)
                assertTrue(blockedTarget.delete())
                delivery.present(retryLayout.version)
                delivery.visible(retryLayout, visible)
                assertTrue(sent.last().getBoolean("committed"))
                assertTrue(transport.fetchLayout(twelfth, PanelCopies(targetDir)).applied)
                delivery.close()
            } finally {
                worker.shutdown()
                worker.awaitTermination(3, TimeUnit.SECONDS)
                retryCopies.clear()
                targetDir.delete()
            }
            val wrong = PanelTransport(Pairing(pair.token, byteArrayOf(0)), files, port)
            try {
                assertThrows(IOException::class.java) { wrong.fetchLayout() }
            } finally { wrong.close() }
            admin("revoke", JSONObject())
            assertEquals(403, transport.fetchLayout().code)
        } finally {
            editorClient.connectionPool.evictAll()
            client?.close()
            if (!agent.isAlive) error("Phone Board exited unexpectedly: ${agent.exitValue()}")
            agent.outputStream.close()
            if (!agent.waitFor(8, TimeUnit.SECONDS)) {
                agent.destroyForcibly().waitFor(4, TimeUnit.SECONDS)
                fail("Agent shutdown timed out")
            }
            assertEquals(0, agent.exitValue())
            PanelCopies(dir).clear()
            File(dir, "profile.db").delete()
            for (name in listOf("panel-resources", "resources")) {
                val folder = File(dir, name)
                folder.listFiles()?.forEach { it.delete() }
                folder.delete()
            }
            dir.delete()
        }
    }

    private fun awaitState(state: () -> JSONObject, check: (JSONObject) -> Boolean): JSONObject {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(4)
        var current = state()
        while (!check(current) && System.nanoTime() < deadline) {
            Thread.sleep(25)
            current = state()
        }
        assertTrue(current.toString(), check(current))
        return current
    }

    private fun verifyScreenReports(transport: PanelTransport, ws: WebSocket, state: () -> JSONObject) {
        fun report(socket: WebSocket, screen: PanelScreenReport, orientation: String): JSONObject {
            assertTrue(socket.send(screen.message()))
            return awaitState(state) { it.optJSONObject("screen")?.optString("orientation") == orientation }
                .getJSONObject("screen")
        }

        val portrait = requireNotNull(PanelScreenReport.measure(1080, 2200, 2.75, PanelInsets(top = 55)))
        val portraitReply = report(ws, portrait, "portrait")
        assertEquals(393, portraitReply.getInt("width"))
        assertEquals(800, portraitReply.getInt("height"))
        assertEquals(2.75, portraitReply.getDouble("density"), 0.0)
        assertEquals(20, portraitReply.getJSONObject("safeInsets").getInt("top"))

        val landscape = requireNotNull(PanelScreenReport.measure(2200, 1080, 2.75, PanelInsets(left = 55)))
        val landscapeReply = report(ws, landscape, "landscape")
        assertEquals(800, landscapeReply.getInt("width"))
        assertEquals(393, landscapeReply.getInt("height"))
        assertEquals(20, landscapeReply.getJSONObject("safeInsets").getInt("left"))

        ws.cancel()
        val disconnected = awaitState(state) { !it.getBoolean("connected") }
        assertTrue(disconnected.isNull("screen"))
        val connected = LinkedBlockingQueue<WebSocket>()
        val next = transport.openEvents(object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: okhttp3.Response) {
                connected.offer(webSocket)
            }
        })
        try {
            assertSame(next, connected.poll(4, TimeUnit.SECONDS))
            val reconnected = awaitState(state) { it.getBoolean("connected") }
            assertTrue(reconnected.isNull("screen"))
            assertEquals(393, report(next, portrait, "portrait").getInt("width"))
        } finally {
            next.cancel()
        }
    }
}
