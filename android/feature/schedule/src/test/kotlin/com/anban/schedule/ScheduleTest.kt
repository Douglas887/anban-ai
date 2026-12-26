package com.anban.schedule

import com.anban.model.*
import org.junit.Assert.*
import org.junit.Test

class ScheduleTest {
    @Test
    fun weekRangesPreserveGapsAndRejectBadInput() {
        assertEquals(listOf(1, 2, 3, 5, 8), parseWeeks("1-3，5,8,2", 8))
        for (s in
            listOf("", "0", "1-", "7-4", "1-19", "1,abc", "1,2,", "9999999999999999")) assertTrue(
            parseWeeks(s, 18).isEmpty()
        )
    }

    @Test
    fun everyMeetingMustFitTerm() {
        val term = obj("weeks" to 12, "slots" to listOf(obj("slot" to 1), obj("slot" to 3)))
        val t = obj("weekday" to 1, "first_slot" to 1, "last_slot" to 3, "weeks" to listOf(1, 3, 5))
        fun valid(other: Obj) = validCourse(obj("name" to "设计", "times" to listOf(t, other)), term)
        assertTrue(valid(t.with("weekday" to 2)))
        assertFalse(valid(t.with("first_slot" to 2)))
        assertFalse(valid(t.with("weeks" to listOf(13))))
        assertFalse(valid(t.with("weekday" to 8)))
    }

    @Test
    fun mergeNeverDeletesAndReplaceOnlyDeletesExplicitIds() {
        val draft =
            obj("id" to "draft", "version" to 8, "diff" to obj("absent" to listOf("old", "keep")))
        val rows = listOf(obj("id" to "row", "name" to "高数"))
        val merge = importBody(draft, rows, emptySet())
        assertFalse(merge.containsKey("remove_ids"))
        val replace = importBody(draft, rows, setOf("old"))
        assertEquals(value(listOf("old")), replace["remove_ids"])
        assertEquals("row", replace.list("courses").single().id)
        assertFalse(replace.list("courses").single().child("course").containsKey("id"))
    }
}
