package com.anban.app

import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.room.Room
import androidx.test.platform.app.InstrumentationRegistry
import com.anban.common.ApiError
import com.anban.data.ClientModel
import com.anban.data.Repository
import com.anban.database.Recovery
import com.anban.datastore.Credentials
import com.anban.datastore.LocalStore
import com.anban.designsystem.AnbanTheme
import com.anban.health.Health
import com.anban.model.*
import com.anban.network.*
import com.anban.network.Op.*
import java.util.UUID
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.toList
import kotlinx.serialization.json.jsonArray
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

/** Opt-in only. Both endpoints must be local disposable instances, never a shared account. */
class HuaweiBackendTest {
    @get:Rule val ui = createComposeRule()

    private fun waitFor(label: String) {
        ui.waitUntil(20000) {
            ui.onAllNodes(hasText(label, substring = true) and isEnabled())
                .fetchSemanticsNodes()
                .isNotEmpty()
        }
    }

    private suspend fun checkPanel(api: Backend, session: Obj) {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val db = Room.inMemoryDatabaseBuilder(context, Recovery::class.java).build()
        val vm =
            ui.runOnIdle { ClientModel(Repository(api, db.tasks(), LocalStore(context), context)) }
        val visible = androidx.compose.runtime.mutableStateOf(true)
        try {
            vm.activate(session)
            ui.setContent { AnbanTheme { if (visible.value) Health(vm) } }
            // This account has already completed the delete-history scenario.
            waitFor("已断开连接")
            // Only the local test provider simulates a browser return.
            val sync = HuaweiSync(api)
            sync.authorizationUrl()
            while (sync.status().str("status") != "active") delay(250)
            ui.runOnIdle { vm.refresh() }
            waitFor("健康记录可读性尚未验证")
            waitFor("部分成功")
            waitFor("重试暂时失败的指标")
            val disconnect = "断开并保留历史"
            ui.onNodeWithText(disconnect).performScrollTo().performClick()
            ui.onNodeWithText("确认").performClick()
            waitFor("已断开连接")
            waitFor("断开后的处理进度 · 处理完成")
            ui.onNodeWithText("同步数据").assertDoesNotExist()
        } finally {
            ui.runOnIdle { visible.value = false }
            ui.waitForIdle()
            db.close()
        }
    }

    private suspend fun expectCode(code: Int, block: suspend () -> Unit) {
        try {
            block()
            fail("Expected service code $code")
        } catch (e: ApiError) {
            assertEquals(code, e.code)
        }
    }

    @Test
    fun localBackend() {
        val mode = InstrumentationRegistry.getArguments().getString("anbanHuaweiTest")
        assumeTrue(
            mode in listOf("closed", "fixture") && BuildConfig.API == "https://localhost:18443"
        )
        val fixture = mode == "fixture"
        val store =
            object : Credentials {
                override fun read(): String? = null

                override fun write(value: String?) {}
            }
        val api = Backend(if (fixture) "https://localhost:18444" else BuildConfig.API, store)
        val sync = HuaweiSync(api)
        runBlocking {
            withTimeout(60000) {
                val body =
                    obj(
                        "username" to "android_" + UUID.randomUUID().toString().take(8),
                        "password" to UUID.randomUUID().toString(),
                        "device_id" to UUID.randomUUID().toString(),
                        "device_name" to "Android isolated",
                        "agreement_accepted" to true,
                    )
                val session = api.call(CallSpec(postAuthRegister, body = body)).obj()
                try {
                    assertEquals("none", sync.status().str("status"))
                    assertNull(sync.latest())
                    expectCode(12001) { sync.start() }
                    if (!fixture) {
                        expectCode(12003) { sync.authorizationUrl() }
                        assertEquals("none", sync.status().str("status"))
                    } else {
                        // The isolated upstream completes a synthetic callback outside Android.
                        assertTrue(
                            sync
                                .authorizationUrl()
                                .startsWith("https://oauth-login.cloud.huawei.com/")
                        )
                        while (sync.status().str("status") != "active") delay(250)
                        val grant = sync.status()
                        assertEquals("unverified", grant.str("data_access"))
                        assertEquals(3, grant.getValue("scopes").jsonArray.size)
                        val task = sync.start()
                        val frames = sync.follow(task).toList()
                        assertTrue(frames.all { it.id == task.id })
                        assertTrue(frames.any { it.pendingSync() })
                        val last = frames.last()
                        assertEquals("partial", last.str("status"))
                        assertEquals(listOf("heart_rate"), last.retryableMetrics())
                        assertTrue(
                            last.list("metrics").any {
                                it.str("metric") == "steps" &&
                                    it.str("status") == "success" &&
                                    it.str("from").isNotBlank()
                            }
                        )
                        assertEquals(last.id, sync.latest()?.id)
                        assertEquals(
                            last.id,
                            api.call(CallSpec(getHealthSyncHistory)).rows().first().id,
                        )
                        assertEquals(last.id, sync.start(last.retryableMetrics()).id)
                        assertTrue(
                            api.call(CallSpec(getHealthOverview)).obj().list("values").none {
                                it.str("value").isNotBlank()
                            }
                        )
                        val job = sync.disconnect(deleteHistory = true)
                        assertEquals("revoked", sync.status().str("status"))
                        expectCode(12001) { sync.start() }
                        var result = job
                        while (result.pendingSync()) {
                            delay(300)
                            result = sync.cleanup(job.id)
                        }
                        assertEquals("completed", result.str("status"))
                        checkPanel(api, session)
                    }
                } finally {
                    api.call(CallSpec(postAuthLogout))
                }
            }
        }
    }
}
