package com.anban.app

import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.lifecycle.ViewModelProvider
import com.anban.model.*
import com.anban.network.Op.getCareSettings
import com.anban.network.Op.patchCareSettings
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
