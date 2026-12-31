package dev.phoneboard.panel

import android.app.Activity
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.widget.FrameLayout
import org.json.JSONObject

internal class MainActivity : Activity(), PanelConnection.Listener {
    private lateinit var panel: LocalPanel
    private lateinit var panelContainer: FrameLayout
    private lateinit var waiting: WaitingScreen
    private lateinit var connection: PanelConnection
    private val main = Handler(Looper.getMainLooper())
    private var status: PanelStatus = PanelStatus.Searching
    private var foreground = false
    private var latestLayout: PanelLayout? = null
    private var displayedLayout: PanelLayout? = null
    private var lastScreen: PanelScreenReport? = null
    private var lastPanelViewport: PanelScreenReport? = null
    private val releaseScreen = Runnable { window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }
    private val syncPage = Runnable { syncPanel() }
    private var measuredWorkArea: MeasuredWorkArea? = null
    private val reportScreen = Runnable { sendScreenReport() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        configureWindow()
        val store = PanelStore(applicationContext)
        panel = LocalPanel(this, store.resources, ::pageChanged, ::bridgeMessage)
        waiting = WaitingScreen(this) {
            if (status == PanelStatus.Connected && panel.hasError) {
                panel.load()
                updateView()
            } else {
                connection.performAction()
            }
        }
        panelContainer = FrameLayout(this).apply { addView(panel.view, fillParent()) }
        panel.view.addOnLayoutChangeListener { _, l, t, r, b, oldL, oldT, oldR, oldB ->
            queueScreenReport()
            if (!panel.hasBridge && panel.isReady && (r - l > b - t) != (oldR - oldL > oldB - oldT)) {
                syncPanel()
            }
        }
        val root = FrameLayout(this).apply {
            addView(panelContainer, fillParent())
            addView(waiting.view, fillParent())
            setOnApplyWindowInsetsListener { _, insets ->
                applyInsets(insets)
                insets
            }
        }
        setContentView(root)
        updateView()
        panel.load()
        connection = PanelConnection(store, this, panel.hasBridge)
        connection.start()
    }

    override fun statusChanged(status: PanelStatus) {
        val wasConnected = this.status == PanelStatus.Connected
        this.status = status
        if (status != PanelStatus.Connected) {
            lastScreen = null
            latestLayout = null
        }
        if (status == PanelStatus.Connected) {
            main.removeCallbacks(releaseScreen)
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            syncPanel()
        } else if (wasConnected) {
            displayedLayout = null
            panel.send("""{"type":"offline"}""")
            main.postDelayed(releaseScreen, 60_000)
        }
        updateView()
    }

    override fun layoutTarget(version: Long, returning: Boolean) {
        if (status != PanelStatus.Connected) return
        if (version != latestLayout?.version) latestLayout = displayedLayout
        if (foreground) panel.send("""{"type":"target","version":$version,"returning":$returning}""")
    }

    override fun layoutReceived(layout: PanelLayout) {
        latestLayout = layout
        updateView()
        if (!panel.hasBridge) applyOrientation(layout)
        syncPanel()
    }

    override fun restoreLayout(previous: PanelLayout?) {
        // Reset WebView's version filter so it can show the prior publication
        // and accept another attempt at the same number.
        panel.send("""{"type":"offline"}""")
        displayedLayout = previous
        latestLayout = previous
        previous?.let(::applyOrientation)
        updateView()
        syncPanel()
    }

    private fun applyOrientation(layout: PanelLayout) {
        val orientation = when (layout.json.optString("orientation")) {
            "portrait" -> ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
            "landscape" -> ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
            "reversePortrait" -> ActivityInfo.SCREEN_ORIENTATION_REVERSE_PORTRAIT
            "reverseLandscape" -> ActivityInfo.SCREEN_ORIENTATION_REVERSE_LANDSCAPE
            else -> ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        }
        if (requestedOrientation != orientation) requestedOrientation = orientation
    }

    override fun metricsReceived(metrics: String) {
        if (foreground && status == PanelStatus.Connected) panel.send(metrics)
    }

    override fun panelEventReceived(message: String) {
        if (status != PanelStatus.Connected) return
        if (foreground) panel.send(message)
    }

    override fun onResume() {
        super.onResume()
        foreground = true
        syncPanel()
        queueScreenReport()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        queueScreenReport()
    }

