package com.celego.mdm

import android.app.admin.DeviceAdminService
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter

/** Started by Android at boot and kept alive: reapplies the policy and checks every new app. */
class PolicyService : DeviceAdminService() {

    private val packageAdded = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = PolicyController(context).refresh()
    }

    override fun onCreate() {
        super.onCreate()
        // Manifest receivers do not get PACKAGE_ADDED since Android 8.
        registerReceiver(
            packageAdded,
            IntentFilter(Intent.ACTION_PACKAGE_ADDED).apply { addDataScheme("package") },
        )
        PolicyController(this).refresh()
        SyncJob.schedule(this)
        if (CelegoSync(this).isEnrolled) TrackingService.start(this)
    }

    override fun onDestroy() {
        unregisterReceiver(packageAdded)
        super.onDestroy()
    }
}
