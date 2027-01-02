package com.anban.explore

import com.anban.model.*
import org.junit.Assert.*
import org.junit.Test

class FavoriteTest {
    @Test
    fun restoresSnapshotEvenAfterRecommendationExpires() {
        val activity = obj("title" to "观察光影", "instructions" to "看看窗边", "duration_minutes" to 10)
        val rec = obj("id" to "r1", "status" to "expired", "activity" to activity)
        val row = obj("id" to "f1", "recommendation_id" to "r1", "recommendation" to rec)
        assertEquals(activity, row.favoriteSnapshot())
        assertNull(row.with("recommendation_id" to "other").favoriteSnapshot())
        assertNull(row.with("recommendation" to null).favoriteSnapshot())
        assertNull(row.with("recommendation" to rec.with("activity" to empty)).favoriteSnapshot())
    }
}
