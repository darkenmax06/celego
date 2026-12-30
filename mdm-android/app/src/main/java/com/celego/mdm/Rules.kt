package com.celego.mdm

import java.time.ZonedDateTime

/** Decisions with no Android dependency, so they can be unit tested. */
object Rules {

    /** Every app a person can open, minus the allowed ones and those the phone needs to work. */
    fun toSuspend(apps: Set<String>, allowed: Set<String>, essential: Set<String>): Set<String> =
        apps - allowed - essential

    /** Quick settings without the buttons that cut the mobile data. [saved] is empty until someone edits them. */
    fun safeTiles(saved: String?): String {
        val tiles = saved.orEmpty().split(",").map { it.trim() }.filter { it.isNotEmpty() && it !in DATA_TILES }
        return tiles.ifEmpty { DEFAULT_TILES }.joinToString(",")
    }

    /** Android 12 joins Wi-Fi and mobile data in "internet"; "default" would bring them all back. */
    private val DATA_TILES = setOf("internet", "cell", "wifi", "airplane", "hotspot", "default")
    private val DEFAULT_TILES = listOf("bt", "flashlight", "dnd", "rotation", "battery")

    /** [days] use 0 for Sunday, like the server. */
    fun isWithinHours(now: ZonedDateTime, days: Set<Int>, startMinutes: Int, endMinutes: Int): Boolean {
        val minutes = now.hour * 60 + now.minute
        return now.dayOfWeek.value % 7 in days && minutes in startMinutes until endMinutes
    }
}
