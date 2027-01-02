package com.anban.designsystem

import org.junit.Assert.assertEquals
import org.junit.Test

class ActionDurationTest {
    @Test
    fun completedTimeUsesWholeSeconds() {
        assertEquals("未计时或不足 1 秒", actionDuration(0))
        assertEquals("0 秒", actionDuration(0, false))
        assertEquals("9 秒", actionDuration(9))
        assertEquals("1 分 05 秒", actionDuration(65))
        assertEquals("5 分钟", actionDuration(300))
        assertEquals("1 小时 2 分 03 秒", actionDuration(3723))
    }
}
