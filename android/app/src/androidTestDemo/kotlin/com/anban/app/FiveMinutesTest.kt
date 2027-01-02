package com.anban.app

import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.lifecycle.ViewModelProvider
import com.anban.model.*
import com.anban.network.Op.*
import kotlinx.coroutines.runBlocking
import org.junit.Rule
import org.junit.Test

class FiveMinutesTest {
    @get:Rule val ui = createAndroidComposeRule<MainActivity>()

    private fun tap(label: String) {
        ui.waitUntil(15000) {
            ui.onAllNodes(hasText(label) and isEnabled()).fetchSemanticsNodes().isNotEmpty()
        }
        ui.onNodeWithText(label).performScrollTo().performClick()
    }

    private fun enterDemo() {
        ui.waitUntil(10000) { ui.onAllNodes(isToggleable()).fetchSemanticsNodes().isNotEmpty() }
        // The demo gateway outlives the Activity across instrumentation tests.
        val demo = ui.runOnIdle { ViewModelProvider(ui.activity)[AppModel::class.java].repo.api }
        runBlocking { demo.clear() }
        ui.onNode(isToggleable()).performClick()
        tap("注册并进入")
        tap("跳过，直接对话")
    }

    private fun previewCare() {
        enterDemo()
        ui.waitUntil(10000) { ui.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isNotEmpty() }
        ui.onNode(hasSetTextAction()).performTextInput("调整关怀设置")
        ui.onNodeWithContentDescription("发送").performClick()
        ui.waitUntil(15000) { ui.onAllNodesWithText("确认变更").fetchSemanticsNodes().isNotEmpty() }
        ui.onNodeWithText("_preview", substring = true).assertDoesNotExist()
    }

    private fun care(): Obj {
        val repo = ui.runOnIdle { ViewModelProvider(ui.activity)[AppModel::class.java].repo }
        return runBlocking { repo.get(getCareSettings).obj() }
    }

    private fun openTab(label: String) {
        ui.waitUntil(10000) { ui.onAllNodesWithText(label).fetchSemanticsNodes().isNotEmpty() }
        ui.onNodeWithText(label).performClick()
    }

    @Test
    fun emptyRecommendationKeepsConditionsAndCanExtendTime() {
        enterDemo()
        openTab("探索")
        tap("自定")
        ui.onNode(hasText("可用分钟数") and hasSetTextAction()).performTextReplacement("1")
        ui.onNode(hasText("想做什么（选填）") and hasSetTextAction()).performTextReplacement("在教室")
        tap("推荐活动")
        ui.waitUntil(10000) {
            ui.onAllNodesWithText("暂时没有符合条件的活动").fetchSemanticsNodes().isNotEmpty()
        }
        ui.onNodeWithText("重试推荐").assertDoesNotExist()
        tap("调整条件")
        ui.onNodeWithText("在教室").assertExists()
        ui.onNodeWithText("1").assertExists()
        tap("推荐活动")
        tap("按 5 分钟推荐")
        ui.waitUntil(10000) { ui.onAllNodesWithText("接受行动").fetchSemanticsNodes().isNotEmpty() }
        ui.onNode(hasText("5 分钟") and hasClickAction()).assertIsSelected()
        ui.onNodeWithText("在教室").assertExists()
    }

    @Test
    fun completingWithoutStartingOnlyIncrementsCount() {
        enterDemo()
        openTab("探索")
        tap("推荐活动")
        tap("接受行动")
        tap("不计时，直接完成")
        ui.onNodeWithText("确认").performClick()
        tap("点亮「初出发」")
        ui.onNodeWithText("累计计时 未计时或不足 1 秒").assertExists()
        tap("收起图鉴")
        ui.onNodeWithText("本次计时 未计时或不足 1 秒").assertExists()
        tap("跳过反馈")
        openTab("探索")
        tap("行动记录")
        ui.waitUntil(10000) {
            ui.onAllNodesWithText("已完成 · 未计时或不足 1 秒").fetchSemanticsNodes().isNotEmpty()
        }
    }

