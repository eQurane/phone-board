package dev.phoneboard.panel

import org.json.JSONException
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class PanelAppearanceTest {
    @Test
    fun preservesWorkspaceAndEmptyPageAppearanceForWebView() {
        val layout = publication()
        assertEquals(layout.toString(), PanelLayout.decode(layout, paged = true).json.toString())
    }

    @Test
    fun rejectsValuesOutsideAppearanceBounds() {
        val layout = publication()
        val dashboard = layout.getJSONObject("dashboards").getJSONObject("portrait")
        val workspace = dashboard.getJSONObject("workspace")
        workspace.put("cardRadius", 49)
        assertThrows(JSONException::class.java) { PanelLayout.decode(layout, paged = true) }
        workspace.put("cardRadius", 48)
        val appearance = dashboard.getJSONArray("pages").getJSONObject(0).getJSONObject("appearance")
        appearance.getJSONObject("background").put("angle", 361)
        assertThrows(JSONException::class.java) { PanelLayout.decode(layout, paged = true) }
    }

    private fun publication() = JSONObject(
        """
        {
          "version": 2,
          "dashboards": {
            "portrait": {
              "workspace": {
                "showBrand": false, "showStatus": true, "showPageName": true, "avoidCutout": false,
                "padding": 0, "gap": 64, "cardRadius": 48
              },
              "pages": [{
                "id": "p1", "name": "Overview", "cards": [],
                "appearance": {
                  "background": {"kind": "linear", "color": "#112233", "endColor": "#aabbcc", "angle": 360},
                  "cardOpacity": 0
                }
              }]
            },
            "landscape": {"pages": [{"id": "l1", "name": "Overview", "cards": []}]}
          }
        }
        """.trimIndent(),
    )
}
