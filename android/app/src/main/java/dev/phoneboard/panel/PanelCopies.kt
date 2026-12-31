package dev.phoneboard.panel

import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.security.MessageDigest

internal class DeliveryFailure(val reason: String, cause: Throwable? = null) : IOException(reason, cause)

internal inline fun <T> storage(block: () -> T): T = try {
    block()
} catch (error: DeliveryFailure) {
    throw error
} catch (error: IOException) {
    throw DeliveryFailure("storage", error)
}

internal enum class CopySource { DOWNLOADED, STAGED, APPLIED }
internal data class CachedLayout(val bytes: ByteArray, val source: CopySource)

internal fun digest(data: ByteArray): String =
    MessageDigest.getInstance("SHA-256").digest(data).joinToString("") { "%02x".format(it) }

internal fun writeVerified(file: File, data: ByteArray) {
    val temp = File.createTempFile("download", ".tmp", file.parentFile)
    try {
        temp.outputStream().use { out ->
            out.write(data)
            out.fd.sync()
        }
        if (!temp.readBytes().contentEquals(data)) throw DeliveryFailure("storage")
        Files.move(temp.toPath(), file.toPath(), ATOMIC_MOVE)
    } finally {
        temp.delete()
    }
}

// Access on the serial download executor only. A staged layout is never
// evidence of a WebView switch, even when it survives a process restart.
internal class PanelCopies(
    private val directory: File,
    private val available: () -> Long = { directory.usableSpace },
) {
    // 0.7 could write layout.json before the screen switched.
    private val legacy = File(directory, "layout.json")
    private val working = File(directory, "layout.applied")
    private val staged = File(directory, "layout.next")
    private var prepared: PanelLayout? = null

    fun requireSpace(bytes: Long) {
        if (bytes > available()) throw DeliveryFailure("space")
    }

    fun cached(hash: String): CachedLayout? {
        for (file in listOf(working, staged)) {
            if (!file.isFile || file.length() > MAX_LAYOUT_BYTES) continue
            val bytes = file.readBytes()
            if (digest(bytes) == hash) return CachedLayout(bytes, if (file == working) CopySource.APPLIED else CopySource.STAGED)
        }
        return null
    }

    fun save(layout: PanelLayout, bytes: ByteArray, source: CopySource) {
        if (source == CopySource.DOWNLOADED) writeVerified(staged, bytes)
        prepared = if (source == CopySource.APPLIED) null else layout
    }

    fun activate(layout: PanelLayout, resources: PanelResources) {
        if (prepared != null) {
            if (prepared !== layout) return
            Files.move(staged.toPath(), working.toPath(), ATOMIC_MOVE)
            prepared = null
        }
        legacy.delete()
        resources.retain(layout.resources)
    }

    fun clear() {
        legacy.delete()
        working.delete()
        staged.delete()
        prepared = null
    }
}
