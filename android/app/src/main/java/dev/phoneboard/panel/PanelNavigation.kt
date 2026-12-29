package dev.phoneboard.panel

import org.json.JSONException
import org.json.JSONObject

private val indicators = setOf("dots", "numbers", "names")
private val positions = setOf("top", "bottom")
private val visibilityModes = setOf("always", "autoHide", "hidden")
private val placements = setOf("separate", "overlay")

internal fun checkDashboardNavigation(dashboard: JSONObject) {
    if (!dashboard.has("navigation")) return
    val navigation = dashboard.getJSONObject("navigation")
    if (navigation.length() != 6 ||
        navigation.opt("indicator") !in indicators ||
        navigation.opt("position") !in positions ||
        navigation.opt("visibility") !in visibilityModes ||
        navigation.opt("placement") !in placements ||
        navigation.opt("showArrows") !is Boolean ||
        navigation.opt("showCountdown") !is Boolean
    ) {
        throw JSONException("Invalid dashboard navigation")
    }
}
