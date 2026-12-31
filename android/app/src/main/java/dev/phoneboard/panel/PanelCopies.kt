package dev.phoneboard.panel

import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import org.json.JSONException
import org.json.JSONObject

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
internal data class WorkingCopy(val layout: PanelLayout, val sha256: String)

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

// Downloads and cleanup are serial. The WSS worker only promotes a verified
// file by atomic rename, so a slow download cannot delay the acknowledgement.
internal class PanelCopies(
    private val directory: File,
    private val available: () -> Long = { directory.usableSpace },
) {
    // 0.7 could write layout.json before the screen switched.
    private val legacy = File(directory, "layout.json")
    private val working = File(directory, "layout.applied")
    // A second download can finish while the first visibility callback is
    // queued. Each verified publication keeps its own atomic promotion source.
    private fun staged(version: Long) = File(directory, "layout.next.$version")
    private var latest: PanelLayout? = null
    @Volatile private var preview: PanelLayout? = null
    @Volatile private var applied: PanelLayout? = null
    // WebView can be finishing a gesture or have a visibility callback in flight.
    private val presented = ConcurrentHashMap<Long, PanelLayout>()

    fun presenting(layout: PanelLayout) { presented[layout.version] = layout }
    fun presented(version: Long) = presented[version]
    fun discard(version: Long) = presented.remove(version) != null
    fun disconnected() {
        preview = null
        presented.clear()
    }

    private fun removeStagedExcept(keep: Set<Long>) {
        for (file in directory.listFiles().orEmpty()) {
            if (!file.isFile || !file.name.startsWith("layout.next.")) continue
            val version = file.name.removePrefix("layout.next.").toLongOrNull() ?: continue
            if (version !in keep) file.delete()
        }
    }

    fun requireSpace(bytes: Long, target: PanelLayout, resources: PanelResources) {
        if (bytes <= available()) return
        // Never evict the working copy or an as-yet unacknowledged screen.
        // An unreadable working/legacy snapshot has unknown dependencies.
        if (applied != null || (!working.exists() && !legacy.exists())) {
            retain(target, resources)
        }
        if (bytes > available()) throw DeliveryFailure("space")
    }

    fun previous(target: Long): WorkingCopy? {
        if (!working.isFile || working.length() > MAX_LAYOUT_BYTES) return null
        val bytes = working.readBytes()
        return try {
            val json = JSONObject(bytes.decodeToString())
            if (json.optLong("version") >= target) return null
            val layout = PanelLayout.decode(json, paged = true, supportsDiscord = true)
            applied = layout
            WorkingCopy(layout, digest(bytes))
        } catch (_: JSONException) {
            null // A damaged copy must not prevent the download of a replacement.
        }
    }

    fun cached(version: Long, hash: String): CachedLayout? {
        for (file in listOf(working, staged(version))) {
            if (!file.isFile || file.length() > MAX_LAYOUT_BYTES) continue
            val bytes = file.readBytes()
            if (digest(bytes) == hash) return CachedLayout(bytes, if (file == working) CopySource.APPLIED else CopySource.STAGED)
        }
        return null
    }

    fun save(layout: PanelLayout, bytes: ByteArray, source: CopySource) {
        if (layout.version.isLive) {
            latest = layout
            return
        }
        if (source == CopySource.DOWNLOADED) writeVerified(staged(layout.version), bytes)
        if (source == CopySource.APPLIED) {
            applied = layout
        } else if (applied?.version == layout.version) {
            // Repairing the same version must still replace damaged bytes.
            applied = null
        }
        latest = layout
    }

    fun promote(layout: PanelLayout) {
        if (layout.version.isLive) {
            preview = layout
            return
        }
        if (applied?.version != layout.version) {
            Files.move(staged(layout.version).toPath(), working.toPath(), ATOMIC_MOVE)
            applied = layout
        }
        preview = null
    }

    fun collect(resources: PanelResources) {
        val layout = applied ?: return
        legacy.delete()
        val live = preview
        presented.keys.removeAll { version ->
            when {
                !version.isLive -> version <= layout.version
                live != null -> version <= live.version
                else -> latest?.version?.isLive != true
            }
        }
        retain(latest?.takeIf { it.version > layout.version }, resources)
    }

    private fun retain(target: PanelLayout?, resources: PanelResources) {
        val keep = presented.values.toList() + listOfNotNull(target, applied, preview)
        removeStagedExcept(keep.mapTo(mutableSetOf()) { it.version })
        resources.retain(keep.flatMapTo(mutableSetOf()) { it.resources })
    }

    fun clear() {
        legacy.delete()
        working.delete()
        removeStagedExcept(emptySet())
        presented.clear()
        preview = null
        latest = null
        applied = null
    }
}
