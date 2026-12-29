package dev.phoneboard.panel

import android.app.Activity
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.annotation.DrawableRes

internal class WaitingScreen(private val activity: Activity, click: () -> Unit) {
    private val background = Color.rgb(12, 15, 21)
    private val surface = Color.rgb(20, 27, 39)
    private val outline = Color.rgb(43, 53, 72)
    private val text = Color.rgb(237, 242, 252)
    private val muted = Color.rgb(171, 184, 204)
    private val accent = Color.rgb(189, 214, 255)
    private val card = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(22), dp(20), dp(22), dp(20))
        setBackground(shape(surface, 20, outline))
    }
    private val title = textView(24f, text, Typeface.DEFAULT_BOLD)
    private val detail = textView(15f, muted)
    private val code = textView(22f, accent, Typeface.MONOSPACE).apply {
        gravity = Gravity.CENTER
        letterSpacing = 0.14f
        setPadding(dp(12), dp(10), dp(12), dp(10))
        background = shape(this@WaitingScreen.background, 10, outline)
    }
    private val action = Button(activity).apply {
        isAllCaps = false
        textSize = 15f
        setTextColor(this@WaitingScreen.background)
        minHeight = dp(48)
        minimumHeight = dp(48)
        stateListAnimator = null
        backgroundTintList = null
        setBackground(RippleDrawable(ColorStateList.valueOf(0x220C0F15), shape(accent, 10), null))
        setPadding(dp(14), dp(8), dp(14), dp(8))
        setOnClickListener { click() }
    }

    val view = ScrollView(activity).apply {
        isFillViewport = true
        clipToPadding = false
        setBackgroundColor(this@WaitingScreen.background)
        addView(LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(18), dp(18), dp(18), dp(18))
            addView(card, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT))
        }, FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
    }

    init {
        val brand = LinearLayout(activity).apply {
            gravity = Gravity.CENTER_VERTICAL
            addView(icon(R.drawable.ic_phone_board), LinearLayout.LayoutParams(dp(32), dp(32)))
            addView(textView(14f, accent, Typeface.DEFAULT_BOLD).apply { text = "Phone Board" },
                LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { marginStart = dp(9) })
        }
        card.addView(brand)
        add(title, top = 14)
        add(detail, top = 7)
        add(code, top = 12)
        add(action, top = 14)
    }

    fun render(status: PanelStatus, panelError: Boolean) {
        when (status) {
            PanelStatus.Searching -> show("Поиск компьютера", "Подключите телефон к компьютеру по USB.")
            PanelStatus.Connecting -> show("Подключение", "Открываем панель компьютера.")
            is PanelStatus.Offline -> show("Нет соединения", status.detail, button = "Повторить")
            is PanelStatus.Offer -> show(
                "Подключение телефона",
                status.detail ?: "Отправьте запрос и сверьте этот код в окне агента на компьютере.",
                status.code,
                "Отправить запрос",
            )
            is PanelStatus.AwaitingApproval -> show(
                "Подтвердите на компьютере",
                "Сверьте код в окне Phone Board Agent и подтвердите подключение.",
                status.code,
            )
            is PanelStatus.ResetRequired -> show("Нужно новое подключение", status.detail, button = "Подключить заново")
            PanelStatus.Connected -> if (panelError) {
                show("Не удалось открыть панель", "Перезагрузите панель на телефоне.", button = "Перезагрузить")
            } else {
                show("Открываем панель", "Связь с компьютером установлена.")
            }
        }
    }

    private fun show(heading: String, description: String, pairingCode: String? = null, button: String? = null) {
        title.text = heading
        detail.text = description
        code.text = pairingCode
        code.visibility = if (pairingCode == null) View.GONE else View.VISIBLE
        action.text = button
        action.visibility = if (button == null) View.GONE else View.VISIBLE
    }

    private fun icon(@DrawableRes drawable: Int) = ImageView(activity).apply {
        setImageResource(drawable)
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    private fun textView(size: Float, color: Int, face: Typeface = Typeface.DEFAULT) = TextView(activity).apply {
        textSize = size
        setTextColor(color)
        typeface = face
        maxWidth = dp(360)
    }

    private fun add(child: View, top: Int) {
        card.addView(child, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(top) })
    }

    private fun shape(fill: Int, radius: Int, stroke: Int? = null) = GradientDrawable().apply {
        setColor(fill)
        cornerRadius = dp(radius).toFloat()
        if (stroke != null) setStroke(dp(1), stroke)
    }

    private fun dp(value: Int): Int = (value * activity.resources.displayMetrics.density + 0.5f).toInt()
}
