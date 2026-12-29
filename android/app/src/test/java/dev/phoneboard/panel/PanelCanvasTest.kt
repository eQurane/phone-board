package dev.phoneboard.panel

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PanelCanvasTest {
    @Test
    fun denseGridCopiesRequireAnExplicitCanvasAndPositiveTracks() {
        val layout = JSONObject("""
            {"version":1,"dashboards":{
              "portrait":{"pages":[{"id":"p","name":"Grid","cards":[
                {"id":"cpu","label":"CPU","metric":"cpu","color":"#000000","bar":true,
                 "rect":{"x":600,"y":907,"w":400,"h":93}}]}]},
              "landscape":{"pages":[{"id":"l","name":"Overview","cards":[]}]}
            }}
        """.trimIndent())
        val page = layout.getJSONObject("dashboards").getJSONObject("portrait").getJSONArray("pages").getJSONObject(0)
        assertThrows(JSONException::class.java) { PanelLayout.decode(layout, paged = true) }
        page.put("canvas", JSONObject("""
            {"width":320,"height":720,"mode":"fit","alignX":"end","alignY":"start","letterboxColor":"#112233"}
        """.trimIndent()))
        assertEquals(1L, PanelLayout.decode(layout, paged = true).version)
        page.getJSONArray("cards").getJSONObject(0).getJSONObject("rect").put("h", 0)
        assertThrows(JSONException::class.java) { PanelLayout.decode(layout, paged = true) }
    }

    @Test
    fun acceptsPublishedCanvasAndRejectsMalformedNumbers() {
        val layout = JSONObject("""
            {
              "version": 1,
              "dashboards": {
                "portrait": {"pages": [{"id":"p","name":"Overview","cards":[]}]},
                "landscape": {"pages": [{"id":"l","name":"Overview","cards":[],
                  "canvas":{"width":800,"height":360,"mode":"stretch","alignX":"end","alignY":"start","letterboxColor":"#112233"}
                }]}
              }
            }
        """.trimIndent())
        assertEquals(1L, PanelLayout.decode(layout, paged = true).version)
        val canvas = layout.getJSONObject("dashboards").getJSONObject("landscape").getJSONArray("pages")
            .getJSONObject(0).getJSONObject("canvas")
        canvas.put("width", 800.5)
        assertThrows(JSONException::class.java) { PanelLayout.decode(layout, paged = true) }
    }

    @Test
    fun acceptsResponsiveOrderWithTheSameCardsAsThePage() {
        val layout = JSONObject("""
            {
              "version": 1,
              "dashboards": {
                "portrait": {"pages": [{"id":"p","name":"Overview","cards":[]}]},
                "landscape": {"pages": [{"id":"l","name":"Overview",
                  "canvas":{"width":800,"height":360,"mode":"responsive","alignX":"end","alignY":"start","letterboxColor":"#112233"},
                  "cards":[{"id":"cpu","label":"CPU","metric":"cpu","color":"#000000","bar":true},
                           {"id":"ram","label":"RAM","metric":"ram","color":"#000000","bar":true}],
                  "responsiveOrder":["ram","cpu"]
                }]}
              }
            }
        """.trimIndent())
        val decoded = PanelLayout.decode(layout, paged = true)
        assertEquals("cpu", decoded.firstPageCards(landscape = true).getJSONObject(0).getString("id"))

        val page = layout.getJSONObject("dashboards").getJSONObject("landscape").getJSONArray("pages").getJSONObject(0)
        for (invalid in listOf(listOf("ram"), listOf("ram", "ram"), listOf("ram", "unknown"))) {
            page.put("responsiveOrder", JSONArray(invalid))
            assertThrows(JSONException::class.java) { PanelLayout.decode(layout, paged = true) }
        }
    }

    @Test
    fun reportsCanvasAreaForTheMeasuredPhoneViewport() {
        val viewport = requireNotNull(PanelScreenReport.measure(1080, 2400, 3.0, PanelInsets()))
        val measured = requireNotNull(MeasuredWorkArea.read(JSONObject("""
            {"type":"workArea","orientation":"portrait","viewportWidth":360,"viewportHeight":800,"width":320,"height":725}
        """.trimIndent())))
        val report = viewport.copy(workArea = measured.forScreen(viewport))
        val area = JSONObject(report.message()).getJSONObject("screen").getJSONObject("workArea")
        assertEquals(320, area.getInt("width"))
        assertEquals(725, area.getInt("height"))
        assertNull(measured.forScreen(viewport.copy(orientation = "landscape", width = 800, height = 360)))
    }
}
