package dev.phoneboard.panel

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

internal object PanelMediaProtocol {
    const val MAX_EVENT_LENGTH = 384 * 1024
    private const val MAX_REQUEST_LENGTH = 1024
    // 24 card IDs of 47 ASCII characters plus JSON framing and the version.
    private const val MAX_VISIBILITY_LENGTH = 1280
    private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L
    private const val MAX_VISIBLE_CARDS = 24
    private const val MAX_DISCORD_MEMBERS = 64
    private const val MAX_DISCORD_PINGS = 20
    private const val MAX_DISCORD_NAME = 128
    private val cardId = Regex("[A-Za-z0-9-]{1,47}")
    private val memberId = Regex("[0-9]{1,20}")
    private val discordParts = setOf("channel", "controls", "members", "volume", "profile", "connection")
    private val discordStatuses = setOf("disabled", "waiting", "authorizing", "connected", "denied", "unavailable", "error")
    private val discordMemberFlags = listOf("self", "bot", "speaking", "mute", "deaf", "localMute")

    fun request(text: String, supportsDiscord: Boolean = false): String? {
        return parseRequest(text)?.let { request(it, supportsDiscord) }
    }

    fun parseRequest(text: String): JSONObject? {
        if (text.length > MAX_VISIBILITY_LENGTH) return null
        val request = parse(text) ?: return null
        return request.takeIf { text.length <= MAX_REQUEST_LENGTH || it.opt("type") == "visibility" }
    }

