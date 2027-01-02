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
    private var previous: String? = null
    private val check = Runnable { report() }

    private fun pinned() = manager.lockTaskModeState == ActivityManager.LOCK_TASK_MODE_PINNED &&
        activity.hasWindowFocus()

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
            }
        }
        previous = null
        report(if (result.isFailure) "Действие недоступно. Откройте панель и проверьте ограничения Android." else null)
    }

    // Android has no app callback for a user's manual unpin. Report only changes.
    private fun report(error: String? = null) {
        main.removeCallbacks(check)
        val message = JSONObject().put("type", "behavior").put("device", device)
            .put("pinned", pinned()).put("home", isHome()).put("error", error).toString()
        if (previous != message && !send(message)) return
        previous = message
        if (error == null) main.postDelayed(check, 1500L)
    }
}
