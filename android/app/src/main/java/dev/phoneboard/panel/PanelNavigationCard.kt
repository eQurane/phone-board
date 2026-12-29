package dev.phoneboard.panel

import org.json.JSONException
import org.json.JSONObject

private val navigationActions = setOf("page", "next", "previous", "togglePin")
private val navigationIcons = setOf("none", "arrowRight", "arrowLeft", "pin")
private val navigationSizes = setOf("small", "medium", "large")

internal fun checkNavigationCard(card: JSONObject, pageIds: Set<String>?) {
    val metric = card.opt("metric")
    if (metric != "navigation.button") {
        if (card.has("navigation")) throw JSONException("Unexpected navigation settings")
        return
    }
    val button = card.getJSONObject("navigation")
    val action = button.opt("action") as? String
    val icon = button.opt("icon") as? String
    val size = button.opt("size") as? String
    val chart = card.opt("chart")
    if (pageIds == null || card.opt("bar") != false || card.has("process") ||
        (card.has("chart") && chart != false) ||
        action == null || action !in navigationActions ||
        icon == null || icon !in navigationIcons ||
        size == null || size !in navigationSizes) {
        throw JSONException("Invalid navigation card")
    }
    if (action == "page") {
        val target = button.opt("targetPageId") as? String
        if (button.length() != 4 || target == null || target !in pageIds) throw JSONException("Invalid target page")
    } else if (button.length() != 3 || button.has("targetPageId")) {
        throw JSONException("Unexpected target page")
    }
}
