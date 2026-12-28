package dev.phonebox.panel

import org.json.JSONException
import org.json.JSONObject

internal fun checkNavigationCard(card: JSONObject, pageIds: Set<String>?) {
    val metric = card.opt("metric")
    if (metric != "navigation.button") {
        if (card.has("navigation")) throw JSONException("Unexpected navigation settings")
        return
    }
    val button = card.getJSONObject("navigation")
    val action = button.opt("action")
    val chart = card.opt("chart")
    if (pageIds == null || card.opt("bar") != false || card.has("process") ||
        (card.has("chart") && chart != false) ||
        action !in setOf("page", "next", "previous", "togglePin") ||
        button.opt("icon") !in setOf("none", "arrowRight", "arrowLeft", "pin") ||
        button.opt("size") !in setOf("small", "medium", "large")) {
        throw JSONException("Invalid navigation card")
    }
    if (action == "page") {
        val target = button.opt("targetPageId") as? String
        if (button.length() != 4 || target == null || target !in pageIds) throw JSONException("Invalid target page")
    } else if (button.length() != 3 || button.has("targetPageId")) {
        throw JSONException("Unexpected target page")
    }
}
