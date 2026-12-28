package dev.phonebox.panel

import okio.ByteString.Companion.toByteString
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PanelMediaProtocolTest {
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
    fun readOnlyWebViewReportsOnlyMetricsOnTheCurrentPage() {
        val layout = PanelLayout(12L, JSONObject("""{"cards":[
            {"id":"a","metric":"cpu"},
            {"id":"b","metric":"media.player"},
            {"id":"c","metric":"ram"}
        ]}"""))
        val message = JSONObject(requireNotNull(PanelMediaProtocol.request(PanelMediaProtocol.wholePage(layout))))
        assertEquals(12L, message.getLong("version"))
        assertTrue(message.getBoolean("visible"))
        assertEquals("""["a","c"]""", message.getJSONArray("cards").toString())
        assertEquals(message.toString(), PanelMediaProtocol.wholePage(layout, landscape = true))
        layout.json.put("landscape", JSONArray("""[{"id":"d","metric":"gpu"},{"id":"e","metric":"media.mixer"}]"""))
        val rotated = JSONObject(PanelMediaProtocol.wholePage(layout, landscape = true))
        assertEquals("""["d"]""", rotated.getJSONArray("cards").toString())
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
    fun checksSpectrumVisibilityAndAcknowledgmentTypes() {
        val request = validated(JSONObject().put("type", "spectrum").put("visible", true))
        assertTrue(request.getBoolean("visible"))
        assertFalse(JSONObject(PanelMediaProtocol.STOP_SPECTRUM).getBoolean("visible"))
        assertNull(PanelMediaProtocol.request("""{"type":"spectrum","visible":"true"}"""))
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

    @Test
    fun decodesOnlyTaggedSpectrumFramesWithUnsignedBins() {
        val frame = byteArrayOf(1) + ByteArray(32) { (224 + it).toByte() }
        val decoded = JSONObject(requireNotNull(PanelMediaProtocol.spectrum(frame.toByteString())))
        assertEquals("spectrum", decoded.getString("type"))
        val bins = decoded.getJSONArray("bins")
        assertEquals(32, bins.length())
        for (index in 0 until bins.length()) assertEquals(224 + index, bins.getInt(index))

        val unavailable = JSONObject(requireNotNull(PanelMediaProtocol.spectrum(byteArrayOf(1).toByteString())))
        assertEquals(0, unavailable.getJSONArray("bins").length())
        assertNull(PanelMediaProtocol.spectrum(byteArrayOf().toByteString()))
        assertNull(PanelMediaProtocol.spectrum(byteArrayOf(1, 0).toByteString()))
        assertNull(PanelMediaProtocol.spectrum(byteArrayOf(2).toByteString()))
        assertNull(PanelMediaProtocol.spectrum((frame + 0.toByte()).toByteString()))
    }

    private fun command(action: String): JSONObject =
        JSONObject().put("type", "command").put("id", 1).put("version", 3)
            .put("action", action).put("target", "sample-player")

    private fun visibility(cards: JSONArray): JSONObject =
        JSONObject().put("type", "visibility").put("version", 1).put("visible", true).put("cards", cards)

    private fun validated(request: JSONObject): JSONObject =
        JSONObject(requireNotNull(PanelMediaProtocol.request(request.toString())))
}
