package dev.phoneboard.panel

import java.io.File
import java.io.IOException
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest

internal class PanelResources(private val directory: File) {
    @Volatile private var active = emptySet<String>()

    fun prepare(keys: Set<String>, fetch: (String) -> ByteArray) {
        if (keys.isNotEmpty()) directory.mkdirs()
        for (key in keys) {
            val file = File(directory, key)
            if (file.isFile && file.length() <= MAX_BYTES && matches(key, file.readBytes())) continue
            val bytes = fetch(key)
            if (!matches(key, bytes)) throw IOException("Invalid resource checksum")
            val temp = File.createTempFile("download", ".tmp", directory)
            try {
                temp.writeBytes(bytes)
                Files.move(temp.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE)
            } finally {
                temp.delete()
            }
        }
        // A failed download leaves the last complete publication available.
        active = keys
        directory.listFiles()?.filterNot { it.name in keys }?.forEach { it.delete() }
    }

    fun clear() = prepare(emptySet()) { error("No resources") }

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