    @Test
    fun perFeedbackConsentCanBeWithdrawnEvenWhenPaused() {
        enterDemo()
        val repo = ui.runOnIdle { ViewModelProvider(ui.activity)[AppModel::class.java].repo }
        val input =
            obj(
                "text" to "我喜欢在室内阅读",
                "rating" to 4,
                "tag_ids" to listOf("quiet"),
                "allow_personalization" to false,
            )
        runBlocking {
            repo.send(patchUsersMeSettings, body = obj("feedback_use" to true))
            repo.send(postActionsIdFeedback, "fixture", input)
        }
        openTab("我的")
        tap("反馈记录")
        tap("授权本条用于推荐")
        ui.onNodeWithText("确认").performClick()
        ui.waitUntil(10000) {
            ui.onAllNodesWithText("本条已授权用于推荐").fetchSemanticsNodes().isNotEmpty()
        }
        check(
            runBlocking { repo.get(getFeedbackHistory).rows().single().child("entry") } ==
                input.with("allow_personalization" to true)
        )
        tap("允许获准的反馈参与推荐")
        ui.waitUntil(10000) {
            ui.onAllNodesWithText("本条已授权 · 已暂停").fetchSemanticsNodes().isNotEmpty()
        }
        tap("撤销本条授权")
        ui.onNodeWithText("确认").performClick()
        ui.waitUntil(10000) { ui.onAllNodesWithText("本条未授权").fetchSemanticsNodes().isNotEmpty() }
        ui.onNodeWithText("授权本条用于推荐").assertDoesNotExist()
        check(runBlocking { repo.get(getFeedbackHistory).rows().single().child("entry") } == input)
    }

    @Test
    fun pendingMemoryCanArriveAfterAnswerAndRequiresConsent() {
        previewCare()
        val repo = ui.runOnIdle { ViewModelProvider(ui.activity)[AppModel::class.java].repo }
        openTab("记忆")
        ui.waitUntil(10000) { ui.onAllNodesWithText("刷新提议").fetchSemanticsNodes().isNotEmpty() }
        fun addCandidate(id: String) = runBlocking {
            repo.send(patchUsersMeSettings, body = obj("feedback_use" to true))
            repo.send(
                postActionsIdFeedback,
                id,
                obj("text" to "我喜欢阅读", "allow_personalization" to true),
            )
        }
        addCandidate("late")
        ui.waitUntil(12000) { ui.onAllNodesWithText("确认长期保存").fetchSemanticsNodes().size == 1 }
        check(runBlocking { repo.get(getMemories).rows().isEmpty() })
        tap("不保存")
        ui.waitUntil(5000) { ui.onAllNodesWithText("确认长期保存").fetchSemanticsNodes().isEmpty() }
        addCandidate("second")
        tap("刷新提议")
        tap("确认长期保存")
        ui.waitUntil(5000) { runBlocking { repo.get(getMemories).rows().size == 1 } }
        check(runBlocking { repo.get(getMemoriesCandidates).rows().isEmpty() })
    }

    @Test
    fun changingSuggestionsKeepsDraftUntilUserSends() {
        enterDemo()
        tap("换一组")
        tap("今天有什么日程？")
        ui.onNode(hasSetTextAction()).assertTextContains("今天有什么日程？")
        ui.onNodeWithContentDescription("已填入").assertExists()
        ui.onNodeWithContentDescription("发送").assertIsEnabled()
        tap("换一组")
        ui.onNode(hasSetTextAction()).assertTextContains("今天有什么日程？")
        tap("下节课前能做什么？")
        ui.onNode(hasSetTextAction()).assertTextContains("下节课前能做什么？")
        ui.onNodeWithContentDescription("清空输入").performClick()
        ui.onNodeWithContentDescription("发送").assertIsNotEnabled()
        ui.onNodeWithContentDescription("已填入").assertDoesNotExist()
        ui.onNodeWithContentDescription("切换会话").performClick()
        ui.waitUntil(5000) { ui.onAllNodesWithText("主陪伴").fetchSemanticsNodes().isNotEmpty() }
        ui.onNodeWithText("主陪伴").performClick()
        ui.onNodeWithText("试试这样问").assertExists()
    }

    @Test
    fun chatFollowsBottomUntilReadingHistory() {
        previewCare()
        ui.waitForIdle()
        ui.onNodeWithText("查看健康状态").assertIsDisplayed()
        val history = ui.onNodeWithTag("chat-history")
        history.performTouchInput { swipeDown() }
        ui.waitUntil(5000) {
            ui.onAllNodesWithContentDescription("回到底部").fetchSemanticsNodes().isNotEmpty()
        }
        ui.onNodeWithContentDescription("回到底部").performClick()
        ui.onNodeWithText("查看健康状态").assertIsDisplayed()
        ui.onNodeWithContentDescription("回到底部").assertDoesNotExist()
    }

