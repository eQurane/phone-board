package dev.phoneboard.panel

import android.content.Context
import android.util.AtomicFile
import android.util.Base64
import org.json.JSONException
import org.json.JSONObject
import java.io.File
import java.io.IOException

internal class PanelStore(context: Context) {
    val resources = PanelResources(File(context.noBackupFilesDir, "resources"))
    private val pairingFile = AtomicFile(File(context.noBackupFilesDir, "pairing.json"))
    private val layoutFile = AtomicFile(File(context.noBackupFilesDir, "layout.json"))

    fun loadPairing(): Pairing? {
        return try {
            val json = JSONObject(pairingFile.readFully().decodeToString())
            val token = json.getString("token")
            val leaf = Base64.decode(json.getString("leaf"), Base64.NO_WRAP)
            if (token.matches(Regex("[0-9a-f]{64}")) && leaf.isNotEmpty()) Pairing(token, leaf) else null
        } catch (_: IOException) {
            null
        } catch (_: JSONException) {
            null
        } catch (_: IllegalArgumentException) {
            null
        }
    }

    fun savePairing(pairing: Pairing) {
        val json = JSONObject()
            .put("token", pairing.token)
            .put("leaf", Base64.encodeToString(pairing.leaf, Base64.NO_WRAP))
        pairingFile.write(json.toString())
    }

    fun saveLayout(layout: PanelLayout) {
        val json = layout.json.toString()
        val previous = try {
            layoutFile.readFully().decodeToString()
        } catch (_: IOException) {
            null
        }
        if (previous != json) layoutFile.write(json)
    }

    fun reset() {
        pairingFile.delete()
        layoutFile.delete()
        resources.clear()
    }

    private fun AtomicFile.write(value: String) {
        val output = startWrite()
        try {
            output.write(value.encodeToByteArray())
            finishWrite(output)
        } catch (exception: IOException) {
            failWrite(output)
            throw exception
        }
    }
}
