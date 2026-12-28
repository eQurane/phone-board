package dev.phonebox.panel

import okio.ByteString
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

internal object PanelMediaProtocol {
    const val MAX_EVENT_LENGTH = 384 * 1024
    const val STOP_SPECTRUM = """{"type":"spectrum","visible":false}"""
    private const val MAX_REQUEST_LENGTH = 1024
    // 24 card IDs of 47 ASCII characters plus JSON framing and the version.
    private const val MAX_VISIBILITY_LENGTH = 1280
    private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L
    private const val SPECTRUM_TAG: Byte = 1
    private const val SPECTRUM_BINS = 32
    private const val MAX_VISIBLE_CARDS = 24
    private val cardId = Regex("[A-Za-z0-9-]{1,47}")

    fun request(text: String): String? {
        return parseRequest(text)?.let(::request)
    }

    fun parseRequest(text: String): JSONObject? {
        if (text.length > MAX_VISIBILITY_LENGTH) return null
        val request = parse(text) ?: return null
        return request.takeIf { text.length <= MAX_REQUEST_LENGTH || it.opt("type") == "visibility" }
    }

    fun request(request: JSONObject): String? {
        return when (request.opt("type")) {
            "command" -> command(request)
            "spectrum" -> (request.opt("visible") as? Boolean)?.let { visible ->
                JSONObject().put("type", "spectrum").put("visible", visible).toString()
            }
            "visibility" -> visibility(request)
            else -> null
        }
    }

    fun parse(text: String): JSONObject? =
        try {
            JSONObject(text)
        } catch (_: JSONException) {
            null
        }

    fun validAck(event: JSONObject): Boolean =
        event.opt("id").integer()?.let { it in 1..MAX_SAFE_INTEGER } == true &&
            event.opt("ok") is Boolean

    fun validOpenPage(event: JSONObject, layout: PanelLayout): Boolean {
        if (event.opt("version").integer() != layout.version) return false
        val orientation = event.opt("orientation") as? String ?: return false
        if (orientation != "portrait" && orientation != "landscape") return false
        val pageId = event.opt("pageId") as? String ?: return false
        val pages = layout.json.optJSONObject("dashboards")?.optJSONObject(orientation)
            ?.optJSONArray("pages") ?: return false
        return (0 until pages.length()).any { pages.getJSONObject(it).getString("id") == pageId }
    }

    fun stopVisibility(version: Long): String = visibilityMessage(version, false, JSONArray())

    fun wholePage(layout: PanelLayout, landscape: Boolean = false): String {
        val ids = JSONArray()
        val cards = layout.firstPageCards(landscape)
        for (index in 0 until cards.length()) {
            val card = cards.getJSONObject(index)
            val metric = card.getString("metric")
            if (!metric.startsWith("media.") && metric != "navigation.button") ids.put(card.getString("id"))
        }
        return visibilityMessage(layout.version, true, ids)
    }

    fun spectrum(frame: ByteString): String? {
        if (frame.size != 1 && frame.size != SPECTRUM_BINS + 1) return null
        if (frame[0] != SPECTRUM_TAG) return null
        val bins = JSONArray()
        for (index in 1 until frame.size) bins.put(frame[index].toInt() and 0xff)
        return JSONObject().put("type", "spectrum").put("bins", bins).toString()
    }

    private fun command(request: JSONObject): String? {
        val id = request.opt("id").integer()?.takeIf { it in 1..MAX_SAFE_INTEGER } ?: return null
        val version = request.opt("version").integer()?.takeIf { it in 1..MAX_SAFE_INTEGER } ?: return null
        val action = request.opt("action") as? String ?: return null
        val target = request.opt("target") as? String ?: return null
        if (target.codePointCount(0, target.length) > 80) return null
        val value = request.opt("value").integer()
        val allowed = when (action) {
            "play", "pause", "previous", "next" -> !request.has("value")
            "seek" -> value != null && value in 0..MAX_SAFE_INTEGER
            "volume" -> value != null && value in 0..100
            "mute" -> value == 0L || value == 1L
            else -> false
        }
        if (!allowed) return null
        val command = JSONObject().put("type", "command").put("id", id)
            .put("version", version).put("action", action).put("target", target)
        if (value != null) command.put("value", value)
        return command.toString()
    }

    private fun visibility(request: JSONObject): String? {
        val version = request.opt("version").integer()?.takeIf { it in 1..MAX_SAFE_INTEGER } ?: return null
        val visible = request.opt("visible") as? Boolean ?: return null
        val cards = request.optJSONArray("cards") ?: return null
        if (cards.length() > MAX_VISIBLE_CARDS) return null
        val seen = mutableSetOf<String>()
        for (index in 0 until cards.length()) {
            val id = cards.opt(index) as? String ?: return null
            if (!cardId.matches(id) || !seen.add(id)) return null
        }
        return visibilityMessage(version, visible, cards)
    }

    private fun visibilityMessage(version: Long, visible: Boolean, cards: JSONArray): String =
        JSONObject().put("type", "visibility").put("version", version)
            .put("visible", visible).put("cards", cards).toString()

    private fun Any?.integer(): Long? = when (this) {
        is Int -> toLong()
        is Long -> this
        else -> null
    }
}
