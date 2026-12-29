package com.celego.mdm

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.time.ZoneId
import java.time.ZonedDateTime

/** The policy sent by Celego. The phone keeps the last one while it is offline. */
class Policy(json: JSONObject) {

    val messengerName: String = json.getString("messengerName")
    val kiosk: Boolean = json.getBoolean("kiosk")
    val restrictApps: Boolean = kiosk || json.getBoolean("restrictApps")
    val allowedApps: Set<String> = json.getJSONArray("allowedApps").strings()
    val allowDebugging: Boolean = json.getBoolean("allowDebugging")
    val allowAccounts: Boolean = json.getBoolean("allowAccounts")

    private val tracking = json.getJSONObject("tracking")
    val intervalMs: Long = tracking.getInt("intervalSeconds").coerceAtLeast(15) * 1000L
    private val days = tracking.getJSONArray("days").let { a -> (0 until a.length()).map(a::getInt).toSet() }

    fun isTrackingTime(): Boolean = tracking.getBoolean("enabled") && Rules.isWithinHours(
        ZonedDateTime.now(ZoneId.of(tracking.getString("timeZone"))),
        days, tracking.getInt("startMinutes"), tracking.getInt("endMinutes"),
    )

    companion object {
        private const val KEY = "policy"
        private fun prefs(context: Context) = context.getSharedPreferences("policy", Context.MODE_PRIVATE)

        fun load(context: Context): Policy? = prefs(context).getString(KEY, null)?.let { Policy(JSONObject(it)) }

        /** Saves a policy already checked by parsing it. Returns whether it changed. */
        fun save(context: Context, json: JSONObject): Boolean {
            Policy(json)
            // One-off orders are not part of the policy.
            val text = JSONObject(json.toString()).apply { remove("command"); remove("release") }.toString()
            if (text == prefs(context).getString(KEY, null)) return false
            prefs(context).edit().putString(KEY, text).commit()
            return true
        }

        fun clear(context: Context) {
            prefs(context).edit().clear().commit()
        }
    }
}

fun JSONArray.strings(): Set<String> = (0 until length()).map(::getString).toSet()
