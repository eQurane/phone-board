package dev.phoneboard.panel

import android.app.Activity
import android.content.pm.ActivityInfo
import android.os.Handler
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
import org.json.JSONObject

// Parse before applying anything. Delayed callbacks only see a complete, immutable snapshot.
private class WindowSettings(json: JSONObject? = null) {
    val orientation = json?.getString("orientation")
    val fullscreen = json?.getBoolean("fullscreen") ?: true
    val keepOn = json?.getBoolean("keepOn") ?: true
    val releaseSeconds = json?.getLong("releaseSeconds") ?: 60L
    val brightness = if (json == null || json.isNull("brightness")) null else json.getInt("brightness")
    val dim = json?.getBoolean("dim") ?: false
    val dimMinutes = json?.getLong("dimMinutes") ?: 5L
    val dimLevel = json?.getInt("dimLevel") ?: 10
    val oled = json?.getBoolean("oled") ?: false

    init {
        require(orientation in listOf(null, "auto", "portrait", "landscape", "reversePortrait", "reverseLandscape"))
        require(releaseSeconds in 0..86400 && dimMinutes in 1..1440)
        require((brightness == null || brightness in 1..100) && dimLevel in 1..100)
    }
}

/** All effects are confined to this activity. No global Android settings. */
internal class PanelWindow(private val activity: Activity, private val surface: View, private val main: Handler) {
    private val window get() = activity.window
    private var settings = WindowSettings()
    private var deferred: (() -> Unit)? = null
    private var online = false
    private var lastTouch = SystemClock.uptimeMillis()
    private var touching = false
    private var swallowing = false
    private var dimmed = false
    private var step = 0
    private var preview: String? = null
    private var legacy: String? = null
    val fullscreen get() = settings.fullscreen
    private val release = Runnable { window.clearFlags(FLAG_KEEP_SCREEN_ON) }
    private val dim = Runnable { brightness(true) }
    private val shift = object : Runnable {
        override fun run() {
            step = step % 4 + 1
            transform()
            main.postDelayed(this, 60_000)
        }
    }

    init {
        surface.addOnLayoutChangeListener { _,_,_,_,_,_,_,_,_ -> transform() }
    }

    fun apply(values: JSONObject) {
        val wasProtected = settings.oled
        settings = WindowSettings(values)
        orientation()
        if (online) hold()
        if (wasProtected != settings.oled) {
            main.removeCallbacks(shift)
            step = 0
            transform()
            if (!wasProtected) main.postDelayed(shift, 60_000)
        }
        scheduleDim()
    }

    fun displayed(layout: PanelLayout?) {
        val direction = layout?.json?.optString("orientation")?.takeIf { it.isNotEmpty() }
        preview = direction.takeIf { layout?.version?.isLive == true }
        if (layout != null && !layout.version.isLive) legacy = direction
        orientation()
    }

    private fun orientation() {
        val direction = preview ?: settings.orientation ?: legacy
        val requested = when (direction) {
            "portrait" -> ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
            "landscape" -> ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
            "reversePortrait" -> ActivityInfo.SCREEN_ORIENTATION_REVERSE_PORTRAIT
            "reverseLandscape" -> ActivityInfo.SCREEN_ORIENTATION_REVERSE_LANDSCAPE
            else -> ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        }
        if (activity.requestedOrientation != requested) activity.requestedOrientation = requested
    }

    private fun hold() {
        main.removeCallbacks(release)
        if (settings.keepOn) window.addFlags(FLAG_KEEP_SCREEN_ON) else release.run()
    }

    fun connected(value: Boolean) {
        if (online == value) return
        online = value
        if (online) hold() else {
            displayed(null)
            val delay = settings.releaseSeconds * 1000L
            if (delay == 0L) release.run() else main.postDelayed(release, delay)
        }
    }

    private fun brightness(low: Boolean) {
        dimmed = low
        val normal = settings.brightness
        // Automatic brightness can already be below the target. Attenuate the
        // content against black without overriding the system's display level.
        surface.alpha = if (low && normal == null) settings.dimLevel / 100f else 1f
        val value = when {
            normal == null -> -1f
            low -> minOf(settings.dimLevel, normal) / 100f
            else -> normal / 100f
        }
        val attributes = window.attributes
        if (attributes.screenBrightness != value) {
            attributes.screenBrightness = value
            window.attributes = attributes
        }
    }

    private fun scheduleDim() {
        main.removeCallbacks(dim)
        val active = settings.dim && !touching
        val remaining = settings.dimMinutes * 60_000L - (SystemClock.uptimeMillis() - lastTouch)
        brightness(active && remaining <= 0)
        if (active && remaining > 0) main.postDelayed(dim, remaining)
    }

    fun afterGesture(action: () -> Unit) {
        deferred = if (touching) action else null
        if (!touching) action()
    }

    fun touch(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                touching = true
                swallowing = dimmed
                scheduleDim()
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                touching = false
                lastTouch = SystemClock.uptimeMillis()
                scheduleDim()
                // Let the child finish the gesture using its original coordinate system.
                main.post {
                    if (!touching) {
                        transform()
                        val next = deferred
                        deferred = null
                        next?.invoke()
                    }
                }
            }
        }
        return swallowing
    }

    private fun transform() {
        if (touching) return
        val shortest = minOf(surface.width, surface.height)
        if (shortest <= 4) return
        val enabled = settings.oled
        // Scale the whole view tree once. Android inverts this same transform for input.
        val scale = if (enabled) 1f - 4f / shortest else 1f
        surface.scaleX = scale
        surface.scaleY = scale
        surface.translationX = when (step) { 1,2 -> 2f; 3,4 -> -2f; else -> 0f }
        surface.translationY = when (step) { 1,4 -> 2f; 2,3 -> -2f; else -> 0f }
    }
}
