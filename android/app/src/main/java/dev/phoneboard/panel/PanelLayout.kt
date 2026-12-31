package dev.phoneboard.panel

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

// Protocol 9 keeps temporary versions disjoint from publication numbers.
internal val Long.isLive: Boolean get() = this >= (1L shl 52)
internal fun Long.olderThan(other: Long) = isLive == other.isLive && this < other

internal data class PanelLayout(val version: Long, val json: JSONObject, val resources: Set<String> = emptySet()) {
    fun firstPageCards(landscape: Boolean): JSONArray {
        val orientation = if (landscape) "landscape" else "portrait"
        if (json.has("dashboards")) {
            return json.getJSONObject("dashboards").getJSONObject(orientation)
                .getJSONArray("pages").getJSONObject(0).getJSONArray("cards")
        }
        return (if (landscape) json.optJSONArray("landscape") else null) ?: json.getJSONArray("cards")
    }

    companion object {
        private val identifier = Regex("[A-Za-z0-9-]{1,47}")

        private val transitionEffects = setOf("fade", "slide", "none")

        // During a rolling upgrade only the agent owns the persisted migration.
        // Filter the response in memory while still talking to a 0.6 agent.
        private val readyCards = setOf(
            "cpu", "gpu", "gpu.temp", "gpu.used", "ram", "ram.used",
            "disk.percent", "disk.read", "disk.write", "net.rx", "net.tx",
            "processes.cpu", "processes.ram", "process.watch", "media.player",
            "media.mixer", "discord.voice", "navigation.button",
        )

        fun fromPreviousAgent(json: JSONObject, supportsDiscord: Boolean): PanelLayout {
            val dashboards = json.getJSONObject("dashboards")
            for (orientation in listOf("portrait", "landscape")) {
                val pages = dashboards.getJSONObject(orientation).getJSONArray("pages")
                for (index in 0 until pages.length()) {
                    val page = pages.getJSONObject(index)
                    val cards = page.getJSONArray("cards")
                    val removed = mutableSetOf<String>()
                    for (i in cards.length() - 1 downTo 0) {
                        val card = cards.getJSONObject(i)
                        if (card.getString("metric") !in readyCards) {
                            removed.add(card.getString("id"))
                            cards.remove(i)
                        }
                    }
                    val order = page.optJSONArray("responsiveOrder") ?: continue
                    for (i in order.length() - 1 downTo 0) {
                        if (order.getString(i) in removed) order.remove(i)
                    }
                }
            }
            return decode(json, paged = true, supportsDiscord = supportsDiscord)
        }

        fun decode(json: JSONObject, paged: Boolean, supportsDiscord: Boolean = false): PanelLayout {
            val version = when (val raw = json.opt("version")) {
                is Int -> raw.toLong()
                is Long -> raw
                else -> 0L
            }
            if (version !in 1L..9_007_199_254_740_991L) throw JSONException("Invalid publication version")
            val cardIds = mutableSetOf<String>()
            val resources = mutableSetOf<String>()
            if (paged) {
                val dashboards = json.getJSONObject("dashboards")
                if (dashboards.length() != 2 || json.has("cards") || json.has("landscape")) {
                    throw JSONException("Invalid dashboard layout")
                }
                val pageIds = mutableSetOf<String>()
                for (orientation in listOf("portrait", "landscape")) {
                    val dashboard = dashboards.getJSONObject(orientation)
                    checkDashboardWorkspace(dashboard)
                    checkDashboardNavigation(dashboard)
                    if (dashboard.has("rotation")) {
                        val rotation = dashboard.getJSONObject("rotation")
                        val hasPause = rotation.has("interactionPauseSeconds")
                        val pause = rotation.opt("interactionPauseSeconds") as? Int
                        val expectedKeys = if (hasPause) 2 else 1
                        if (rotation.length() != expectedKeys || rotation.opt("enabled") !is Boolean ||
                            (hasPause && (pause == null || pause !in 0..3600))) {
                            throw JSONException("Invalid dashboard rotation")
                        }
                    }

                    if (dashboard.has("transition")) {
                        val transition = dashboard.getJSONObject("transition")
                        val effect = transition.opt("effect") as? String
                        val duration = transition.opt("durationMs") as? Int
                        if (transition.length() != 2 || effect == null || effect !in transitionEffects ||
                            duration == null || duration !in 100..2000) {
                            throw JSONException("Invalid dashboard transition")
                        }
                    }
                    val pages = dashboard.getJSONArray("pages")
                    if (pages.length() !in 1..32) throw JSONException("Invalid page count")
                    val dashboardPageIds = mutableSetOf<String>()
                    for (index in 0 until pages.length()) {
                        dashboardPageIds.add(checkId(pages.getJSONObject(index), pageIds))
                    }
                    for (index in 0 until pages.length()) {
                        val page = pages.getJSONObject(index)
                        val name = page.opt("name") as? String ?: throw JSONException("Missing page name")
                        if (name.isBlank() || name.codePointCount(0, name.length) > 64 ||
                            name.any { Character.isISOControl(it) }) throw JSONException("Invalid page name")
                        checkPageCanvas(page)
                        checkPageAppearance(page)
                        if (page.has("rotation")) {
                            val rotation = page.getJSONObject("rotation")
                            val duration = rotation.opt("durationSeconds") as? Int
                            if (rotation.length() != 2 || rotation.opt("included") !is Boolean ||
                                duration == null || duration !in 1..3600) {
                                throw JSONException("Invalid page rotation")
                            }
                        }
                        val cards = page.getJSONArray("cards")
                        checkCards(cards, cardIds, allowEmpty = true, pageIds = dashboardPageIds,
                            supportsDiscord = supportsDiscord, resources = resources)
                        checkPlacement(cards, if (page.has("canvas")) 1 else 150)
                        checkResponsiveOrder(page, cards)
                    }
                }
            } else {
                if (json.has("dashboards")) throw JSONException("Unexpected dashboard layout")
                checkCards(json.getJSONArray("cards"), cardIds, allowEmpty = false)
                if (json.has("landscape")) checkCards(json.getJSONArray("landscape"), cardIds, allowEmpty = false)
            }
            return PanelLayout(version, json, resources)
        }

        private fun checkId(item: JSONObject, seen: MutableSet<String>): String {
            val id = item.opt("id") as? String ?: throw JSONException("Missing identifier")
            if (!identifier.matches(id) || !seen.add(id)) throw JSONException("Invalid or duplicate identifier")
            return id
        }

        private fun checkPlacement(cards: JSONArray, minimum: Int) {
            val positioned = cards.optJSONObject(0)?.has("rect") == true
            for (index in 0 until cards.length()) {
                val card = cards.getJSONObject(index)
                if (card.has("rect") != positioned) throw JSONException("Mixed card placement")
                if (!positioned) continue
                val rect = card.getJSONObject("rect")
                fun validAxis(offset: String, size: String): Boolean {
                    val start = rect.opt(offset) as? Int ?: return false
                    val length = rect.opt(size) as? Int ?: return false
                    return length in minimum..1000 && start in 0..(1000 - length)
                }
                if (rect.length() != 4 || !validAxis("x", "w") || !validAxis("y", "h")) {
                    throw JSONException("Invalid card rectangle")
                }
            }
        }

        private fun checkWidget(widget: JSONObject, resources: MutableSet<String>) {
            checkId(widget, mutableSetOf())
            if (widget.getInt("width") !in 1..8192 || widget.getInt("height") !in 1..8192 ||
                widget.getString("name").isBlank() || widget.opt("mode") !in setOf(null, "fit", "stretch", "responsive")
            ) throw JSONException("Invalid widget")
            val layers = widget.getJSONArray("layers")
            val ids = mutableSetOf<String>()
            val containers = mutableSetOf<String>()
            val parents = mutableMapOf<String, String>()
            val hidden = mutableSetOf<String>()
            val files = mutableMapOf<String, String>()
            for (i in 0 until layers.length()) {
                val layer = layers.getJSONObject(i)
                val id = checkId(layer, ids)
                if (layer.getInt("w") !in 1..8192 || layer.getInt("h") !in 1..8192 ||
                    layer.optJSONArray("open") == null ||
                    listOf("hidden", "locked", "clip", "wrap").any { layer.has(it) && layer.opt(it) !is Boolean }
                ) throw JSONException("Invalid widget layer")
                if (layer.getString("kind") in setOf("group", "row", "column")) containers.add(id)
                if (layer.has("parent")) parents[id] = layer.getString("parent")
                if (layer.optBoolean("hidden")) hidden.add(id)
                val kind = layer.getString("kind")
                val image = kind == "image" || kind == "icon"
                if (image || layer.has("resource")) {
                    val key = layer.getString("resource")
                    val mime = PanelResources.mime(key) ?: throw JSONException("Invalid resource")
                    if (image != mime.startsWith("image/") || !image && kind != "text" && kind != "value") {
                        throw JSONException("Incompatible resource")
                    }
                    files[id] = key
                }
            }
            for (id in ids) {
                var visible = id !in hidden
                var depth = 0
                var parent = parents[id]
                while (parent != null) {
                    if (parent !in containers || ++depth > 64) throw JSONException("Invalid widget tree")
                    if (parent in hidden) visible = false
                    parent = parents[parent]
                }
                if (visible) files[id]?.let(resources::add)
            }
        }

        private fun checkCards(
            cards: JSONArray, seen: MutableSet<String>, allowEmpty: Boolean,
            pageIds: Set<String>? = null, supportsDiscord: Boolean = false,
            resources: MutableSet<String> = mutableSetOf(),
        ) {
            if (cards.length() > 12 || (!allowEmpty && cards.length() == 0)) throw JSONException("Invalid card count")
            for (index in 0 until cards.length()) {
                val card = cards.getJSONObject(index)
                checkId(card, seen)
                if (card.opt("metric") !is String || card.opt("label") !is String ||
                    card.opt("color") !is String || card.opt("bar") !is Boolean) throw JSONException("Invalid card")
                if (card.getString("metric") == "widget") {
                    if (pageIds == null) throw JSONException("Missing pages for widget")
                    checkWidget(card.getJSONObject("widget"), resources)
                } else if (card.getString("metric") !in readyCards || card.has("widget") || card.has("overrides")) {
                    throw JSONException("Unsupported card")
                }
                if (!PanelMediaProtocol.validDiscordCard(card, supportsDiscord)) throw JSONException("Invalid Discord card")
                checkNavigationCard(card, pageIds)
            }
        }
    }
}
