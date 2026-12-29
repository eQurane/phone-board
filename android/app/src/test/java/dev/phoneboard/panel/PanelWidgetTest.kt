package dev.phoneboard.panel

import org.json.JSONException
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class PanelWidgetTest {
    @Test
    fun widgetSnapshotReachesWebViewAsOneCard() {
        val json = JSONObject("""
            {"version":4,"dashboards":{
              "portrait":{"pages":[{"id":"p","name":"PC","cards":[
                {"id":"pc","metric":"widget","label":"PC","color":"#ffffff","bar":false,
                 "widget":{"id":"meter","name":"PC","width":240,"height":120,"layers":[
                    {"id":"load","kind":"ring","source":"gpu","color":"#ffeeff","x":0,"y":0,"w":100,"h":100,"open":["source"]}
                 ]},"overrides":{"load:source":"cpu"}}
              ]}]},
              "landscape":{"pages":[{"id":"l","name":"Wide","cards":[]}]}
            }}
        """.trimIndent())
        val cards = PanelLayout.decode(json, paged = true).firstPageCards(false)
        assertEquals(1, cards.length())
        assertEquals("cpu", cards.getJSONObject(0).getJSONObject("overrides").getString("load:source"))
        val widget = cards.getJSONObject(0).getJSONObject("widget").put("mode","responsive")
        val layers = widget.getJSONArray("layers")
        layers.getJSONObject(0).put("parent","row").put("locked",true)
        val row = JSONObject("""{"id":"row","kind":"row","widthMode":"fill","hidden":true,
            "x":0,"y":0,"w":240,"h":120,"open":[],"color":"#000000"}""")
        layers.put(row)
        val saved = PanelLayout.decode(JSONObject(json.toString()), paged = true)
            .firstPageCards(false).getJSONObject(0).getJSONObject("widget")
        assertEquals("responsive", saved.getString("mode"))
        assertEquals(true, saved.getJSONArray("layers").getJSONObject(0).getBoolean("locked"))
        assertEquals(true, saved.getJSONArray("layers").getJSONObject(1).getBoolean("hidden"))
        row.put("parent","row")
        assertThrows(JSONException::class.java) { PanelLayout.decode(json, paged = true) }
        row.remove("parent")
        cards.getJSONObject(0).remove("widget")
        assertThrows(JSONException::class.java) { PanelLayout.decode(json, paged = true) }
    }
}
