package com.celego.mdm

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZonedDateTime

class RulesTest {

    @Test
    fun `factory apps are suspended unless allowed or essential`() {
        assertEquals(
            setOf("com.google.android.youtube"),
            Rules.toSuspend(
                setOf("com.google.android.youtube", "com.whatsapp", "com.android.settings"),
                setOf("com.whatsapp", "com.not.installed"),
                setOf("com.android.settings"),
            ),
        )
    }

    @Test
    fun `quick settings lose only the buttons that cut the data`() {
        assertEquals("bt,flashlight,custom(a/.B)", Rules.safeTiles("internet,bt,cell,flashlight,airplane,custom(a/.B)"))
        assertEquals("bt,battery", Rules.safeTiles("bt,battery"))
        listOf(null, "", "default", "internet").forEach {
            assertEquals("bt,flashlight,dnd,rotation,battery", Rules.safeTiles(it))
        }
    }

    @Test
    fun `hours follow the server's day numbers`() {
        val weekdays = setOf(1, 2, 3, 4, 5, 6)
        fun at(text: String, days: Set<Int> = weekdays) =
            Rules.isWithinHours(ZonedDateTime.parse("${text}-04:00"), days, 480, 1080)
        assertFalse(at("2026-12-29T07:59:59"))
        assertTrue(at("2026-12-29T08:00:00"))
        assertTrue(at("2026-12-29T17:59:59"))
        assertFalse(at("2026-12-29T18:00:00"))
        assertFalse(at("2026-12-27T10:00:00")) // Sunday
        assertTrue(at("2026-12-27T10:00:00", setOf(0)))
    }
}
