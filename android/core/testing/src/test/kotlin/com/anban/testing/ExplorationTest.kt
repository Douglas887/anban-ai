package com.anban.testing

import com.anban.common.ApiError
import com.anban.model.*
import com.anban.network.*
import com.anban.network.Op.*
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class ExplorationTest {
    @Test
    fun timeIsRoundedOncePerCompletedActionAndRetriesAreIdempotent() = runBlocking {
        var now = 100L
        val demo = Demo { now }
        suspend fun move(action: Obj, op: Op) =
            demo.call(CallSpec(op, action.id, obj("version" to action.num("version")))).obj()
        suspend fun accept(id: String) =
            demo.call(CallSpec(postRecommendationsIdAccept, id, obj("planned_minutes" to 5))).obj()
        suspend fun finish(action: Obj) {
            val req =
                CallSpec(
                    postActionsIdComplete,
                    action.id,
                    obj("version" to action.num("version"), "confirmed" to true),
                )
            val done = demo.call(req).obj()
            assertEquals(done, demo.call(req))
            val again =
                CallSpec(
                    postActionsIdComplete,
                    action.id,
                    req.body!!.with("version" to done.num("version")),
                )
            assertEquals(
                90004,
                (runCatching { demo.call(again) }.exceptionOrNull() as ApiError).code,
            )
        }
        finish(accept("direct"))
        val first = move(accept("one"), postActionsIdStart)
        now += 800
        val paused = move(first, postActionsIdPause)
        now += 60000
        val resumed = move(paused, postActionsIdResume)
        now += 900
        finish(resumed)
        val second = move(accept("two"), postActionsIdStart)
        now += 800
        finish(second)
        val cancelled = move(accept("cancel"), postActionsIdStart)
        now += 7000
        move(cancelled, postActionsIdCancel)
        val history = demo.call(CallSpec(getActionsHistory)).rows()
        val growth = demo.call(CallSpec(getGrowthOverview)).obj()
        assertEquals(3, growth.num("completed"))
        assertEquals(1, growth.num("duration_seconds"))
        assertEquals(1, history.single { it.id == first.id }.num("elapsed_seconds"))
        assertEquals(0, history.single { it.id == second.id }.num("elapsed_seconds"))
    }

    @Test
    fun revocationInvalidatesPendingSuggestionsButKeepsConfirmedMemories() = runBlocking {
        val demo = Demo()
        suspend fun candidates() = demo.call(CallSpec(getMemoriesCandidates)).rows()
        val input =
            obj(
                "allow_personalization" to true,
                "text" to "我喜欢在室内阅读",
                "rating" to 4,
                "tag_ids" to listOf("quiet"),
            )
        suspend fun allow(feedback: Obj, enabled: Boolean) =
            demo
                .call(
                    CallSpec(
                        patchFeedbackId,
                        feedback.id,
                        obj(
                            "version" to feedback.num("version"),
                            "entry" to input.with("allow_personalization" to enabled),
                        ),
                    )
                )
                .obj()
        demo.call(CallSpec(patchUsersMeSettings, body = obj("feedback_use" to true)))
        val feedback = demo.call(CallSpec(postActionsIdFeedback, "a", input)).obj()
        assertEquals(1, candidates().size)
        val revoked = allow(feedback, false)
        assertTrue(candidates().isEmpty())
        assertEquals(input.with("allow_personalization" to false), revoked.child("entry"))
        val enabled = allow(revoked, true)
        val c = candidates().single()
        demo.call(
            CallSpec(
                postMemoriesCandidatesIdConfirm,
                c.id,
                obj("version" to 1, "entry" to c.child("proposed")),
            )
        )
        allow(enabled, false)
        assertTrue(candidates().isEmpty())
        assertEquals(
            input.str("text"),
            demo.call(CallSpec(getMemories)).rows().single().str("content"),
        )
    }
}
