package dev.phoneboard.panel

import android.app.Activity
import android.app.ActivityManager
import android.app.admin.DevicePolicyManager
import android.app.role.RoleManager
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.provider.Settings
import org.json.JSONObject
import java.io.File
import java.util.UUID

internal class PanelBehavior(
    private val activity: Activity,
    private val main: Handler,
    private val send: (String) -> Boolean,
) {
    // The USB agent checks this installation marker against the authenticated session.
    private val device by lazy {
        val prefs = activity.getSharedPreferences("behavior", Activity.MODE_PRIVATE)
        val id = prefs.getString("device", null) ?: UUID.randomUUID().toString().replace("-", "").also {
            prefs.edit().putString("device", it).apply()
        }
        runCatching { activity.getExternalFilesDir(null)?.let { File(it, "panel-id").writeText(id) } }
        id
    }
    private val manager = activity.getSystemService(ActivityManager::class.java)
    private val home = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
    private data class State(val pinned: Boolean, val home: Boolean)
    private var previous: State? = null
    private val check = Runnable { report() }

    // A system dialog takes focus without ending screen pinning.
    private fun pinned() = manager.lockTaskModeState == ActivityManager.LOCK_TASK_MODE_PINNED &&
        (activity.hasWindowFocus() || previous?.pinned == true)

    private fun isHome() = activity.packageManager.resolveActivity(home, PackageManager.MATCH_DEFAULT_ONLY)
        ?.activityInfo?.packageName == activity.packageName

    fun request(action: String, enable: Boolean) {
        val result = runCatching {
            when (action) {
                "pin" -> if (enable != pinned()) {
                    check(activity.hasWindowFocus())
                    if (enable) {
                        // Never enter managed lock task mode, which can prevent manual exit.
                        check(!activity.getSystemService(DevicePolicyManager::class.java)
                            .isLockTaskPermitted(activity.packageName))
                        activity.startLockTask()
                    } else activity.stopLockTask()
                }
                "home" -> if (enable != isHome()) {
                    check(!pinned())
                    val intent = if (enable && Build.VERSION.SDK_INT >= 29) {
                        val roles = activity.getSystemService(RoleManager::class.java)
                        check(roles.isRoleAvailable(RoleManager.ROLE_HOME))
                        roles.createRequestRoleIntent(RoleManager.ROLE_HOME)
                    } else Intent(Settings.ACTION_HOME_SETTINGS)
                    activity.startActivityForResult(intent, 40)
                }
                else -> error("Unknown panel action")
            }
            Unit
        }
        report(force = true, error = if (result.isFailure)
            "Действие недоступно. Откройте панель, проверьте закрепление и ограничения Android." else null)
    }

    // Android has no app callback for a user's manual unpin. Report only changes.
    fun report(force: Boolean = false, error: String? = null) {
        main.removeCallbacks(check)
        val state = State(pinned(), isHome())
        if (force || state != previous) {
            val message = JSONObject().put("type", "behavior").put("device", device)
                .put("model", Build.MODEL.take(64))
                .put("pinned", state.pinned).put("home", state.home).put("error", error).toString()
            if (!send(message)) return
            previous = state
        }
        main.postDelayed(check, 1500L)
    }
}
