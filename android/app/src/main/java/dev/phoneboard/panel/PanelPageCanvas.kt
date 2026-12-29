package dev.phoneboard.panel

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

internal fun checkPageCanvas(page: JSONObject) {
    if (!page.has("canvas")) return
    val canvas = page.getJSONObject("canvas")
    val width = canvas.opt("width")
    val height = canvas.opt("height")
    val color = canvas.opt("letterboxColor") as? String
    if (canvas.length() != 6 || width !is Int || width !in 1..16_384 || height !is Int || height !in 1..16_384 ||
        canvas.opt("mode") !in canvasModes || canvas.opt("alignX") !in canvasAlignments ||
        canvas.opt("alignY") !in canvasAlignments || color == null || !canvasColor.matches(color)
    ) throw JSONException("Invalid page canvas")
}

internal fun checkResponsiveOrder(page: JSONObject, cards: JSONArray) {
    if (!page.has("responsiveOrder")) return
    val order = page.getJSONArray("responsiveOrder")
    if (order.length() != cards.length()) throw JSONException("Invalid Responsive order")
    val remaining = (0 until cards.length()).mapTo(mutableSetOf()) { cards.getJSONObject(it).getString("id") }
    for (index in 0 until order.length()) {
        val id = order.opt(index) as? String ?: throw JSONException("Invalid Responsive card")
        if (!remaining.remove(id)) throw JSONException("Invalid Responsive order")
    }
}

private val canvasModes = setOf("fit", "stretch", "responsive")
private val canvasAlignments = setOf("start", "center", "end")
private val canvasColor = Regex("#[0-9a-fA-F]{6}")
