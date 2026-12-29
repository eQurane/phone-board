package dev.phoneboard.panel

import org.json.JSONObject
import kotlin.math.abs

internal data class PanelWorkArea(val width: Int, val height: Int)

internal data class MeasuredWorkArea(
    val orientation: String,
    val viewportWidth: Int,
    val viewportHeight: Int,
    val area: PanelWorkArea,
) {
    fun forScreen(screen: PanelScreenReport): PanelWorkArea? = area.takeIf {
        screen.orientation == orientation && abs(screen.width - viewportWidth) <= 1 &&
            abs(screen.height - viewportHeight) <= 1 && area.width <= screen.width && area.height <= screen.height
    }

    companion object {
        fun read(request: JSONObject): MeasuredWorkArea? {
            val orientation = request.opt("orientation") as? String ?: return null
            if (orientation != "portrait" && orientation != "landscape") return null
            val viewportWidth = request.dimension("viewportWidth", 16_384) ?: return null
            val viewportHeight = request.dimension("viewportHeight", 16_384) ?: return null
            val width = request.dimension("width", viewportWidth) ?: return null
            val height = request.dimension("height", viewportHeight) ?: return null
            return MeasuredWorkArea(orientation, viewportWidth, viewportHeight, PanelWorkArea(width, height))
        }

        private fun JSONObject.dimension(key: String, max: Int): Int? =
            (opt(key) as? Int)?.takeIf { it in 1..max }
    }
}
