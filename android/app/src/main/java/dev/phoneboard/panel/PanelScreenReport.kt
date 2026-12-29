package dev.phoneboard.panel

import org.json.JSONObject
import kotlin.math.roundToInt

internal data class PanelInsets(val top: Int = 0, val right: Int = 0, val bottom: Int = 0, val left: Int = 0)

internal data class PanelScreenReport(
    val orientation: String,
    val width: Int,
    val height: Int,
    val density: Double,
    val safeInsets: PanelInsets,
    val workArea: PanelWorkArea? = null,
) {
    fun message(): String {
        val insets = JSONObject().put("top", safeInsets.top).put("right", safeInsets.right)
            .put("bottom", safeInsets.bottom).put("left", safeInsets.left)
        val screen = JSONObject().put("orientation", orientation).put("width", width)
            .put("height", height).put("density", density).put("safeInsets", insets)
        workArea?.let { area -> screen.put("workArea", JSONObject().put("width", area.width).put("height", area.height)) }
        return JSONObject().put("type", "screen").put("screen", screen).toString()
    }

    companion object {
        fun measure(widthPx: Int, heightPx: Int, density: Double, safe: PanelInsets): PanelScreenReport? {
            if (widthPx <= 0 || heightPx <= 0 || !density.isFinite() || density <= 0) return null
            fun css(value: Int) = (value / density).roundToInt()
            return PanelScreenReport(
                if (widthPx > heightPx) "landscape" else "portrait",
                css(widthPx).coerceAtLeast(1),
                css(heightPx).coerceAtLeast(1),
                density,
                PanelInsets(css(safe.top), css(safe.right), css(safe.bottom), css(safe.left)),
            )
        }
    }
}
