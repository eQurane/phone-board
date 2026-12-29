package dev.phoneboard.panel

import org.json.JSONException
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class PanelNavigationCardTest {
    private fun publication() = JSONObject(
        """
        {
          "version": 2,
          "dashboards": {
            "portrait": {"pages": [
              {"id":"overview","name":"Обзор","cards":[{
                "id":"network-button","label":"Сеть","metric":"navigation.button","color":"#78cffe","bar":false,
                "navigation":{"action":"page","icon":"arrowRight","size":"medium","targetPageId":"network"}
              }]},
              {"id":"network","name":"Сеть","cards":[]}
            ]},
            "landscape": {"pages":[{"id":"wide","name":"Обзор","cards":[]}]}
          }
        }
        """.trimIndent(),
    )

    private fun navigation(json: JSONObject) = json.getJSONObject("dashboards").getJSONObject("portrait")
        .getJSONArray("pages").getJSONObject(0).getJSONArray("cards").getJSONObject(0).getJSONObject("navigation")

    @Test
    fun preservesNavigationSettingsForTheWebView() {
        val json = publication()
        assertEquals(json.toString(), PanelLayout.decode(json, paged = true).json.toString())
        for (action in listOf("next", "previous", "togglePin")) {
            navigation(json).put("action", action).remove("targetPageId")
            assertEquals(json.toString(), PanelLayout.decode(json, paged = true).json.toString())
        }
    }

    @Test
    fun rejectsTargetsOutsideTheDashboardAndInvalidActions() {
        for (target in listOf("wide", "missing", JSONObject.NULL)) {
            val json = publication()
            navigation(json).put("targetPageId", target)
            assertThrows(JSONException::class.java) { PanelLayout.decode(json, paged = true) }
        }
        val json = publication()
        navigation(json).put("action", "next")
        assertThrows(JSONException::class.java) { PanelLayout.decode(json, paged = true) }
    }
}
