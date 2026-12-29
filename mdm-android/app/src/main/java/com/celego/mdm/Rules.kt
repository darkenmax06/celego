package com.celego.mdm

import java.time.ZonedDateTime

/** Decisions with no Android dependency, so they can be unit tested. */
object Rules {

    /** Every app a person can open, minus the allowed ones and those the phone needs to work. */
    fun toSuspend(apps: Set<String>, allowed: Set<String>, essential: Set<String>): Set<String> =
        apps - allowed - essential

    /** [days] use 0 for Sunday, like the server. */
    fun isWithinHours(now: ZonedDateTime, days: Set<Int>, startMinutes: Int, endMinutes: Int): Boolean {
        val minutes = now.hour * 60 + now.minute
        return now.dayOfWeek.value % 7 in days && minutes in startMinutes until endMinutes
    }
}
