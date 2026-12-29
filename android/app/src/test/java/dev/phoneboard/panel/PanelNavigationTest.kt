package dev.phoneboard.panel

import org.json.JSONException
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class PanelNavigationTest {
    private fun layout() = JSONObject(
        """
        {
          "version": 2,
          "dashboards": {
            "portrait": {
              "navigation": {
                "indicator": "names", "position": "top", "visibility": "autoHide",
                "placement": "separate", "showArrows": true, "showCountdown": true
              },
              "pages": [{"id": "p1", "name": "Overview", "cards": []}]
            },
            "landscape": {"pages": [{"id": "l1", "name": "Overview", "cards": []}]}
          }
        }
        """.trimIndent(),
    )

    @Test
    fun acceptsExistingLayoutsAndKeepsNavigationSettingsForWebView() {
        val publication = layout()
        assertEquals(publication.toString(), PanelLayout.decode(publication, paged = true).json.toString())
        publication.getJSONObject("dashboards").getJSONObject("portrait").remove("navigation")
        assertEquals(publication.toString(), PanelLayout.decode(publication, paged = true).json.toString())
    }

    @Test
    fun rejectsMalformedNavigationForEitherOrientation() {
        val invalidSettings = mapOf(
            "indicator" to "labels",
            "position" to "left",
            "visibility" to "sometimes",
            "placement" to "float",
            "showArrows" to 1,
            "showCountdown" to "true",
            "unknown" to false,
        )
        for (view in listOf("portrait", "landscape")) {
            for ((key, value) in invalidSettings) {
                val publication = layout()
                val dashboards = publication.getJSONObject("dashboards")
                val navigation = dashboards.getJSONObject("portrait").getJSONObject("navigation").put(key, value)
                dashboards.getJSONObject(view).put("navigation", navigation)
                assertThrows(JSONException::class.java) { PanelLayout.decode(publication, paged = true) }
            }
            for (invalid in listOf(JSONObject(), JSONObject.NULL)) {
                val publication = layout()
                publication.getJSONObject("dashboards").getJSONObject(view).put("navigation", invalid)
                assertThrows(JSONException::class.java) { PanelLayout.decode(publication, paged = true) }
            }
        }
    }
}
