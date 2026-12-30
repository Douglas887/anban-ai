package com.anban.chat

import com.anban.model.*
import com.anban.network.Op.*
import java.time.Instant
import org.junit.Assert.*
import org.junit.Test

class PreviewTest {
    private val now = Instant.parse("2026-12-21T02:00:00Z")
    private val expiry = now.plusSeconds(60)
    private val change = obj("before" to null, "after" to "小安")
    private val range = obj("scope" to "future", "occurrence_date" to "2026-12-24")
    private val event = obj("before" to null, "after" to obj("title" to "散步"))
    private val conflict = obj("start" to now.toString(), "end" to expiry.toString())
    private val meta = obj("expires_at" to expiry.toString(), "conflicts" to emptyList<Obj>())

    private fun card(op: Operation, changes: Obj, metadata: Obj = meta) =
        obj(
            "block_id" to "b",
            "type" to op.kind,
            "action_id" to "a",
            "action_version" to 3,
            "data" to
                obj(
                    "operation" to op.wire,
                    "preview_id" to "p",
                    "fields" to changes.with("_preview" to metadata),
                ),
        )

    @Test
    fun profileUsesOnlyChosenDisplayedFields() {
        val block =
            card(
                Operation.Profile,
                obj(
                    "profile.nickname" to change,
                    "interests" to
                        obj("before" to emptyList<Obj>(), "after" to listOf(obj("name" to "摄影"))),
                    "goals" to change,
                ),
            )
        val p = previewOf(block)!!
        assertFalse("_preview" in p.changes)
        val req = p.request(true, setOf("profile.nickname", "interests"), now)!!
        assertEquals(postMessageActionsIdConfirm, req.op)
        assertEquals("a", req.id)
        assertNotNull(req.key)
        assertEquals(
            obj("version" to 3, "selected_fields" to listOf("interests", "profile.nickname")),
            req.body,
        )
        for (invalid in listOf("_preview", "nickname", "profile.hidden", "interests.0")) assertNull(
            p.request(true, setOf(invalid), now)
        )
        assertNull(p.request(true, emptySet(), now))
        val reject = p.request(false, emptySet(), now)!!
        assertEquals(postMessageActionsIdReject, reject.op)
        assertNotEquals(req.key, reject.key)
        assertEquals(obj("version" to 3), reject.body)
    }

    @Test
    fun quietHoursAlwaysTravelTogether() {
        val fields = obj("daily_limit" to change, "quiet_start" to change, "quiet_end" to change)
        val p = previewOf(card(Operation.Care, fields))!!
        assertEquals(setOf("daily_limit"), p.toggle(fields.keys, "quiet_end", false))
        assertEquals(fields.keys, p.toggle(setOf("daily_limit"), "quiet_start", true))
        assertNull(p.request(true, setOf("quiet_start"), now))
        assertNull(previewOf(card(Operation.Care, Obj(fields - "quiet_start"))))
    }

    @Test
    fun allFiveAtomicOperationsSubmitOnlyVersion() {
        val operations =
            listOf(
                Operation.Create,
                Operation.Update,
                Operation.Delete,
                Operation.Schedule,
                Operation.Memory,
            )
        for (op in operations) {
            val changes =
                when (op) {
                    Operation.Memory -> obj("proposal" to change)
                    Operation.Delete ->
                        obj(
                            "range" to range,
                            "event" to obj("before" to event["after"], "after" to null),
                        )
                    Operation.Update -> obj("range" to range, "event" to event)
                    else -> obj("event" to event)
                }
            val p = previewOf(card(op, changes))!!
            assertFalse(p.partial)
            assertEquals(obj("version" to 3), p.request(true, changes.keys, now)!!.body)
        }
        assertTrue(describe(range).contains("本次及以后"))
        assertTrue(describe(event).contains("散步"))
    }

    @Test
    fun conflictsRequireExplicitOverlapInThePreview() {
        fun build(allow: Boolean) =
            previewOf(
                card(
                    Operation.Create,
                    obj(
                        "event" to event,
                        "allow_conflict" to obj("before" to false, "after" to allow),
                    ),
                    meta.with("conflicts" to listOf(conflict)),
                )
            )!!
        val blocked = build(false)
        assertEquals(listOf(conflict), blocked.conflicts)
        assertNull(blocked.request(true, emptySet(), now))
        assertNotNull(blocked.request(false, emptySet(), now))
        assertNotNull(build(true).request(true, emptySet(), now))
    }

    @Test
    fun expiredIncompleteOrUnknownCardsCannotWrite() {
        val fields = obj("profile.nickname" to change)
        val block = card(Operation.Profile, fields)
        val p = previewOf(block)!!
        assertNull(p.request(true, fields.keys, expiry))
        assertNull(p.request(false, fields.keys, expiry))
        for (bad in
            listOf(
                block.with("type" to "memory_card"),
                block.with("action_id" to ""),
                block.with("action_version" to 0),
                block.with("data" to block.child("data").with("preview_id" to "")),
                card(Operation.Profile, fields, empty),
                card(Operation.Profile, fields, meta.with("expires_at" to "bad")),
                card(Operation.Profile, fields.with("profile.admin" to change)),
                card(Operation.Profile, empty),
                card(Operation.Profile, obj("profile.bio" to "bad")),
            )) assertNull(previewOf(bad))
    }

    @Test
    fun onlySelectedCompletedAssistantAnswersCanOfferActions() {
        val answer = obj("sender" to "assistant", "status" to "completed", "is_selected" to true)
        assertTrue(answer.isSelectedAnswer())
        assertFalse(answer.with("is_selected" to false).isSelectedAnswer())
        assertFalse(answer.with("sender" to "user").isSelectedAnswer())
        assertFalse(answer.with("status" to "generating").isSelectedAnswer())
        assertFalse(empty.isSelectedAnswer())
        assertNull(previewOf(card(Operation.Delete, obj("event" to event))))
        assertNull(previewOf(card(Operation.Update, obj("event" to event))))
    }

    @Test
    fun onlyKnownShortcutsAreMappedOnceInWireOrder() {
        val actions =
            listOf(
                "view_timetable",
                "schedule",
                "view_health",
                "edit_profile",
                "view_timetable",
                "https://example.org",
                "explore",
                "view_memory",
                "unknown",
                null,
            )
        assertEquals(
            listOf("timetable", "schedule", "health", "edit-profile", "explore", "memory"),
            shortcuts(obj("actions" to actions)).map { it.route },
        )
        assertTrue(shortcuts(obj("actions" to "view_timetable")).isEmpty())
    }
}