    @Test
    fun favoriteSurvivesEmptyClientCacheAndCanRecommendAgain() {
        enterDemo()
        ui.waitUntil(10000) { ui.onAllNodesWithText("探索").fetchSemanticsNodes().isNotEmpty() }
        ui.onNodeWithText("探索").performClick()
        tap("推荐活动")
        ui.waitUntil(10000) {
            ui.onAllNodes(hasText("收藏") and isEnabled()).fetchSemanticsNodes().isNotEmpty()
        }
        // The action row scrolls horizontally inside the vertically scrolling page.
        ui.onNode(hasScrollAction() and hasAnyDescendant(hasText("返回活动库"))).performTouchInput {
            swipeUp()
        }
        ui.onNodeWithText("收藏").assertIsDisplayed().performClick()
        val model = ui.runOnIdle { ViewModelProvider(ui.activity)[AppModel::class.java] }
        ui.waitUntil(5000) { model.state.value.favorites.isNotEmpty() && !model.state.value.busy }
        val id = model.state.value.favorites.keys.single()
        ui.runOnIdle { model.favorite(id, null) }
        tap("我的收藏")
        tap("按这个主题推荐")
        ui.waitUntil(10000) { ui.onAllNodesWithText("返回活动库").fetchSemanticsNodes().isNotEmpty() }
        val title = hasText("寻找三种光影")
        ui.onNode(title and hasSetTextAction()).assertExists()
        ui.onNode(title and !hasSetTextAction()).assertExists()
        ui.waitUntil(5000) { id in model.state.value.favorites }
        tap("我的收藏")
        tap("移除收藏")
        ui.onNodeWithText("确认").performClick()
        ui.waitUntil(5000) { ui.onAllNodesWithText("还没有收藏").fetchSemanticsNodes().isNotEmpty() }
        check(id !in model.state.value.favorites)
    }

    @Test
    fun emptySleepTrendsOfferSeparateManualEntry() {
        enterDemo()
        ui.waitUntil(10000) { ui.onAllNodesWithText("状态").fetchSemanticsNodes().isNotEmpty() }
        ui.onNodeWithText("状态").performClick()
        tap("睡眠")
        for (days in listOf(7, 30, 90)) {
            tap("近 $days 天")
            ui.waitUntil(5000) {
                ui.onAllNodesWithText("这段时间暂无睡眠记录").fetchSemanticsNodes().isNotEmpty()
            }
            ui.onNodeWithText("缺失 min", substring = true).assertDoesNotExist()
            ui.onNodeWithText("手动记录感受").assertIsDisplayed()
        }
        tap("手动记录感受")
        ui.onNodeWithText("记录感受").assertIsDisplayed()
    }

    @Test
    fun scheduleRequiresConfirmationAndBlocksASecondBooking() {
        enterDemo()
        val repo = ui.runOnIdle { ViewModelProvider(ui.activity)[AppModel::class.java].repo }
        val tomorrow = java.time.LocalDate.now().plusDays(1).toString()
        fun events() = runBlocking {
            repo
                .get(
                    com.anban.network.Op.getPersonalEvents,
                    query = mapOf("start_date" to tomorrow, "end_date" to tomorrow),
                )
                .rows()
        }
        fun requestPreview() {
            ui.waitUntil(10000) {
                ui.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isNotEmpty()
            }
            val input = ui.onNode(hasSetTextAction())
            input.performTextReplacement("帮我安排明天15点去图书馆复习")
            input.performImeAction()
            ui.waitUntil(15000) { ui.onAllNodesWithText("确认变更").fetchSemanticsNodes().isNotEmpty() }
            ui.onNodeWithText("明天 15:00–16:00 · 去图书馆复习").assertExists()
        }
        requestPreview()
        tap("查看日程详情")
        ui.onNodeWithText("60 分钟", substring = true).assertExists()
        tap("拒绝")
        ui.waitUntil(10000) { ui.onAllNodesWithText("确认变更").fetchSemanticsNodes().isEmpty() }
        check(events().isEmpty())
        requestPreview()
        tap("确认变更")
        ui.onNodeWithText("确认").performClick()
        ui.waitUntil(10000) { ui.onAllNodesWithText("确认变更").fetchSemanticsNodes().isEmpty() }
        check(events().single().child("details").str("title") == "去图书馆复习")
        requestPreview()
        ui.onNodeWithText("与已有安排重叠").assertExists()
        ui.onNodeWithText("确认变更").assertIsNotEnabled()
        check(events().size == 1)
    }