    fun request(request: JSONObject, supportsDiscord: Boolean): String? {
        return when (request.opt("type")) {
            "command" -> command(request)
            "discordCommand" -> if (supportsDiscord) discordCommand(request) else null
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

    fun validDiscordCard(card: JSONObject, supportsDiscord: Boolean): Boolean {
        val metric = card.getString("metric")
        if (metric.startsWith("discord.") && (!supportsDiscord || metric != "discord.voice")) return false
        if (card.has("parts")) {
            return metric == "discord.voice" && validDiscordParts(card.optJSONArray("parts"))
        }
        return true
    }

    private fun validDiscordParts(parts: JSONArray?): Boolean {
        if (parts == null || parts.length() !in 1..discordParts.size) return false
        val seen = mutableSetOf<String>()
        for (index in 0 until parts.length()) {
            val part = parts.opt(index) as? String ?: return false
            if (part !in discordParts || !seen.add(part)) return false
        }
        return true
    }

    fun validDiscord(event: JSONObject, version: Long): Boolean {
        if (event.opt("version").integer() != version) return false
        val state = event.optJSONObject("discord") ?: return false
        val status = state.opt("status") as? String ?: return false
        if (status !in discordStatuses || state.opt("revision").integer()?.let { it in 0..MAX_SAFE_INTEGER } != true) {
            return false
        }
        if (!state.nullable("channel") { it.discordName() } ||
            !state.nullable("username") { it.discordName() } ||
            !state.nullable("guild") { it.discordName() } ||
            !state.nullable("mute") { it is Boolean } ||
            !state.nullable("deaf") { it is Boolean } ||
            !state.nullable("volume") { it.discordVolume() } ||
            !state.nullable("elapsed") { it.integer()?.let { time -> time in 0..MAX_SAFE_INTEGER } == true } ||
            !state.nullable("ping") { it.discordPing() } ||
            !state.nullable("averagePing") { it.discordPing() }
        ) return false
        val pings = state.optJSONArray("pings") ?: return false
        if (pings.length() > MAX_DISCORD_PINGS || (0 until pings.length()).any { !pings.opt(it).discordPing() }) {
            return false
        }
        val members = state.optJSONArray("members") ?: return false
        if (members.length() > MAX_DISCORD_MEMBERS) return false
        val memberCount = state.opt("memberCount").integer()
        if (state.has("memberCount") && (memberCount == null || memberCount !in 0L..MAX_DISCORD_MEMBERS.toLong())) {
            return false
        }
        val ids = mutableSetOf<String>()
        for (index in 0 until members.length()) {
            val member = members.optJSONObject(index) ?: return false
            val id = member.opt("id") as? String ?: return false
            if (!memberId.matches(id) || !ids.add(id) || !member.opt("name").discordName() ||
                !member.opt("volume").discordVolume() || discordMemberFlags.any { member.opt(it) !is Boolean }
            ) return false
        }
        return true
    }

    fun stopVisibility(version: Long): String = visibilityMessage(version, false, JSONArray())

    fun wholePage(layout: PanelLayout, landscape: Boolean = false): String {
        val ids = JSONArray()
        val cards = layout.firstPageCards(landscape)
        for (index in 0 until cards.length()) {
            val card = cards.getJSONObject(index)
            val metric = card.getString("metric")
            if (metric != "navigation.button") ids.put(card.getString("id"))
        }
        return visibilityMessage(layout.version, true, ids)
    }

    private fun command(request: JSONObject): String? {
        val id = request.opt("id").integer()?.takeIf { it in 1..MAX_SAFE_INTEGER } ?: return null
        val version = request.opt("version").integer()?.takeIf { it in 1..MAX_SAFE_INTEGER } ?: return null
        val action = request.opt("action") as? String ?: return null
        val target = request.opt("target") as? String ?: return null
        if (target.codePointCount(0, target.length) > 80) return null
        val card = request.opt("card") as? String
        val button = request.opt("button") as? String
        if (request.has("card") && (card == null || !cardId.matches(card))) return null
        if (request.has("button") && (card == null || button == null || !cardId.matches(button))) return null
        val value = request.opt("value").integer()
        val allowed = when (action) {
            "play", "pause", "previous", "next" -> !request.has("value")
            "seek" -> button == null && value != null && value in 0..MAX_SAFE_INTEGER
            "volume" -> button == null && value != null && value in 0..100
            "lockComputer" -> button != null && target == "windows" && !request.has("value")
            "volumeUp", "volumeDown", "unmute" -> button != null && !request.has("value")
            "mute" -> if (button == null) value == 0L || value == 1L else !request.has("value")
            else -> false
        }
        if (!allowed) return null
        val command = JSONObject().put("type", "command").put("id", id)
            .put("version", version).put("action", action).put("target", target)
        if (value != null) command.put("value", value)
        if (card != null) command.put("card", card)
        if (button != null) command.put("button", button)
        return command.toString()
    }

    private fun discordCommand(request: JSONObject): String? {
        val id = request.opt("id").integer()?.takeIf { it in 1..MAX_SAFE_INTEGER } ?: return null
        val version = request.opt("version").integer()?.takeIf { it in 1..MAX_SAFE_INTEGER } ?: return null
        val revision = request.opt("revision").integer()?.takeIf { it in 0..MAX_SAFE_INTEGER } ?: return null
        val card = request.opt("card") as? String ?: return null
        if (!cardId.matches(card)) return null
        val action = request.opt("action") as? String ?: return null
        val target = request.opt("target") as? String ?: return null
        val value = request.opt("value").integer() ?: return null
        val allowed = when (action) {
            "mute", "deaf" -> target.isEmpty() && value in 0..1
            "disconnect" -> target.isEmpty() && value == 0L
            "volume" -> target.isEmpty() && value in 0..200
            "memberMute" -> memberId.matches(target) && value in 0..1
            "memberVolume" -> memberId.matches(target) && value in 0..200
            else -> false
        }
        if (!allowed) return null
        val command = JSONObject().put("type", "discordCommand").put("id", id).put("version", version)
            .put("card", card).put("revision", revision).put("action", action).put("target", target)
            .put("value", value)
        if (request.has("button")) {
            val button = request.opt("button") as? String ?: return null
            if (!cardId.matches(button) || action !in setOf("mute", "deaf", "disconnect")) return null
            command.put("button", button)
        }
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

    private inline fun JSONObject.nullable(key: String, valid: (Any?) -> Boolean): Boolean =
        has(key) && (isNull(key) || valid(opt(key)))

    private fun Any?.discordName(): Boolean = this is String && codePointCount(0, length) <= MAX_DISCORD_NAME

    private fun Any?.discordVolume(): Boolean = integer()?.let { it in 0..200 } == true

    private fun Any?.discordPing(): Boolean = this is Number && toDouble() in 0.0..Double.MAX_VALUE

    private fun Any?.integer(): Long? = when (this) {
        is Int -> toLong()
        is Long -> this
        else -> null
    }
}
