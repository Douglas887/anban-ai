package com.anban.health

import android.content.ActivityNotFoundException
import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Watch
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.anban.common.ApiError
import com.anban.data.*
import com.anban.database.Pending
import com.anban.designsystem.*
import com.anban.model.*
import com.anban.network.*
import com.anban.network.Op.*
import java.time.*
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

private val states =
    mapOf(
        "queued" to "排队中",
        "running" to "处理中",
        "success" to "任务成功",
        "partial" to "部分成功",
        "failed" to "失败",
        "skipped" to "已跳过",
        "revoked" to "授权已撤回",
        "completed" to "处理完成",
    )
private val phases = mapOf("initial" to "近 7 天", "backfill" to "补齐近 30 天", "incremental" to "增量同步")

private fun label(task: Obj) =
    (phases[task.str("phase")] ?: "同步") + " · " + (states[task.str("status")] ?: "状态待确认")

private fun stamp(value: String) =
    runCatching {
            Instant.parse(value)
                .atZone(ZoneId.systemDefault())
                .format(DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm"))
        }
        .getOrDefault("")

@Composable
internal fun HuaweiPanel(vm: ClientModel) {
    val state by vm.state.collectAsStateWithLifecycle()
    val owner = state.user.str("public_id")
    val client = remember(vm) { HuaweiSync(vm.repo.api) }
    val context = LocalContext.current
    var grant by remember { mutableStateOf<Obj?>(null) }
    var sync by remember { mutableStateOf<Obj?>(null) }
    var cleanup by remember { mutableStateOf<Obj?>(null) }
    var checking by remember { mutableStateOf(true) }
    var history by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    var returning by rememberSaveable { mutableStateOf(false) }
    var unavailable by rememberSaveable { mutableStateOf(false) }
    val active = grant?.str("status") == "active"

    LaunchedEffect(state.revision, owner) {
        checking = true
        error = ""
        try {
            val fresh = client.status()
            grant = fresh
            val connected = fresh.str("status") == "active"
            if (connected) returning = false else sync = null
            val pending = vm.repo.tasks.find(owner).firstOrNull { it.kind == "huawei-cleanup" }
            if (pending != null) {
                checking = false
                while (true) {
                    val current = client.cleanup(pending.task)
                    cleanup = current
                    if (!current.pendingSync()) {
                        if (current.str("status") == "completed") {
                            vm.repo.tasks.finish(owner, pending.task)
                            vm.refresh()
                        }
                        break
                    }
                    delay(2000)
                }
            } else if (connected) cleanup = null
            if (connected) {
                val latest = client.latest()
                sync = latest
                checking = false
                if (latest != null && latest.pendingSync()) {
                    client.follow(latest).collect { sync = it }
                    vm.refresh()
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (e is ApiError && e.code in setOf(10001, 10002, 10004)) vm.failed(e)
            else {
                if (checking) {
                    grant = null
                    sync = null
                }
                error = if (e is ApiError) e.message.orEmpty() else "暂时无法获取最新状态，请刷新重试"
            }
        } finally {
            checking = false
        }
    }

    fun perform(block: suspend () -> Unit) {
        vm.run {
            try {
                block()
            } catch (e: ApiError) {
                if (e.code == 12003) {
                    unavailable = true
                    return@run
                }
                if (e.code in setOf(12001, 12005)) vm.refresh()
                throw e
            }
        }
    }
    val ready = !checking && !state.busy
    Panel {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Emblem(Icons.Outlined.Watch)
            Column(Modifier.weight(1f)) {
                Heading("华为运动健康")
                Hint(
                    when (grant?.str("status")) {
                        "active" -> "已授权"
                        "expired" -> "授权已过期"
                        "revoked" -> "已断开连接"
                        "none" -> "尚未授权"
                        else -> if (checking) "正在检查授权" else "状态待确认"
                    }
                )
            }
            Link("刷新", ready) {
                unavailable = false
                vm.refresh()
            }
        }
        if (error.isNotBlank()) Text(error, color = clay)
        if (unavailable) Hint(if (active) "暂未开放健康数据同步。" else "华为接入尚未开放，暂时无法发起授权。")
        if (active) {
            val scopes = grant?.get("scopes")?.jsonArray.orEmpty().map { it.jsonPrimitive.content }
            if (scopes.isNotEmpty())
                Fold(Icons.Outlined.Watch, "授权范围", "共 ${scopes.size} 项") {
                    scopes.forEach { Text(it.removePrefix("https://www.huawei.com/healthkit/")) }
                }
            if (
                grant?.str("data_access").isNullOrBlank() ||
                    grant?.str("data_access") == "unverified"
            )
                Hint("健康记录可读性尚未验证。请在华为运动健康中确认已开启数据共享。")
            stamp(grant?.str("last_sync_at").orEmpty())
                .takeIf { it.isNotBlank() }
                ?.let { Hint("最近同步  $it") }
            sync?.let { current ->
                SyncDetails(current)
                val retry = current.retryableMetrics()
                if (!current.pendingSync() && retry.isNotEmpty())
                    Link("重试暂时失败的指标", ready) { perform { sync = client.start(retry) } }
            }
            Primary(
                if (sync?.pendingSync() == true) "正在同步…" else "同步数据",
                ready && sync?.pendingSync() != true,
            ) {
                perform { sync = client.start() }
            }
            Link(if (history) "收起同步历史" else "历史同步") { history = !history }
            if (history)
                Load(vm, getHealthSyncHistory) { page ->
                    if (page.rows().isEmpty()) Hint("暂无同步记录")
                    page.rows().forEach { item ->
                        key(item.id) {
                            var open by remember { mutableStateOf(false) }
                            Link(label(item)) { open = !open }
                            if (open) SyncDetails(item)
                        }
                    }
                }
        } else if (grant != null && !unavailable) {
            if (returning) Hint("尚未确认授权。完成华为授权后请返回这里刷新。") else Hint("经你授权后，安伴将通过华为运动健康同步数据。")
        }
        cleanup?.let { task ->
            Hint("断开后的处理进度 · " + (states[task.str("status")] ?: "待确认"))
            if (task.num("error_code") > 0) Hint(ApiError(task.num("error_code")).message.orEmpty())
        }
        if (grant?.str("status") == "revoked") Hint("安伴已停止读取。若要撤回华为侧权限，请前往华为授权管理。")
        if (grant != null && cleanup?.pendingSync() != true) {
            Confirm(
                if (active || grant?.str("status") == "expired") "重新授权" else "连接华为运动健康",
                "前往华为选择授权范围，完成后请返回安伴。",
                ready,
            ) {
                perform {
                    val url = client.authorizationUrl()
                    try {
                        CustomTabsIntent.Builder().build().launchUrl(context, Uri.parse(url))
                        returning = true
                        unavailable = false
                    } catch (_: ActivityNotFoundException) {
                        vm.notice("请先安装可打开授权页面的浏览器")
                    }
                }
            }
            if (
                active ||
                    grant?.str("status") == "expired" ||
                    grant?.str("status") == "revoked" ||
                    cleanup?.str("status") == "failed"
            ) {
                val choices =
                    if (active || grant?.str("status") == "expired") listOf(false, true)
                    else listOf(true)
                choices.forEach { delete ->
                    val title =
                        if (!delete) "断开并保留历史"
                        else if (grant?.str("status") == "revoked") "删除已导入的历史" else "断开并删除历史"
                    Confirm(
                        title,
                        "安伴将停止读取。" +
                            (if (delete) "已导入的设备记录将被删除，无法恢复。" else "保留已导入的历史记录。") +
                            "华为侧权限需在华为授权管理中另行撤回。",
                        ready,
                    ) {
                        perform {
                            val job = client.disconnect(delete)
                            grant = null
                            sync = null
                            cleanup = job
                            returning = false
                            unavailable = false
                            vm.repo.tasks.save(Pending(owner, "huawei-cleanup", "huawei", job.id))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SyncDetails(task: Obj) {
    Text(label(task))
    if (task.pendingSync()) LinearProgressIndicator(Modifier.fillMaxWidth())
    task.list("metrics").forEach { m ->
        val span =
            if (m.str("from").isNotBlank() && m.str("to").isNotBlank())
                "  ${m.str("from")} 至 ${m.str("to")}"
            else ""
        Hint((names[m.str("metric")] ?: "其他指标") + " · " + (states[m.str("status")] ?: "待确认") + span)
        if (m.num("error_code") > 0) Hint(ApiError(m.num("error_code")).message.orEmpty())
    }
}