    @Test
    fun previewConfirmationAndShortcuts() {
        previewCare()
        tap("免打扰开始")
        ui.onNodeWithText("免打扰结束").assertIsOff()
        tap("每日上限")
        ui.onNodeWithText("确认变更").assertIsNotEnabled()
        tap("免打扰结束")
        ui.onNodeWithText("免打扰开始").assertIsOn()
        tap("确认变更")
        ui.onNodeWithText("确认").performClick()
        ui.waitUntil(10000) { care().str("quiet_start") == "22:00" }
        check(care().str("quiet_end") == "07:00" && care().num("daily_limit") == 2)
        tap("查看课表")
        ui.onNodeWithText("课程表").assertIsSelected()
        ui.onNodeWithContentDescription("返回").performClick()
        tap("编辑个人资料")
        ui.waitUntil(10000) { ui.onAllNodesWithText("保存资料").fetchSemanticsNodes().isNotEmpty() }
        ui.onNodeWithContentDescription("关闭编辑").performClick()
        ui.onNodeWithContentDescription("返回").performClick()
        tap("查看健康状态")
        ui.onNodeWithText("我的状态").assertExists()
        ui.onNodeWithText("陪伴").performClick()
        ui.waitUntil(10000) { ui.onAllNodesWithText("已确认").fetchSemanticsNodes().isNotEmpty() }
        ui.onNodeWithText("确认变更").assertDoesNotExist()
    }

    @Test
    fun stalePreviewDoesNotOverwriteNewerSettings() {
        previewCare()
        val repo = ui.runOnIdle { ViewModelProvider(ui.activity)[AppModel::class.java].repo }
        runBlocking { repo.send(patchCareSettings, body = obj("daily_limit" to 3)) }
        tap("确认变更")
        ui.onNodeWithText("确认").performClick()
        ui.waitUntil(10000) {
            ui.onAllNodesWithText("预览已失效，请重新发起").fetchSemanticsNodes().isNotEmpty()
        }
        ui.onNodeWithText("确认变更").assertDoesNotExist()
        check(care().num("daily_limit") == 3)
    }

    @Test
    fun rejectedPreviewDoesNotChangeCare() {
        previewCare()
        val before = care()
        tap("拒绝")
        ui.waitUntil(10000) { ui.onAllNodesWithText("已拒绝").fetchSemanticsNodes().isNotEmpty() }
        check(before == care())
        ui.onNodeWithText("确认变更").assertDoesNotExist()
    }

    @Test
    fun careTypesAndQuietHoursStayUnderUserControl() {
        enterDemo()
        ui.waitUntil(10000) {
            ui.onAllNodesWithContentDescription("消息中心").fetchSemanticsNodes().isNotEmpty()
        }
        ui.onNodeWithContentDescription("消息中心").performClick()
        tap("关怀与设置")
        tap("日常问候")
        tap("行动预计结束时关怀")
        ui.onAllNodes(hasSetTextAction())[2].performScrollTo().performTextReplacement("25:30")
        ui.onNodeWithText("保存设置").assertIsNotEnabled()
        ui.onAllNodes(hasSetTextAction())[2].performTextReplacement("22:30")
        ui.onAllNodes(hasSetTextAction())[3].performScrollTo().performTextReplacement("07:00")
        tap("保存设置")
        ui.waitUntil(10000) { care().str("quiet_start") == "22:30" }
        check(care()["types"] == value(listOf("action_due", "break", "daily")))
    }

