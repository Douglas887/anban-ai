package com.anban.chat

import com.anban.model.*
import java.time.Instant
import org.junit.Assert.*
import org.junit.Test

class SchedulePreviewTest {
    private val now = Instant.parse("2027-01-01T04:00:00Z")
    private val event =
        obj(
            "end" to "2027-01-02T08:00:00Z",
            "start" to "2027-01-02T07:00:00Z",
            "title" to "去图书馆复习",
            "timezone" to "Asia/Shanghai",
            "mute_care" to true,
        )

    @Test
    fun orderIndependentAndZoned() {
        val preview = eventSummary(event, now)!!
        assertEquals("明天 15:00–16:00 · 去图书馆复习", preview.title)
        assertTrue(preview.detail.contains("2027-01-02 · Asia/Shanghai · 60 分钟"))
        assertTrue(preview.detail.contains("暂停关怀"))
        assertEquals(
            preview,
            eventSummary(Obj(event.entries.reversed().associate { it.toPair() }), now),
        )
    }

    @Test
    fun midnightAndInvalidTimes() {
        assertTrue(
            eventSummary(event.with("end" to "2027-01-02T16:30:00Z"), now)!!
                .title
                .contains("15:00–1月3日 00:30")
        )
        assertNull(eventSummary(event.with("end" to event.str("start")), now))
        assertNull(eventSummary(event.with("timezone" to "wrong"), now))
    }
}
