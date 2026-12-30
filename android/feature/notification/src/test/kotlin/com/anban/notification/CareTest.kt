package com.anban.notification

import org.junit.Assert.*
import org.junit.Test

class CareTest {
    @Test
    fun quietTimesArePairedAndNumbersAreBounded() {
        assertTrue(validCare("0", "0", "", ""))
        assertTrue(validCare("3", "60", "23:00", "07:00"))
        for (time in listOf("", "24:00", "07:61", "7:30", "xx")) assertFalse(
            validCare("2", "60", time, "06:30")
        )
        for (limit in listOf("-1", "2147483648", "")) assertFalse(validCare(limit, "60", "", ""))
    }
}