    @Test
    fun courseHasTwoIndependentMeetings() {
        enterDemo()
        ui.waitUntil(10000) { ui.onAllNodesWithText("日程").fetchSemanticsNodes().isNotEmpty() }
        ui.onNodeWithText("日程").performClick()
        tap("课程表")
        tap("建立学期")
        ui.onNodeWithText("确认").performClick()
        ui.waitUntil(10000) { ui.onAllNodesWithText("课程名称").fetchSemanticsNodes().isNotEmpty() }
        ui.onAllNodes(hasSetTextAction())[0].performScrollTo().performTextReplacement("大学英语")
        tap("单周")
        tap("添加上课时段")
        ui.waitUntil(5000) { ui.onAllNodesWithText("三").fetchSemanticsNodes().size == 2 }
        ui.onAllNodesWithText("三")[1].performScrollTo().performClick()
        ui.onAllNodesWithText("双周")[1].performScrollTo().performClick()
        ui.onAllNodesWithText("添加课程").onLast().performScrollTo().performClick()
        ui.onNodeWithText("确认").performClick()
        ui.waitUntil(10000) { ui.onAllNodesWithText("管理课程").fetchSemanticsNodes().isNotEmpty() }
        val repo = ui.runOnIdle { ViewModelProvider(ui.activity)[AppModel::class.java].repo }
        val times = runBlocking {
            repo
                .get(com.anban.network.Op.getTimetable)
                .obj()
                .list("courses")
                .single()
                .child("course")
                .list("times")
        }
        check(times.size == 2 && times[1].num("weekday") == 3)
        check(times[0]["weeks"] == value((1..18 step 2).toList()))
        check(times[1]["weeks"] == value((2..18 step 2).toList()))
    }

    @Test
    fun multiPhotoKeepsOrderAndRejectsOversizedSelection() {
        org.junit.Assume.assumeTrue(android.os.Build.VERSION.SDK_INT >= 29)
        enterDemo()
        val repo = ui.runOnIdle { ViewModelProvider(ui.activity)[AppModel::class.java].repo }
        val resolver = ui.activity.contentResolver
        val uris = mutableListOf<android.net.Uri>()
        try {
            for (color in listOf(android.graphics.Color.RED, android.graphics.Color.BLUE)) {
                val attrs =
                    android.content.ContentValues().apply {
                        put(
                            android.provider.MediaStore.Images.Media.DISPLAY_NAME,
                            "anban-test-$color.png",
                        )
                        put(android.provider.MediaStore.Images.Media.MIME_TYPE, "image/png")
                    }
                val uri =
                    resolver.insert(
                        android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
                        attrs,
                    )!!
                uris.add(uri)
                val bitmap =
                    android.graphics.Bitmap.createBitmap(
                        32,
                        32,
                        android.graphics.Bitmap.Config.ARGB_8888,
                    )
                bitmap.eraseColor(color)
                resolver.openOutputStream(uri)!!.use {
                    bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
                }
            }
            runBlocking {
                val ids = repo.photos(uris, "chat")
                check(ids.distinct().size == 2)
                ids.forEachIndexed { i, id ->
                    val url = repo.get(com.anban.network.Op.getFilesIdAccess, id).obj().str("url")
                    val actual = android.util.Base64.decode(url.substringAfter(','), 2)
                    check(
                        actual.contentEquals(
                            resolver.openInputStream(uris[i])!!.use { it.readBytes() }
                        )
                    )
                }
                val error =
                    runCatching { repo.photos(uris, "chat", List(9) { "existing" }) }
                        .exceptionOrNull()
                check((error as? com.anban.common.ApiError)?.code == 15002)
            }
        } finally {
            uris.forEach { resolver.delete(it, null, null) }
        }
    }

    @Test
    fun weeklyPlanSavesPersonalReminderAndMuteChoice() {
        enterDemo()
        ui.waitUntil(10000) { ui.onAllNodesWithText("日程").fetchSemanticsNodes().isNotEmpty() }
        ui.onNodeWithText("日程").performClick()
        tap("新建日程")
        ui.onNode(hasSetTextAction()).performScrollTo().performTextInput("阅读时间")
        tap("每周")
        tap("日程期间暂停主动关怀")
        tap("15 分钟")
        tap("检查冲突")
        tap("保存日程")
        ui.onNodeWithText("确认").performClick()
        ui.waitUntil(10000) { ui.onAllNodesWithText("阅读时间").fetchSemanticsNodes().isNotEmpty() }
        val repo = ui.runOnIdle { ViewModelProvider(ui.activity)[AppModel::class.java].repo }
        fun at(offset: Long) = runBlocking {
            val day = java.time.LocalDate.now().plusDays(offset).toString()
            repo
                .get(
                    com.anban.network.Op.getPersonalEvents,
                    query = mapOf("start_date" to day, "end_date" to day),
                )
                .rows()
        }
        check(at(1).isEmpty())
        val event = at(7).single().child("details")
        check(!event.flag("mute_care") && event.num("reminder_minutes") == 15)
    }

