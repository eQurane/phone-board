package dev.phonebox.panel

import android.app.Activity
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
    private var layoutMessage: String? = null
    private var metricsMessage: String? = null
    private val releaseScreen = Runnable { window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }
    private val syncPage = Runnable { syncPanel() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        panel = LocalPanel(this, ::pageChanged)
        waiting = WaitingScreen(this) {
            if (status == PanelStatus.Connected && panel.hasError) {
                panel.load()
                updateView()
            } else {
                connection.performAction()
            }
        }
        panelContainer = FrameLayout(this).apply { addView(panel.view, fillParent()) }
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
        connection = PanelConnection(PanelStore(applicationContext), this)
        connection.start()
    }

    override fun statusChanged(status: PanelStatus) {
        val wasConnected = this.status == PanelStatus.Connected
        this.status = status
        if (status == PanelStatus.Connected) {
            main.removeCallbacks(releaseScreen)
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            syncPanel()
        } else if (wasConnected) {
            metricsMessage = null
            panel.send("""{"type":"offline"}""")
            main.postDelayed(releaseScreen, 60_000)
        }
        updateView()
    }

    override fun layoutReceived(layout: PanelLayout) {
        val message = JSONObject().put("type", "layout").put("layout", layout.json).toString()
        layoutMessage = message
        if (status == PanelStatus.Connected) panel.send(message)
    }

    override fun metricsReceived(metrics: String) {
        metricsMessage = metrics
        if (status == PanelStatus.Connected) panel.send(metrics)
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
        syncPanel()
        main.removeCallbacks(syncPage)
        if (panel.isReady) main.postDelayed(syncPage, 300)
        updateView()
    }

    private fun syncPanel() {
        if (status != PanelStatus.Connected) return
        layoutMessage?.let(panel::send)
        metricsMessage?.let(panel::send)
    }

    private fun updateView() {
        val showPanel = status == PanelStatus.Connected && panel.isReady
        panelContainer.visibility = if (showPanel) View.VISIBLE else View.INVISIBLE
        waiting.view.visibility = if (showPanel) View.GONE else View.VISIBLE
        if (!showPanel) waiting.render(status, panel.hasError)
        setFullscreen(showPanel)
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
                View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
            } else 0
        }
    }

    private fun applyInsets(insets: WindowInsets) {
        // Only Android 15's enforced edge-to-edge layout needs manual system bar padding here.
        if (Build.VERSION.SDK_INT >= 35) {
            val safe = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
            val cutout = insets.getInsets(WindowInsets.Type.displayCutout())
            waiting.view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
            panelContainer.setPadding(cutout.left, cutout.top, cutout.right, cutout.bottom)
        }
    }

    private fun fillParent() = FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT)
}
