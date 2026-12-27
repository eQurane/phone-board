package dev.phonebox.panel

import org.json.JSONException
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class PanelLayoutRotationTest {
    private fun layout() = JSONObject(
        """
        {
          "version": 2,
          "dashboards": {
            "portrait": {
              "rotation": {"enabled": true},
              "pages": [
                {"id": "p1", "name": "Overview", "cards": [], "rotation": {"included": false, "durationSeconds": 1}},
                {"id": "p2", "name": "Network", "cards": [], "rotation": {"included": true, "durationSeconds": 3600}}
              ]
            },
            "landscape": {"pages": [{"id": "l1", "name": "Overview", "cards": []}]}
          }
        }
        """.trimIndent(),
    )

    @Test
    fun decodedPublicationKeepsRotationSettingsForWebView() {
        val publication = layout()
        val decoded = PanelLayout.decode(publication, paged = true)
        assertEquals(2L, decoded.version)
        assertEquals(publication.toString(), decoded.json.toString())
    }

    @Test
    fun invalidRotationDoesNotBecomeTheDisplayedPublication() {
        for (duration in listOf(0, 3601, -1, 1.5, "15", JSONObject.NULL)) {
            val publication = layout()
            val portrait = publication.getJSONObject("dashboards").getJSONObject("portrait")
            val page = portrait.getJSONArray("pages").getJSONObject(0)
            page.getJSONObject("rotation").put("durationSeconds", duration)
            assertThrows(JSONException::class.java) { PanelLayout.decode(publication, paged = true) }
        }

        for (settings in listOf(JSONObject(), JSONObject().put("enabled", "true"), JSONObject.NULL)) {
            val publication = layout()
            publication.getJSONObject("dashboards").getJSONObject("portrait").put("rotation", settings)
            assertThrows(JSONException::class.java) { PanelLayout.decode(publication, paged = true) }
        }
    }
}