    @Test
    fun queuedChatAndInterruptRestoreOnlyCurrentTask() {
        enterDemo()
        ui.waitUntil(10000) { ui.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isNotEmpty() }
        val model = ui.runOnIdle { ViewModelProvider(ui.activity)[AppModel::class.java] }
        val repo = model.repo
        val room = runBlocking { repo.get(com.anban.network.Op.getConversations).rows().first().id }
        ui.runOnIdle {
            model.run {
                suspend fun ask(mode: String) {
                    val result =
                        send(
                            com.anban.network.Op.postConversationsIdMessages,
                            room,
                            obj("text" to "调整关怀设置", "mode" to mode),
                        )
                    model.generate(room, result, mode == "interrupt")
                }
                ask("queue")
                ask("queue")
                check(model.state.value.queued.size == 1)
                ask("interrupt")
            }
        }
        ui.waitUntil(12000) { ui.onAllNodesWithText("确认变更").fetchSemanticsNodes().isNotEmpty() }
        check(model.state.value.queued.isEmpty())
        check(runBlocking { repo.tasks.find(model.state.value.user.str("public_id")) }.isEmpty())
        check(
            runBlocking { repo.get(com.anban.network.Op.getConversationsIdMessages, room).rows() }
                .count { it.str("sender") == "assistant" } == 1
        )
    }

    @Test
    fun onlyConfirmedExplorationsAdvanceProgress() {
        enterDemo()
        for (step in 0..2) {
            ui.waitUntil(10000) { ui.onAllNodesWithText("探索").fetchSemanticsNodes().isNotEmpty() }
            ui.onNodeWithText("探索").performClick()
            tap("推荐活动")
            tap("接受行动")
            tap("开始计时")
            tap(if (step == 0) "中止行动" else "确认完成")
            ui.onNodeWithText("确认").performClick()
            if (step == 0) {
                tap("喜欢")
                ui.onNodeWithText("探索完成", substring = true).assertDoesNotExist()
            } else {
                tap(if (step == 1) "点亮「初出发」" else "探索完成  +1")
                ui.onNodeWithText("累计完成 $step 次", substring = true).assertExists()
                tap("收起图鉴")
            }
            tap("跳过反馈")
            ui.waitUntil(10000) { ui.onAllNodesWithText("探索").fetchSemanticsNodes().isNotEmpty() }
        }
        ui.onNodeWithText("探索").performClick()
        tap("探索足迹")
        ui.onNodeWithText("已点亮 1 / 6").assertExists()
    }

    @Test
    fun startWithoutWearableAndFinishByHand() {
        enterDemo()
        tap("换一组")
        ui.onNodeWithText("给我一个画画的灵感").assertExists()
        tap("换一组")
        ui.onNodeWithText("下节课前能做什么？").assertExists()
        tap("换一组")
        tap("还有五分钟，想拍照")
        ui.onNodeWithText("探索").performClick()
        tap("探索足迹")
        ui.onNodeWithText("已点亮 0 / 6").assertExists()
        tap("收起图鉴")
        tap("10 分钟")
        ui.onNodeWithText("10 分钟").assertIsSelected()
        ui.onNodeWithText("陪伴").performClick()
        ui.waitUntil(10000) {
            ui.onAllNodes(hasSetTextAction() and hasText("还有五分钟，想拍照"))
                .fetchSemanticsNodes()
                .isNotEmpty()
        }
        ui.onNodeWithContentDescription("发送").performClick()
        tap("接受行动")
        tap("开始计时")
        tap("暂停")
        ui.onNodeWithContentDescription("返回").performClick()
        ui.waitUntil(10000) { ui.onAllNodesWithText("返回计时").fetchSemanticsNodes().isNotEmpty() }
        ui.onNodeWithText("返回计时").performClick()
        tap("继续计时")
        tap("确认完成")
        ui.onNodeWithText("确认").performClick()
        tap("点亮「初出发」")
        ui.onNodeWithText("已点亮 1 / 6").assertExists()
        tap("收起图鉴")
        tap("喜欢")
        tap("提交反馈")
        ui.waitUntil(10000) { ui.onAllNodesWithText("记忆管理").fetchSemanticsNodes().isNotEmpty() }
    }
}
