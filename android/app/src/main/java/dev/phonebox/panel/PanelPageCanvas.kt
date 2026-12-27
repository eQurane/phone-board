package dev.phonebox.panel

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

private val canvasModes = setOf("fit", "stretch")
private val canvasAlignments = setOf("start", "center", "end")
private val canvasColor = Regex("#[0-9a-fA-F]{6}")
