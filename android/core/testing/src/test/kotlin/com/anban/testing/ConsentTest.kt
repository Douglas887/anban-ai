package com.anban.testing

import com.anban.model.*
import com.anban.network.*
import com.anban.network.Op.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import org.junit.Assert.*
import org.junit.Test

class ConsentTest {
    @Test
    fun feedbackConsentDoesNotAutomaticallyBecomeMemory() = runBlocking {
        val demo = Demo()
        val feedback = obj("text" to "课间留在室内", "allow_personalization" to true)
        suspend fun candidates() = demo.call(CallSpec(getMemoriesCandidates)).rows()
        suspend fun ask(): String {
            val task =
                demo
                    .call(
                        CallSpec(
                            postConversationsIdMessages,
                            "main",
                            obj("text" to "有五分钟，想拍照", "mode" to "queue"),
                        )
                    )
                    .obj()
            val stream = demo.stream(CallSpec(getGenerationsIdStream, task.id), 0)
            return stream
                .fold(Answer()) { a, e -> a.apply(e) }
                .blocks
                .first()
                .child("data")
                .str("text")
        }
        demo.call(CallSpec(postActionsIdFeedback, "a", feedback))
        assertTrue(candidates().isEmpty())
        demo.call(CallSpec(patchUsersMeSettings, body = obj("feedback_use" to true)))
        demo.call(
            CallSpec(postActionsIdFeedback, "b", feedback.with("allow_personalization" to false))
        )
        assertTrue(candidates().isEmpty())
        demo.call(CallSpec(postActionsIdFeedback, "c", feedback))
        demo.call(
            CallSpec(postMemoriesCandidatesIdReject, candidates().single().id, obj("version" to 1))
        )
        assertFalse(ask().contains("课间留在室内"))
        demo.call(CallSpec(postActionsIdFeedback, "d", feedback))
        val candidate = candidates().single()
        val saved =
            demo
                .call(
                    CallSpec(
                        postMemoriesCandidatesIdConfirm,
                        candidate.id,
                        obj("version" to 1, "entry" to candidate.child("proposed")),
                    )
                )
                .obj()
        assertTrue(ask().contains("课间留在室内"))
        demo.call(CallSpec(deleteMemoriesId, saved.id, query = mapOf("version" to "1")))
        assertFalse(ask().contains("课间留在室内"))
    }
}
