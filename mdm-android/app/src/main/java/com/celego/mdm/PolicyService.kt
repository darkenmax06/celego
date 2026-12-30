package com.celego.mdm

import android.app.admin.DeviceAdminService
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.database.ContentObserver
import android.os.Handler
import android.os.Looper
import android.provider.Settings

/** Started by Android at boot and kept alive: reapplies the policy and checks every new app. */
class PolicyService : DeviceAdminService() {

    private val packageAdded = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = PolicyController(context).refresh()
    }

    /** Someone put the mobile data button back in the quick settings. */
    private val tilesChanged = object : ContentObserver(Handler(Looper.getMainLooper())) {
        override fun onChange(selfChange: Boolean) = PolicyController(this@PolicyService).protectQuickPanel()
    }

    override fun onCreate() {
        super.onCreate()
        // Manifest receivers do not get PACKAGE_ADDED since Android 8.
        registerReceiver(
            packageAdded,
            IntentFilter(Intent.ACTION_PACKAGE_ADDED).apply { addDataScheme("package") },
        )
        contentResolver.registerContentObserver(
            Settings.Secure.getUriFor(PolicyController.QS_TILES), false, tilesChanged,
        )
        PolicyController(this).refresh()
        SyncJob.schedule(this)
        if (CelegoSync(this).isEnrolled) TrackingService.start(this)
    }

    override fun onDestroy() {
        contentResolver.unregisterContentObserver(tilesChanged)
        unregisterReceiver(packageAdded)
        super.onDestroy()
    }
}
