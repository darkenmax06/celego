package com.celego.mdm

import android.Manifest
import android.app.ActivityManager
import android.app.KeyguardManager
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.location.LocationManager
import android.os.BatteryManager
import android.os.Build
import android.os.UserManager
import android.provider.MediaStore
import android.provider.Settings
import android.service.voice.VoiceInteractionService
import android.telecom.TelecomManager
import android.telephony.TelephonyManager
import android.util.Log

/** Applies and removes the company policy. Every change needs device owner. */
class PolicyController(private val context: Context) {

    private val dpm = context.getSystemService(DevicePolicyManager::class.java)
    private val admin = ComponentName(context, AdminReceiver::class.java)
    private val kioskHome = ComponentName(context, KioskActivity::class.java)
    private val packages = context.packageManager
    private val prefs = context.getSharedPreferences("controller", Context.MODE_PRIVATE)

    val isOwner: Boolean get() = dpm.isDeviceOwnerApp(context.packageName)

    /** Puts the phone in line with the saved policy. Safe to repeat. */
    fun refresh() = synchronized(LOCK) {
        val policy = Policy.load(context)
        if (!isOwner || policy == null) return
        RESTRICTIONS.forEach { dpm.addUserRestriction(admin, it) }
        setRestriction(UserManager.DISALLOW_DEBUGGING_FEATURES, !policy.allowDebugging)
        setRestriction(UserManager.DISALLOW_MODIFY_ACCOUNTS, !policy.allowAccounts)

        val apps = openableApps().keys
        val blocked = if (policy.restrictApps) {
            Rules.toSuspend(apps, policy.allowedApps, essentialApps())
        } else {
            emptySet()
        }
        // First: a hidden app cannot be suspended or released.
        hideOnly(assistants() intersect blocked)
        suspend(blocked, true)
        suspend(apps - blocked, false)

        grantOwnPermissions()
        optional("delivery app permissions") { grantDeliveryPermissions() }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            dpm.setLocationEnabled(admin, true)
            dpm.setUserControlDisabledPackages(admin, listOf(context.packageName))
            optional("auto time") {
                dpm.setAutoTimeEnabled(admin, true)
                dpm.setAutoTimeZoneEnabled(admin, true)
            }
        } else {
            @Suppress("DEPRECATION")
            optional("auto time") { dpm.setAutoTimeRequired(admin, true) }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            // Removes a private DNS set before enrollment, which could block Celego.
            optional("private DNS") { dpm.setGlobalPrivateDnsModeOpportunistic(admin) }
        }
        optional("screen lock") { requireScreenLock(true) }
        protectQuickPanel()
        setKiosk(policy)
    }

    private fun setKiosk(policy: Policy) {
        if (policy.kiosk) {
            dpm.setLockTaskPackages(
                admin, (policy.allowedApps + supportApps() + context.packageName).toTypedArray(),
            )
            // No power menu, no recent apps, no notification shade.
            dpm.setLockTaskFeatures(
                admin,
                DevicePolicyManager.LOCK_TASK_FEATURE_HOME or
                    DevicePolicyManager.LOCK_TASK_FEATURE_SYSTEM_INFO or
                    DevicePolicyManager.LOCK_TASK_FEATURE_KEYGUARD,
            )
            setKioskHomeEnabled(true)
            dpm.addPersistentPreferredActivity(
                admin,
                IntentFilter(Intent.ACTION_MAIN).apply {
                    addCategory(Intent.CATEGORY_HOME)
                    addCategory(Intent.CATEGORY_DEFAULT)
                },
                kioskHome,
            )
            if (!isKioskActive()) {
                context.startActivity(Intent(context, KioskActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
        } else if (isKioskHomeEnabled()) {
            // An empty list also ends a kiosk that is running.
            dpm.setLockTaskPackages(admin, emptyArray())
            dpm.clearPackagePersistentPreferredActivities(admin, context.packageName)
            setKioskHomeEnabled(false)
            context.startActivity(
                Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            )
        }
    }

    private fun isKioskHomeEnabled() =
        packages.getComponentEnabledSetting(kioskHome) == PackageManager.COMPONENT_ENABLED_STATE_ENABLED

    private fun setKioskHomeEnabled(on: Boolean) = packages.setComponentEnabledSetting(
        kioskHome,
        if (on) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DEFAULT,
        PackageManager.DONT_KILL_APP,
    )

    /** A feature this phone does not support must not stop the rest of the policy. */
    private inline fun optional(feature: String, block: () -> Unit) {
        runCatching(block).onFailure { Log.w(TAG, "$feature not applied", it) }
    }

    private fun setRestriction(restriction: String, on: Boolean) {
        if (on) dpm.addUserRestriction(admin, restriction) else dpm.clearUserRestriction(admin, restriction)
    }

    private fun grantOwnPermissions() {
        val permissions = mutableListOf(
            Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION,
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            permissions += Manifest.permission.ACCESS_BACKGROUND_LOCATION
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            permissions += Manifest.permission.POST_NOTIFICATIONS
        }
        permissions.forEach {
            dpm.setPermissionGrantState(
                admin, context.packageName, it, DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED,
            )
        }
    }

    /** Nobody is asked on a company phone, so nobody can answer no and deliver without a location. */
    private fun grantDeliveryPermissions() {
        if (runCatching { packages.getPackageInfo(DELIVERY_APP, 0) }.isFailure) return
        listOf(
            Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.CAMERA,
        ).forEach {
            dpm.setPermissionGrantState(admin, DELIVERY_APP, it, DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED)
        }
    }

    @Suppress("DEPRECATION") // setPasswordQuality is the only option before Android 12.
    private fun requireScreenLock(on: Boolean) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            dpm.setRequiredPasswordComplexity(
                if (on) DevicePolicyManager.PASSWORD_COMPLEXITY_LOW else DevicePolicyManager.PASSWORD_COMPLEXITY_NONE
            )
        } else {
            dpm.setPasswordQuality(
                admin,
                if (on) DevicePolicyManager.PASSWORD_QUALITY_SOMETHING else DevicePolicyManager.PASSWORD_QUALITY_UNSPECIFIED,
            )
        }
    }

    /**
     * Before Android 13 the quick settings have a mobile data switch that ignores
     * DISALLOW_CONFIG_MOBILE_NETWORKS. Its button is removed, which needs a permission that
     * only adb can give; without it the whole panel is closed, notifications included.
     */
    fun protectQuickPanel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU || !isOwner || Policy.load(context) == null) return
        val removed = canEditTiles() && runCatching {
            val saved = Settings.Secure.getString(context.contentResolver, QS_TILES)
            val safe = Rules.safeTiles(saved)
            safe == saved || Settings.Secure.putString(context.contentResolver, QS_TILES, safe)
        }.onFailure { Log.w(TAG, "quick settings not applied", it) }.getOrDefault(false)
        optional("status bar") { setQuickPanelBlocked(!removed) }
    }

    private fun canEditTiles() =
        context.checkSelfPermission(Manifest.permission.WRITE_SECURE_SETTINGS) == PackageManager.PERMISSION_GRANTED

    private fun setQuickPanelBlocked(on: Boolean) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) dpm.setStatusBarDisabled(admin, on)
    }

    fun lockNow() = dpm.lockNow()

    @Suppress("DEPRECATION") // wipeData is the only option before Android 14.
    fun wipe() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) dpm.wipeDevice(0) else dpm.wipeData(0)
    }

    /** Removes every restriction and gives up device owner. */
    @Suppress("DEPRECATION") // No replacement exists for a device owner releasing itself.
    fun release() = synchronized(LOCK) {
        (RESTRICTIONS + OPTIONAL_RESTRICTIONS).forEach { dpm.clearUserRestriction(admin, it) }
        hideOnly(emptySet())
        suspend(openableApps().keys, false)
        optional("screen lock") { requireScreenLock(false) }
        optional("status bar") { setQuickPanelBlocked(false) }
        // Empty brings back the buttons the phone came with.
        if (canEditTiles()) optional("quick settings") { Settings.Secure.putString(context.contentResolver, QS_TILES, null) }
        if (isKioskHomeEnabled()) {
            dpm.setLockTaskPackages(admin, emptyArray())
            dpm.clearPackagePersistentPreferredActivities(admin, context.packageName)
            setKioskHomeEnabled(false)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            dpm.setUserControlDisabledPackages(admin, emptyList())
        } else {
            optional("auto time") { dpm.setAutoTimeRequired(admin, false) }
        }
        Policy.clear(context)
        dpm.clearDeviceOwnerApp(context.packageName)
    }

    // ------------------------------------------------------------------
    // Apps
    // ------------------------------------------------------------------

    /** Package to name, for installed apps and for factory apps that have an icon. */
    fun openableApps(): Map<String, String> {
        val withIcon = packages.queryIntentActivities(
            Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), PackageManager.MATCH_ALL,
        ).map { it.activityInfo.applicationInfo }
        val installed = packages.getInstalledApplications(0).filter { it.flags and ApplicationInfo.FLAG_SYSTEM == 0 }
        return (withIcon + installed)
            .plus(hiddenApps().mapNotNull(::hiddenInfo))
            .filter { it.packageName != context.packageName }
            .associate { it.packageName to it.loadLabel(packages).toString() }
    }

    /** Never blocked: calls, Settings (whose dangerous parts are locked) and what other apps open. */
    private fun essentialApps(): Set<String> =
        supportApps() + setOfNotNull(
            SETTINGS, context.getSystemService(TelecomManager::class.java)?.defaultDialerPackage,
        )

    /** Screens that allowed apps open to take a photo or ask for a permission. */
    private fun supportApps(): Set<String> =
        listOf(Intent(MediaStore.ACTION_IMAGE_CAPTURE), Intent("android.content.pm.action.REQUEST_PERMISSIONS"))
            .flatMap { packages.queryIntentActivities(it, PackageManager.MATCH_SYSTEM_ONLY) }
            .map { it.activityInfo.packageName }
            .toSet()

    /** The voice assistant opens over the kiosk even when its app is suspended, so it is hidden. */
    private fun assistants(): Set<String> = hiddenApps() +
        packages.queryIntentServices(Intent(VoiceInteractionService.SERVICE_INTERFACE), 0).map { it.serviceInfo.packageName }

    private fun hiddenApps(): Set<String> = prefs.getStringSet(KEY_HIDDEN, emptySet())!!.toSet()

    private fun hiddenInfo(name: String): ApplicationInfo? = try {
        packages.getApplicationInfo(name, PackageManager.MATCH_UNINSTALLED_PACKAGES)
    } catch (_: PackageManager.NameNotFoundException) {
        null
    }

    private fun hideOnly(names: Set<String>) {
        val before = hiddenApps()
        // Saved first: an app that is hidden and forgotten could not be shown again.
        prefs.edit().putStringSet(KEY_HIDDEN, before + names).commit()
        names.forEach { dpm.setApplicationHidden(admin, it, true) }
        (before - names).forEach { dpm.setApplicationHidden(admin, it, false) }
        prefs.edit().putStringSet(KEY_HIDDEN, names).commit()
    }

    fun suspendedApps(): List<String> {
        if (!isOwner) return emptyList()
        val hidden = hiddenApps()
        return openableApps().keys.filter { it in hidden || dpm.isPackageSuspended(admin, it) }.sorted()
    }

    private fun suspend(names: Set<String>, suspended: Boolean) {
        if (names.isNotEmpty()) dpm.setPackagesSuspended(admin, names.toTypedArray(), suspended)
    }

    // ------------------------------------------------------------------
    // State
    // ------------------------------------------------------------------

    fun isMobileDataOn(): Boolean = context.getSystemService(TelephonyManager::class.java).isDataEnabled

    fun isLocationOn(): Boolean = context.getSystemService(LocationManager::class.java).isLocationEnabled

    fun isScreenLockOn(): Boolean = context.getSystemService(KeyguardManager::class.java).isDeviceSecure

    fun isKioskActive(): Boolean =
        context.getSystemService(ActivityManager::class.java).lockTaskModeState == ActivityManager.LOCK_TASK_MODE_LOCKED

    fun battery(): Int =
        context.getSystemService(BatteryManager::class.java).getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)

    /** True when the phone really has every restriction, not just the saved policy. */
    fun isFullyApplied(): Boolean {
        val policy = Policy.load(context) ?: return false
        val active = context.getSystemService(UserManager::class.java).userRestrictions
        val expected = RESTRICTIONS + listOfNotNull(
            UserManager.DISALLOW_DEBUGGING_FEATURES.takeUnless { policy.allowDebugging },
            UserManager.DISALLOW_MODIFY_ACCOUNTS.takeUnless { policy.allowAccounts },
        )
        return isOwner && expected.all { active.getBoolean(it) }
    }

    fun status(): Map<String, String> = linkedMapOf(
        "owner" to isOwner.toString(),
        "policy_active" to isFullyApplied().toString(),
        "kiosk_active" to isKioskActive().toString(),
        "location_on" to isLocationOn().toString(),
        "mobile_data_on" to isMobileDataOn().toString(),
        "screen_lock_on" to isScreenLockOn().toString(),
        "tracking_time" to (Policy.load(context)?.isTrackingTime() ?: false).toString(),
        "blocked_apps" to suspendedApps().joinToString(","),
    )

    companion object {
        const val TAG = "CelegoMdm"
        const val QS_TILES = "sysui_qs_tiles"
        private const val KEY_HIDDEN = "hidden"
        private const val DELIVERY_APP = "com.celego.mensajeros"
        private const val SETTINGS = "com.android.settings"
        private val LOCK = Any()

        private val RESTRICTIONS = listOfNotNull(
            UserManager.DISALLOW_CONFIG_MOBILE_NETWORKS,
            UserManager.DISALLOW_AIRPLANE_MODE,
            UserManager.DISALLOW_CONFIG_LOCATION,
            UserManager.DISALLOW_INSTALL_UNKNOWN_SOURCES,
            UserManager.DISALLOW_FACTORY_RESET,
            UserManager.DISALLOW_SAFE_BOOT,
            UserManager.DISALLOW_ADD_USER,
            UserManager.DISALLOW_CONFIG_DATE_TIME,
            UserManager.DISALLOW_CONFIG_VPN,
            UserManager.DISALLOW_CONFIG_PRIVATE_DNS.takeIf { Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q },
        )
        private val OPTIONAL_RESTRICTIONS = listOf(
            UserManager.DISALLOW_DEBUGGING_FEATURES, UserManager.DISALLOW_MODIFY_ACCOUNTS,
        )
    }
}
