package com.anban.health

import com.anban.model.*
import java.time.ZoneId
import org.junit.Assert.*
import org.junit.Test

class TrendsTest {
    private val zone = ZoneId.of("Asia/Shanghai")
    private val missing = obj("at" to "2027-01-01T16:00:00.000Z", "status" to "missing")

    private fun rows(points: List<Obj>) =
        trendRows(obj("points" to points, "unit" to "min", "granularity" to "day"), zone)

    @Test
    fun emptyBucketsAreNotReadings() {
        for (days in listOf(7, 30, 90)) {
            assertTrue(rows(List(days) { missing }).isEmpty())
            val points =
                rows(List(days - 1) { missing } + missing.with("status" to "partial", "value" to 0))
            assertEquals(days, points.size)
            assertNull(points.first().reading)
            assertEquals("0 分钟", points.last().reading)
            assertEquals("partial", points.last().status)
        }
    }

    @Test
    fun usesAccountMidnightAndNeverLeaksWireTimestamps() {
        assertEquals("2027年1月2日", localDateLabel(missing.str("at"), zone))
        assertEquals("2027年1月1日 16:00", localDateLabel(missing.str("at"), ZoneId.of("UTC"), true))
        assertEquals("时间未知", localDateLabel("invalid", zone))
        assertEquals("7 小时 32 分钟", readingLabel("452", "min"))
        assertEquals("6,520 步", readingLabel("6520", "steps"))
        assertEquals("76 次/分钟", readingLabel("76", "bpm"))
        assertNull(readingLabel("", "min"))
    }
}
