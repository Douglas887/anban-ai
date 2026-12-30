package com.anban.app

import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.lifecycle.ViewModelProvider
import kotlinx.coroutines.runBlocking
import org.junit.Rule
import org.junit.Test

class ProfileTest {
    @get:Rule val ui = createAndroidComposeRule<MainActivity>()

    private fun find(text: String): SemanticsNodeInteraction {
        ui.waitUntil(10000) { ui.onAllNodesWithText(text).fetchSemanticsNodes().size == 1 }
        return ui.onNodeWithText(text)
    }

    @Test
    fun demoAboutShowsInstalledVersionWithoutDirectInstall() {
        val model = ui.runOnIdle { ViewModelProvider(ui.activity)[AppModel::class.java] }
        runBlocking { model.repo.api.clear() }
        ui.waitUntil(10000) { ui.onAllNodes(isToggleable()).fetchSemanticsNodes().isNotEmpty() }
        ui.onNode(isToggleable()).performClick()
        find("注册并进入").performScrollTo().performClick()
        find("跳过，直接对话").performScrollTo().performClick()
        find("我的").performClick()
        find("设置").performScrollTo().performClick()
        find("关于安伴").performScrollTo().performClick()
        find("当前版本 ${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})").assertExists()
        ui.onNodeWithText("检查更新").assertDoesNotExist()
        check(model.container.updates == null)
    }

    @Test
    fun editProfileAndReopenSelections() {
        val demo = ui.runOnIdle { ViewModelProvider(ui.activity)[AppModel::class.java].repo.api }
        runBlocking { demo.clear() }
        ui.waitUntil(10000) { ui.onAllNodes(isToggleable()).fetchSemanticsNodes().isNotEmpty() }
        ui.onNode(isToggleable()).performClick()
        find("注册并进入").performScrollTo().performClick()
        find("跳过，直接对话").performScrollTo().performClick()
        find("我的").performClick()
        find("个人资料").performScrollTo().performClick()
        find("大三").performClick()
        find("起床").performClick()
        find("06:30").performClick()
        find("保存资料").performClick()
        find("大三 · 06:30 起床").assertExists()
        find("成长目标").performScrollTo().performClick()
        find("规律作息").performClick()
        find("保存成长目标 · 已选 1 项").performClick()
        find("兴趣").performScrollTo().performClick()
        find("摄影").performClick()
        ui.onNode(hasSetTextAction()).performScrollTo().performTextInput("观鸟、摄影")
        find("保存兴趣 · 已选 2 项").performClick()
        find("65%").assertExists()
        find("兴趣").performScrollTo().performClick()
        find("摄影").assertIsOn()
        ui.onNodeWithContentDescription("移除观鸟").performScrollTo().performClick()
        find("保存兴趣 · 已选 1 项").performClick()
        find("摄影").assertExists()
        find("规律作息").assertExists()
    }
}
