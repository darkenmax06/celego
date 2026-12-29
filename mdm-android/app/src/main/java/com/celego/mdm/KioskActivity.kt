package com.celego.mdm

import android.app.Activity
import android.app.admin.DevicePolicyManager
import android.content.pm.PackageManager
import android.os.Bundle
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

/** Home screen while kiosk mode is on: only the allowed apps, with no way out. */
class KioskActivity : Activity() {

    private lateinit var content: LinearLayout

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val padding = (20 * resources.displayMetrics.density).toInt()
        content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(padding, padding, padding, padding)
        }
        setContentView(ScrollView(this).apply { addView(content) })
    }

    override fun onResume() {
        super.onResume()
        val policy = Policy.load(this)
        if (policy?.kiosk != true) {
            finish()
            return
        }
        show(policy)
        if (getSystemService(DevicePolicyManager::class.java).isLockTaskPermitted(packageName)) startLockTask()
    }

    @Deprecated("A home screen has nowhere to go back to")
    override fun onBackPressed() = Unit

    private fun show(policy: Policy) {
        content.removeAllViews()
        content.addView(TextView(this).apply { text = policy.messengerName; textSize = 24f })
        content.addView(TextView(this).apply { setText(R.string.kiosk_notice); textSize = 14f })
        val apps = policy.allowedApps.mapNotNull { name ->
            val launch = packageManager.getLaunchIntentForPackage(name) ?: return@mapNotNull null
            val info = try {
                packageManager.getApplicationInfo(name, 0)
            } catch (_: PackageManager.NameNotFoundException) {
                return@mapNotNull null
            }
            Triple(info.loadLabel(packageManager).toString(), info.loadIcon(packageManager), launch)
        }.sortedBy { it.first }
        if (apps.isEmpty()) {
            content.addView(TextView(this).apply { setText(R.string.kiosk_empty); textSize = 18f })
        }
        val iconSize = (48 * resources.displayMetrics.density).toInt()
        apps.forEach { (label, icon, launch) ->
            icon.setBounds(0, 0, iconSize, iconSize)
            content.addView(Button(this).apply {
                text = label
                textSize = 18f
                isAllCaps = false
                gravity = Gravity.START or Gravity.CENTER_VERTICAL
                compoundDrawablePadding = iconSize / 3
                setCompoundDrawables(icon, null, null, null)
                setOnClickListener { startActivity(launch) }
            })
        }
    }
}