    override fun onPause() {
        foreground = false
        if (status == PanelStatus.Connected) {
            stopPanelUpdates()
            panel.send("""{"type":"offline"}""")
        }
        super.onPause()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus && ::panel.isInitialized) setFullscreen(status == PanelStatus.Connected && panel.isReady)
    }

    override fun onDestroy() {
        connection.stop()
        main.removeCallbacksAndMessages(null)
        panelContainer.removeView(panel.view)
        panel.view.destroy()
        super.onDestroy()
    }

    private fun pageChanged() {
        main.removeCallbacks(syncPage)
        if (panel.isReady) {
            syncPanel()
            main.postDelayed(syncPage, 300)
        } else {
            measuredWorkArea = null
            lastPanelViewport = null
            if (status == PanelStatus.Connected && displayedLayout != null) stopPanelUpdates()
        }
        updateView()
    }

    private fun syncPanel() {
        if (status != PanelStatus.Connected) return
        val layout = latestLayout ?: return
        if (!foreground || !panel.isReady) {
            connection.sendPanelRequest(PanelMediaProtocol.stopVisibility(displayedLayout?.version ?: layout.version))
            return
        }
        if (!connection.presenting(layout)) return
        panel.send(JSONObject().put("type", "layout").put("layout", layout.json).toString())
        if (panel.hasBridge) {
            panel.send("""{"type":"foreground"}""")
        } else {
            // Read-only fallback for older WebViews without an origin-scoped bridge.
            confirmReadOnly(layout)
        }
        connection.currentMedia()?.let(panel::send)
        connection.currentDiscord(layout.version)?.let(panel::send)
    }

    private fun confirmReadOnly(layout: PanelLayout) {
        if (!foreground || !panel.isReady || latestLayout !== layout || status != PanelStatus.Connected) return
        panel.view.evaluateJavascript("document.querySelector('main[data-version]')?.dataset.version") { result ->
            if (!foreground || latestLayout !== layout || status != PanelStatus.Connected) return@evaluateJavascript
            if (result == "\"${layout.version}\"") {
                displayedLayout = layout
                connection.visible(layout.version, PanelMediaProtocol.wholePage(layout, panel.view.width > panel.view.height))
            } else {
                main.postDelayed({ confirmReadOnly(layout) }, 100)
            }
        }
    }

    private fun stopPanelUpdates() {
        displayedLayout?.let { connection.sendPanelRequest(PanelMediaProtocol.stopVisibility(it.version)) }
    }

    private fun bridgeMessage(message: String) {
        if (!foreground || status != PanelStatus.Connected || !panel.isReady) return
        val request = PanelMediaProtocol.parseRequest(message) ?: return
        if (request.opt("type") == "workArea") {
            measuredWorkArea = MeasuredWorkArea.read(request) ?: return
            queueScreenReport()
        } else {
            if (connection.sendBridgeRequest(request) && request.opt("type") == "visibility" &&
                request.optBoolean("visible")) {
                val layout = connection.displayedLayout() ?: return
                displayedLayout = layout
                if (latestLayout == null || latestLayout!!.version.olderThan(layout.version)) latestLayout = layout
                applyOrientation(layout)
            }
        }
    }

    private fun updateView() {
        val showPanel = status == PanelStatus.Connected && panel.isReady && (latestLayout != null || displayedLayout != null)
        panelContainer.visibility = if (showPanel) View.VISIBLE else View.INVISIBLE
        waiting.view.visibility = if (showPanel) View.GONE else View.VISIBLE
        if (!showPanel) waiting.render(status, panel.hasError)
        setFullscreen(showPanel)
        if (showPanel) queueScreenReport()
    }

    private fun queueScreenReport() {
        main.removeCallbacks(reportScreen)
        main.post(reportScreen)
    }

    private fun sendScreenReport() {
        if (status != PanelStatus.Connected || !panel.isReady) return
        val view = panel.view
        val viewport = PanelScreenReport.measure(
            view.width, view.height, view.resources.displayMetrics.density.toDouble(), cutoutInsets(view.rootWindowInsets),
        ) ?: return
        if (viewport != lastPanelViewport) {
            panel.send(viewport.message())
            lastPanelViewport = viewport
        }
        val screen = viewport.copy(workArea = measuredWorkArea?.forScreen(viewport))
        if (screen != lastScreen && connection.sendPanelRequest(screen.message())) lastScreen = screen
    }

    private fun configureWindow() {
        if (Build.VERSION.SDK_INT >= 30) window.setDecorFitsSystemWindows(false)
        if (Build.VERSION.SDK_INT >= 28) {
            window.attributes = window.attributes.apply {
                layoutInDisplayCutoutMode = if (Build.VERSION.SDK_INT >= 30) {
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
                } else {
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                }
            }
        }
    }

    private fun cutoutInsets(insets: WindowInsets?): PanelInsets {
        if (insets == null) return PanelInsets()
        if (Build.VERSION.SDK_INT >= 30) {
            val safe = insets.getInsetsIgnoringVisibility(WindowInsets.Type.displayCutout())
            return PanelInsets(safe.top, safe.right, safe.bottom, safe.left)
        }
        if (Build.VERSION.SDK_INT >= 28) {
            val cutout = insets.displayCutout ?: return PanelInsets()
            return PanelInsets(cutout.safeInsetTop, cutout.safeInsetRight, cutout.safeInsetBottom, cutout.safeInsetLeft)
        }
        return PanelInsets()
    }

    @Suppress("DEPRECATION")
    private fun setFullscreen(fullscreen: Boolean) {
        if (Build.VERSION.SDK_INT >= 30) {
            val controller = window.insetsController ?: return
            controller.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            if (fullscreen) controller.hide(WindowInsets.Type.systemBars())
            else controller.show(WindowInsets.Type.systemBars())
        } else {
            window.decorView.systemUiVisibility = if (fullscreen) {
                View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or
                    View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
            } else 0
        }
    }

    private fun applyInsets(insets: WindowInsets) {
        if (Build.VERSION.SDK_INT >= 30) {
            val safe = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
            waiting.view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
        }
        queueScreenReport()
    }

    private fun fillParent() = FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT)
}
