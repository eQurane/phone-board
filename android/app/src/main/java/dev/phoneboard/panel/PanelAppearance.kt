package dev.phoneboard.panel

import org.json.JSONException
import org.json.JSONObject

internal fun checkDashboardWorkspace(dashboard: JSONObject) {
    if (!dashboard.has("workspace")) return
    val workspace = dashboard.getJSONObject("workspace")
    if (workspace.length() != 7 || workspace.opt("showBrand") !is Boolean ||
        workspace.opt("showStatus") !is Boolean || workspace.opt("showPageName") !is Boolean ||
        workspace.opt("avoidCutout") !is Boolean || !workspace.boundedInteger("padding", 64) ||
        !workspace.boundedInteger("gap", 64) || !workspace.boundedInteger("cardRadius", 48)
    ) throw JSONException("Invalid dashboard workspace")
}

internal fun checkPageAppearance(page: JSONObject) {
    if (!page.has("appearance")) return
    val appearance = page.getJSONObject("appearance")
    if (appearance.length() != 2 || !appearance.boundedInteger("cardOpacity", 100)) {
        throw JSONException("Invalid page appearance")
    }
    val background = appearance.getJSONObject("background")
    val valid = when (background.opt("kind")) {
        "solid" -> background.length() == 2
        "radial" -> background.length() == 3 && background.hexColor("endColor")
        "linear" -> background.length() == 4 && background.hexColor("endColor") && background.boundedInteger("angle", 360)
        else -> false
    }
    if (!valid || !background.hexColor("color")) throw JSONException("Invalid page background")
}

private fun JSONObject.boundedInteger(key: String, max: Int): Boolean {
    val value = opt(key) as? Int ?: return false
    return value in 0..max
}

private fun JSONObject.hexColor(key: String): Boolean {
    val value = opt(key) as? String ?: return false
    return hexColorPattern.matches(value)
}

private val hexColorPattern = Regex("#[0-9a-fA-F]{6}")
