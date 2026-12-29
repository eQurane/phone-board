package dev.phoneboard.panel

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
    fun interactionPauseHasInclusiveBoundsAndIsOptionalForExistingPublications() {
        for (pause in listOf(0, 3600)) {
            val publication = layout()
            val rotation = publication.getJSONObject("dashboards").getJSONObject("portrait").getJSONObject("rotation")
            rotation.put("interactionPauseSeconds", pause)
            assertEquals(publication.toString(), PanelLayout.decode(publication, paged = true).json.toString())
        }
        for (pause in listOf(-1, 3601, 1.5, "60", JSONObject.NULL)) {
            val publication = layout()
            val rotation = publication.getJSONObject("dashboards").getJSONObject("portrait").getJSONObject("rotation")
            rotation.put("interactionPauseSeconds", pause)
            assertThrows(JSONException::class.java) { PanelLayout.decode(publication, paged = true) }
        }
    }


    @Test
    fun decodedPublicationKeepsTransitionSettingsForWebView() {
        val publication = layout()
        val dashboards = publication.getJSONObject("dashboards")
        dashboards.getJSONObject("portrait").put("transition", JSONObject("""{"effect":"slide","durationMs":100}"""))
        dashboards.getJSONObject("landscape").put("transition", JSONObject("""{"effect":"none","durationMs":2000}"""))
        assertEquals(publication.toString(), PanelLayout.decode(publication, paged = true).json.toString())
    }

    @Test
    fun rejectsInvalidTransitionSettings() {
        for ((effect, duration) in listOf("wipe" to 300, "fade" to 99, "slide" to 2001, "none" to "300")) {
            val publication = layout()
            publication.getJSONObject("dashboards").getJSONObject("portrait")
                .put("transition", JSONObject().put("effect", effect).put("durationMs", duration))
            assertThrows(JSONException::class.java) { PanelLayout.decode(publication, paged = true) }
        }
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
