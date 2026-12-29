package com.celego.mdm

import android.content.Context
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

class HttpError(val code: Int) : IOException("HTTP $code")

/** Talks to Celego (docs/mdm-api.md). Every call blocks: use a worker thread. */
class CelegoSync(private val context: Context) {

    private val policy = PolicyController(context)
    private val positions = PositionStore.get(context)
    private val prefs = context.getSharedPreferences("server", Context.MODE_PRIVATE)

    val isEnrolled: Boolean get() = prefs.contains(KEY_TOKEN)
    val lastSync: Long get() = prefs.getLong(KEY_LAST_SYNC, 0)

    fun enroll(url: String, code: String) {
        synchronized(LOCK) {
            check(!isEnrolled) { "already enrolled" }
            check(policy.isOwner) { "not device owner" }
            val base = url.trim().trimEnd('/')
            val apps = installedApps()
            val token = post(base, "enroll", info().put("code", code.trim()).put("installedApps", apps), null)
                .getString("token")
            prefs.edit().putString(KEY_URL, base).putString(KEY_TOKEN, token)
                .putString(KEY_APPS, apps.toString()).commit()
        }
        sync()
        TrackingService.start(context)
    }

    /** Moves an enrolled phone to another address of the same Celego. */
    fun setServer(url: String) = synchronized(LOCK) {
        check(isEnrolled) { "not enrolled" }
        prefs.edit().putString(KEY_URL, url.trim().trimEnd('/')).commit()
    }

    /** Sends state and waiting positions, then applies the policy that comes back. */
    fun sync(): Unit = synchronized(LOCK) {
        if (!isEnrolled || !policy.isOwner) return
        var answer: JSONObject
        do {
            val batch = positions.next()
            answer = report(JSONObject().put("positions", batch.points))
            if (batch.points.length() > 0) positions.remove(batch)
        } while (batch.points.length() == PositionStore.BATCH && !answer.optBoolean("released"))
        if (answer.optBoolean("released")) return forget()

        if (answer.getBoolean("release")) {
            policy.release()
            // If this confirmation is lost, an admin can mark the phone as released.
            runCatching { report(JSONObject().put("released", true)) }
            return forget()
        }
        val changed = Policy.save(context, answer)
        policy.refresh()
        prefs.edit().putLong(KEY_LAST_SYNC, System.currentTimeMillis()).commit()

        when (if (answer.isNull("command")) null else answer.getString("command")) {
            "LOCK" -> {
                policy.lockNow()
                report(JSONObject().put("commandDone", "LOCK"))
            }
            "WIPE" -> {
                // Confirm first: after the wipe there is nothing left to confirm with.
                runCatching { report(JSONObject().put("commandDone", "WIPE")) }
                policy.wipe()
            }
            else -> if (changed) {
                // Kiosk takes a moment to start; tell the panel the new state now, not in a minute.
                Thread.sleep(SETTLE_MS)
                report(JSONObject())
            }
        }
    }

    private fun forget() {
        prefs.edit().clear().commit()
        TrackingService.stop(context)
    }

    private fun report(extra: JSONObject): JSONObject {
        val apps = installedApps().toString()
        val body = info()
            .put("policyActive", policy.isFullyApplied())
            .put("kioskActive", policy.isKioskActive())
            .put("locationOn", policy.isLocationOn())
            .put("mobileDataOn", policy.isMobileDataOn())
            .put("screenLockOn", policy.isScreenLockOn())
            .put("battery", policy.battery())
            .put("blockedApps", JSONArray(policy.suspendedApps()))
        if (apps != prefs.getString(KEY_APPS, null)) body.put("installedApps", JSONArray(apps))
        extra.keys().forEach { body.put(it, extra.get(it)) }
        val answer = post(prefs.getString(KEY_URL, null)!!, "sync", body, prefs.getString(KEY_TOKEN, null))
        prefs.edit().putString(KEY_APPS, apps).commit()
        return answer
    }

    private fun installedApps() = JSONArray(
        policy.openableApps().toSortedMap().map { (name, label) -> JSONObject().put("package", name).put("label", label) }
    )

    private fun info() = JSONObject()
        .put("modelName", "${Build.MANUFACTURER} ${Build.MODEL}")
        .put("osVersion", Build.VERSION.RELEASE)
        .put("appVersion", context.packageManager.getPackageInfo(context.packageName, 0).versionName)

    private fun post(base: String, path: String, body: JSONObject, token: String?): JSONObject {
        val connection = URL("$base/api/mdm/$path").openConnection() as HttpURLConnection
        try {
            connection.connectTimeout = TIMEOUT_MS
            connection.readTimeout = TIMEOUT_MS
            connection.instanceFollowRedirects = false
            connection.requestMethod = "POST"
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json")
            token?.let { connection.setRequestProperty("Authorization", "Bearer $it") }
            connection.outputStream.use { it.write(body.toString().toByteArray()) }
            if (connection.responseCode != HttpURLConnection.HTTP_OK) throw HttpError(connection.responseCode)
            return JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
        } finally {
            connection.disconnect()
        }
    }

    private companion object {
        val LOCK = Any()
        const val TIMEOUT_MS = 15_000
        const val SETTLE_MS = 3_000L
        const val KEY_URL = "url"
        const val KEY_TOKEN = "token"
        const val KEY_APPS = "apps"
        const val KEY_LAST_SYNC = "last_sync"
    }
}
