package com.anban.data

import org.junit.Assert.*
import org.junit.Test

class MarketChecksTest {
    private val stores = listOf("market.one", "market.two")

    @Test fun usesTheInstallerOnlyIfItCanOpenThisListing() {
        assertEquals(MarketRoute.Open("market.two"), marketRoute("market.two", stores))
        assertEquals(MarketRoute.Choose, marketRoute("android.packageinstaller", stores))
        assertEquals(MarketRoute.Choose, marketRoute(null, stores))
        assertEquals(MarketRoute.Choose, marketRoute("uninstalled", stores))
    }

    @Test fun aSingleHandlerNeedsNoChooserAndAbsenceCanBeExplained() {
        assertEquals(MarketRoute.Open("only"), marketRoute(null, listOf("only","only")))
        assertEquals(MarketRoute.Unavailable, marketRoute("old", emptyList()))
        assertEquals(MarketRoute.Unavailable, marketRoute(null, listOf("")))
    }

    @Test fun existingUsersCanGetOneTipWithoutGoingBackToLogin() {
        assertTrue(MarketReminders().shouldIntroduce(upgraded = true))
        assertFalse(MarketReminders().shouldIntroduce(upgraded = false))
        assertFalse(MarketReminders(enabled = false).shouldIntroduce(upgraded = true))
    }

    @Test fun reminderIsOptInAndNeverClaimsANewRelease() {
        val month = 30L * 86_400_000
        assertFalse(MarketReminders().due(month))
        val reminders = MarketReminders(enabled = true, lastVisit = 100)
        assertFalse(reminders.due(100 + month - 1))
        assertTrue(reminders.due(100 + month))
        assertFalse(reminders.copy(enabled = false).due(100 + month))
        assertFalse(reminders.due(90))
    }
}
