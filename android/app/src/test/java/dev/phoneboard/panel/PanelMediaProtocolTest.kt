package dev.phoneboard.panel

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class PanelMediaProtocolTest {
    @Test
    fun widgetCommandsKeepBothIdsAndNeverOverrideThePublishedStep() {
        val lock = command("lockComputer").put("target", "windows").put("card", "pc")
        assertNull(PanelMediaProtocol.request(lock.toString()))
        assertEquals("lock", validated(lock.put("button", "lock")).getString("button"))
        assertNull(PanelMediaProtocol.request(lock.put("value", 1).toString()))
        val up = command("volumeUp").put("card", "sound").put("button", "plus")
        assertEquals("plus", validated(up).getString("button"))
        assertEquals("sound", validated(up).getString("card"))
        assertNull(PanelMediaProtocol.request(up.put("value", 100).toString()))
        assertNull(PanelMediaProtocol.request(command("pause").put("button", "bad id").toString()))
        val mic = JSONObject("""{"type":"discordCommand","id":2,"version":3,"card":"voice","button":"mic","revision":7,"action":"mute","target":"","value":1}""")
        assertEquals("mic", validated(mic).getString("button"))
    }

    @Test
    fun forwardsKnownCommandsAndValues() {
        for (action in listOf("play", "pause", "previous", "next")) {
            val command = validated(command(action))
            assertEquals(action, command.getString("action"))
            assertEquals(1, command.getInt("id"))
            assertEquals(3L, command.getLong("version"))
            assertEquals("sample-player", command.getString("target"))
            assertFalse(command.has("value"))
        }
        assertEquals(123_456, validated(command("seek").put("value", 123_456)).getInt("value"))
        assertEquals(100, validated(command("volume").put("value", 100)).getInt("value"))
        assertEquals(0, validated(command("mute").put("value", 0)).getInt("value"))
        assertEquals(1, validated(command("mute").put("value", 1)).getInt("value"))
        val maxVersion = 9_007_199_254_740_991L
        assertEquals(maxVersion, validated(command("play").put("version", maxVersion)).getLong("version"))
    }

    @Test
    fun dropsMalformedCommandsBeforeSending() {
        val invalid = listOf(
            command("unknown"),
            command("play").put("id", 0),
            command("play").put("id", "1"),
            command("play").put("id", 1.5),
            JSONObject("""{"type":"command","id":1,"action":"play","target":"sample-player"}"""),
            command("play").put("version", 0),
            command("play").put("version", -1),
            command("play").put("version", "3"),
            command("play").put("version", 3.5),
            command("play").put("version", 9_007_199_254_740_992L),
            command("play").put("target", 42),
            command("play").put("target", "a".repeat(81)),
            command("play").put("value", 1),
            command("seek"),
            command("seek").put("value", -1),
            command("volume").put("value", 101),
            command("volume").put("value", 52.5),
            command("mute").put("value", true),
            command("mute").put("value", 2),
        )
        invalid.forEach { assertNull(it.toString(), PanelMediaProtocol.request(it.toString())) }
        assertNull(PanelMediaProtocol.request("invalid JSON"))
        assertNull(PanelMediaProtocol.request(" ".repeat(1024) + command("play")))
    }

    @Test
    fun readOnlyWebViewReportsMediaAndMetricsOnTheCurrentPage() {
        val layout = PanelLayout(12L, JSONObject("""{"cards":[
            {"id":"a","metric":"cpu"},
            {"id":"b","metric":"media.player"},
            {"id":"c","metric":"ram"},
            {"id":"discord","metric":"discord.voice"}
        ]}"""))
        val message = JSONObject(requireNotNull(PanelMediaProtocol.request(PanelMediaProtocol.wholePage(layout))))
        assertEquals(12L, message.getLong("version"))
        assertTrue(message.getBoolean("visible"))
        assertEquals("""["a","b","c","discord"]""", message.getJSONArray("cards").toString())
        assertEquals(message.toString(), PanelMediaProtocol.wholePage(layout, landscape = true))
        layout.json.put("landscape", JSONArray("""[{"id":"d","metric":"gpu"},{"id":"e","metric":"media.mixer"}]"""))
        val rotated = JSONObject(PanelMediaProtocol.wholePage(layout, landscape = true))
        assertEquals("""["d","e"]""", rotated.getJSONArray("cards").toString())
        assertEquals(message.toString(), PanelMediaProtocol.wholePage(layout))
    }

    @Test
    fun fallbackVisibilityUsesTheFirstPageOfTheCurrentDashboard() {
        val json = JSONObject("""
            {"dashboards":{"portrait":{"pages":[{"cards":[{"id":"cpu","metric":"cpu"},{"id":"next","metric":"navigation.button"}]},
            {"cards":[{"id":"ram","metric":"ram"}]}]},"landscape":{"pages":[{"cards":[]}]}}}
        """.trimIndent())
        val layout = PanelLayout(12L, json)
        assertEquals("""["cpu"]""", JSONObject(PanelMediaProtocol.wholePage(layout)).getJSONArray("cards").toString())
        assertEquals("[]", JSONObject(PanelMediaProtocol.wholePage(layout, true)).getJSONArray("cards").toString())
    }

    @Test
    fun previousAgentCanDisplaySupportedCardsWhileThePcIsBeingUpdated() {
        val json = JSONObject("""{"version":4,"dashboards":{
            "portrait":{"pages":[{"id":"overview","name":"Обзор","cards":[
              {"id":"old","metric":"cpu.model","label":"Модель","bar":false,"color":"#abcdef"},
              {"id":"live","metric":"cpu","label":"CPU","bar":true,"color":"#abcdef"}
            ],"responsiveOrder":["live","old"]}]},
            "landscape":{"pages":[{"id":"music","name":"Музыка","cards":[
              {"id":"audio","metric":"media.spectrum","label":"Звук","bar":false,"color":"#abcdef"}
            ]}]}
        }}""")
        val layout = PanelLayout.fromPreviousAgent(json, supportsDiscord = false)
        assertEquals(1, layout.firstPageCards(false).length())
        assertEquals("live", layout.firstPageCards(false).getJSONObject(0).getString("id"))
        assertEquals(0, layout.firstPageCards(true).length())
    }

    @Test
    fun validatesDiscordMetricsAndPartsInBothOrientations() {
        val metrics = listOf("voice", "controls", "members", "volume", "mute", "deaf", "disconnect", "channel", "connection", "profile")
        fun card(id: String, metric: String): JSONObject = JSONObject()
            .put("id", id).put("metric", metric).put("label", id).put("color", "#70e3ba").put("bar", false)
        val cards = metrics.map { card(it, "discord.$it") }
        val portrait = card("cpu", "cpu")
        val pages = JSONObject("""{"version":3,"dashboards":{
            "portrait":{"pages":[{"id":"overview","name":"Обзор","cards":[]}]},
            "landscape":{"pages":[{"id":"wide","name":"Обзор","cards":[]}]}
        }}""")
        val dashboards = pages.getJSONObject("dashboards")
        dashboards.getJSONObject("portrait").getJSONArray("pages").getJSONObject(0).put("cards", JSONArray().put(portrait))
        val wide = dashboards.getJSONObject("landscape").getJSONArray("pages").getJSONObject(0)
        for (retired in cards.drop(1) + listOf(card("audio", "media.spectrum"), card("model", "gpu.model"))) {
            wide.put("cards", JSONArray().put(retired))
            assertThrows(JSONException::class.java) { PanelLayout.decode(pages, paged = true, supportsDiscord = true) }
        }
        wide.put("cards", JSONArray().put(cards.first()))
        val voice = cards.first()
        val order = JSONArray(listOf("profile", "members", "controls", "channel", "connection", "volume"))
        voice.put("parts", order)
        val parsed = PanelLayout.decode(pages, paged = true, supportsDiscord = true)
        assertEquals(order.toString(), parsed.firstPageCards(true).getJSONObject(0).getJSONArray("parts").toString())
        assertThrows(JSONException::class.java) { PanelLayout.decode(pages, paged = true) }
        val legacy = JSONObject().put("version", 3).put("cards", JSONArray().put(portrait)).put("landscape", JSONArray(cards))
        assertThrows(JSONException::class.java) { PanelLayout.decode(legacy, paged = false) }

        val invalidParts = listOf(
            JSONArray(), JSONArray(listOf("channel", "channel")), JSONArray(listOf("unknown")),
            JSONArray(listOf(1)), JSONArray((0..6).map { "channel" }), JSONObject.NULL, "channel",
        )
        invalidParts.forEach {
            voice.put("parts", it)
            assertThrows(voice.toString(), JSONException::class.java) {
                PanelLayout.decode(pages, paged = true, supportsDiscord = true)
            }
        }
        voice.remove("parts")
        voice.put("metric", "discord.unknown")
        assertThrows(JSONException::class.java) { PanelLayout.decode(pages, paged = true, supportsDiscord = true) }
        voice.put("metric", "discord.voice")
        assertEquals(3L, PanelLayout.decode(pages, paged = true, supportsDiscord = true).version)
        wide.put("cards", JSONArray().put(card("player", "media.player").put("parts", order)))
        assertThrows(JSONException::class.java) { PanelLayout.decode(pages, paged = true, supportsDiscord = true) }
        wide.put("cards", JSONArray())
        assertEquals(3L, PanelLayout.decode(pages, paged = true).version)
        legacy.remove("landscape")
        assertEquals(3L, PanelLayout.decode(legacy, paged = false).version)
        portrait.put("parts", order)
        assertThrows(JSONException::class.java) { PanelLayout.decode(pages, paged = true, supportsDiscord = true) }
    }

    @Test
    fun forwardsDiscordCommandsWithValidatedActionFields() {
        val member = "123456789012345678"
        val commands = listOf(
            discordCommand("mute", "", 1), discordCommand("deaf", "", 0), discordCommand("disconnect", "", 0),
            discordCommand("volume", "", 200), discordCommand("memberMute", member, 1),
            discordCommand("memberVolume", member, 200),
        )
        commands.forEach { command ->
            command.put("ignored", "ignored")
            val sent = validated(command)
            command.remove("ignored")
            assertEquals(command.toString(), sent.toString())
            assertNull(PanelMediaProtocol.request(command.toString(), supportsDiscord = false))
        }
        assertEquals("command", JSONObject(requireNotNull(PanelMediaProtocol.request(
            command("play").toString(), supportsDiscord = false,
        ))).getString("type"))
    }

    @Test
    fun rejectsMalformedDiscordCommands() {
        val invalid = listOf(
            discordCommand("join", "", 0), discordCommand("mute", "1", 1), discordCommand("deaf", "", 2),
            discordCommand("disconnect", "", 1), discordCommand("volume", "", 201),
            discordCommand("volume", "", -1), discordCommand("memberMute", "", 1),
            discordCommand("memberMute", "１２", 1), discordCommand("memberMute", "1", 2),
            discordCommand("memberVolume", "1".repeat(21), 200), discordCommand("memberVolume", "1", 201),
            discordCommand("mute", "", 1).put("card", "voice_card"),
            discordCommand("mute", "", 1).put("id", 0), discordCommand("mute", "", 1).put("id", 9_007_199_254_740_992L),
            discordCommand("mute", "", 1).put("version", 0), discordCommand("mute", "", 1).put("revision", -1),
            discordCommand("mute", "", 1).put("revision", "4"), discordCommand("mute", "", 1).put("value", true),
        )
        invalid.forEach { assertNull(it.toString(), PanelMediaProtocol.request(it.toString(), supportsDiscord = true)) }
    }

    @Test
    fun acceptsOnlyCurrentDiscordSnapshotsWithBoundedCollections() {
        val event = JSONObject("""{"type":"discord","version":3,"discord":{
            "status":"connected","revision":4,"channel":"Общий","mute":false,"deaf":false,"volume":200,
            "username":"Игрок","guild":null,"elapsed":5,"ping":12.5,"averagePing":23,"pings":[3,4.5],"members":[]
        }}""")
        val state = event.getJSONObject("discord")
        fun member(id: Int) = JSONObject("""{"id":"$id","name":"Участник","self":false,"bot":false,
            "speaking":true,"mute":false,"deaf":false,"localMute":false,"volume":200}""")
        val members = JSONArray((1..64).map(::member))
        val pings = JSONArray((1..20).toList())
        state.put("members", members).put("pings", pings).put("memberCount", 64)
        assertTrue(PanelMediaProtocol.validDiscord(event, 3))
        assertFalse(PanelMediaProtocol.validDiscord(event, 2))
        members.put(member(65))
        assertFalse(PanelMediaProtocol.validDiscord(event, 3))
        state.put("members", JSONArray().put(member(1).put("localMute", 1)))
        assertFalse(PanelMediaProtocol.validDiscord(event, 3))
        state.put("members", JSONArray())
        pings.put(21)
        assertFalse(PanelMediaProtocol.validDiscord(event, 3))
        state.put("pings", JSONArray().put(-1))
        assertFalse(PanelMediaProtocol.validDiscord(event, 3))
        state.put("pings", JSONArray()).put("username", "a".repeat(129))
        assertFalse(PanelMediaProtocol.validDiscord(event, 3))
        state.put("username", JSONObject.NULL)
        assertTrue(PanelMediaProtocol.validDiscord(event, 3))
        state.remove("username")
        assertFalse(PanelMediaProtocol.validDiscord(event, 3))
    }

    @Test
    fun rejectsRemovedSubscriptionAndChecksAcknowledgmentTypes() {
        assertNull(PanelMediaProtocol.request("""{"type":"spectrum","visible":true}"""))
        assertTrue(PanelMediaProtocol.validAck(JSONObject("""{"type":"ack","id":17,"ok":false}""")))
        assertFalse(PanelMediaProtocol.validAck(JSONObject("""{"type":"ack","id":"17","ok":true}""")))
        assertFalse(PanelMediaProtocol.validAck(JSONObject("""{"type":"ack","id":17,"ok":"false"}""")))
    }

    @Test
    fun forwardsVisibleCardsAndAllowsAnEmptyList() {
        val maxVersion = 9_007_199_254_740_991L
        val cards = (0 until 12).map { "A".repeat(45) + "-" + it.toString(36) }
        val request = validated(visibility(JSONArray(cards)).put("version", maxVersion).put("ignored", true))
        assertEquals("visibility", request.getString("type"))
        assertEquals(maxVersion, request.getLong("version"))
        assertTrue(request.getBoolean("visible"))
        for ((index, id) in cards.withIndex()) assertEquals(id, request.getJSONArray("cards").getString(index))
        assertFalse(request.has("ignored"))
        assertEquals(0, validated(visibility(JSONArray())).getJSONArray("cards").length())
        val stop = JSONObject(requireNotNull(PanelMediaProtocol.request(PanelMediaProtocol.stopVisibility(4))))
        assertEquals(4L, stop.getLong("version"))
        assertFalse(stop.getBoolean("visible"))
        assertEquals(0, stop.getJSONArray("cards").length())
    }

    @Test
    fun forwardsBothPagesWithMaximumLengthCardIds() {
        val cards = (0 until 24).map { "A".repeat(45) + "-" + it.toString(36) }
        val report = visibility(JSONArray(cards)).put("version", 9_007_199_254_740_991L)
        assertTrue(report.toString().length > 1024)
        val forwarded = validated(report).getJSONArray("cards")
        assertEquals(cards, (0 until forwarded.length()).map(forwarded::getString))
    }

    @Test
    fun rejectsInvalidVisibilityReports() {
        val validCards = JSONArray(listOf("cpu"))
        val invalid = listOf(
            visibility(validCards).put("version", 0),
            visibility(validCards).put("version", -1),
            visibility(validCards).put("version", "3"),
            visibility(validCards).put("version", 3.25),
            visibility(validCards).put("version", 9_007_199_254_740_992L),
            visibility(validCards).put("visible", "true"),
            visibility(validCards).put("cards", "cpu"),
            visibility(JSONArray(listOf("cpu", "cpu"))),
            visibility(JSONArray(listOf(""))),
            visibility(JSONArray(listOf("ram_used"))),
            visibility(JSONArray(listOf("память"))),
            visibility(JSONArray(listOf("a".repeat(48)))),
            visibility(JSONArray(listOf(1))),
            visibility(JSONArray((0 until 25).map { "card-$it" })),
        )
        invalid.forEach { assertNull(it.toString(), PanelMediaProtocol.request(it.toString())) }
        assertNull(PanelMediaProtocol.request("""{"type":"visibility","visible":true,"cards":[]}"""))
        assertNull(PanelMediaProtocol.request("""{"type":"visibility","version":1,"cards":[]}"""))
        assertNull(PanelMediaProtocol.request("""{"type":"visibility","version":1,"visible":true}"""))
    }

    private fun command(action: String): JSONObject =
        JSONObject().put("type", "command").put("id", 1).put("version", 3)
            .put("action", action).put("target", "sample-player")

    private fun discordCommand(action: String, target: String, value: Int): JSONObject =
        JSONObject().put("type", "discordCommand").put("id", 5).put("version", 3).put("card", "discord-card")
            .put("revision", 4).put("action", action).put("target", target).put("value", value)

    private fun visibility(cards: JSONArray): JSONObject =
        JSONObject().put("type", "visibility").put("version", 1).put("visible", true).put("cards", cards)

    private fun validated(request: JSONObject): JSONObject =
        JSONObject(requireNotNull(PanelMediaProtocol.request(request.toString(), supportsDiscord = true)))
}
