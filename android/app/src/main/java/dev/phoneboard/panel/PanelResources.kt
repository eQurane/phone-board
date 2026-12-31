package dev.phoneboard.panel

import java.io.File
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest

internal class PanelResources(private val directory: File) {
    @Volatile private var active = emptySet<String>()

    fun missing(keys: Set<String>) = keys.filterNot { key ->
        val file = File(directory, key)
        file.isFile && file.length() <= MAX_BYTES && matches(key, file.readBytes())
    }

    fun store(key: String, data: ByteArray) {
        if (!matches(key, data)) throw DeliveryFailure("checksum")
        directory.mkdirs()
        writeVerified(File(directory, key), data)
    }

    // WebView can request both sets until it reports the committed layout.
    fun expose(keys: Set<String>) { active = active + keys }

    fun retain(keys: Set<String>) {
        active = keys
        directory.listFiles()?.filterNot { it.name in keys }?.forEach { it.delete() }
    }

    fun clear() = retain(emptySet())

    fun open(key: String): InputStream? = try {
        if (key in active) File(directory, key).inputStream() else null
    } catch (_: IOException) {
        null
    }

    private fun matches(key: String, data: ByteArray): Boolean {
        val hash = MessageDigest.getInstance("SHA-256").digest(data).joinToString("") { "%02x".format(it) }
        return hash == key.substringBefore('.')
    }

    companion object {
        const val MAX_BYTES = 16L * 1024 * 1024
        private val identifier = Regex("[0-9a-f]{64}\\.[a-z]+")
        private val types = mapOf(
            "svg" to "image/svg+xml", "png" to "image/png", "jpg" to "image/jpeg",
            "webp" to "image/webp", "ttf" to "font/ttf", "otf" to "font/otf",
        )

        fun mime(key: String): String? =
            if (identifier.matches(key)) types[key.substringAfter('.')] else null
    }
}
