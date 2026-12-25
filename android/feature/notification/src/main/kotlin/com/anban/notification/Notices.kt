package com.anban.notification

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.anban.data.*
import com.anban.designsystem.*
import com.anban.model.*
import com.anban.network.*
import com.anban.network.Op.*
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

@Composable
fun Notices(vm: ClientModel, go: (String) -> Unit) {
    val ctx = LocalContext.current
    val permission =
        rememberLauncherForActivityResult(RequestPermission()) { granted ->
            if (granted) vm.run { send(patchUsersMeSettings, body = obj("push_enabled" to true)) }
            else vm.notice("仍可在消息中心查看提醒")
        }
    var category by remember { mutableStateOf("") }
    Page("消息中心") {
        var pane by remember { mutableIntStateOf(0) }
        ChoicesBar(listOf("站内消息", "关怀与设置"), pane) { pane = it }
        if (pane == 0) {
            Load(vm, getNotificationsUnreadCount) { count ->
                Heading("${count.obj().num("total")} 条未读")
            }
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                listOf(
                        listOf("" to "全部", "care" to "关怀", "schedule" to "日程"),
                        listOf("activity" to "行动", "achievement" to "成就", "system" to "系统"),
                    )
                    .forEach { group ->
                        Row(
                            Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            group.forEach { (k, label) ->
                                FilterChip(
                                    category == k,
                                    { category = k },
                                    {
                                        Box(
                                            Modifier.fillMaxWidth(),
                                            contentAlignment = Alignment.Center,
                                        ) {
                                            Text(label)
                                        }
                                    },
                                    modifier = Modifier.weight(1f),
                                )
                            }
                        }
                    }
            }
            val filter = if (category.isEmpty()) emptyMap() else mapOf("category" to category)
            Load(vm, getNotifications, query = filter) { r ->
                if (r.rows().isEmpty())
                    Panel { EmptyLine(Icons.Outlined.MarkEmailRead, "暂无消息", "新提醒会出现在这里。") }
                r.rows()
                    .distinctBy { it.id }
                    .forEach { n ->
                        Panel(if (n.containsKey("read_at")) Color.White else sage) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                Emblem(Icons.Outlined.MailOutline, Color.White)
                                Heading(n.str("title"))
                            }
                            Text(n.str("body"))
                            Row {
                                Link("查看") {
                                    vm.run {
                                        val detail = get(getNotificationsId, n.id).obj()
                                        send(postNotificationsIdRead, n.id)
                                        go(
                                            when (detail.str("category")) {
                                                "care" -> "chat"
                                                "schedule" -> "schedule"
                                                "activity",
                                                "achievement" -> "explore"
                                                else -> "profile"
                                            }
                                        )
                                    }
                                }
                                Confirm("删除提醒", "对话内容会保留。") {
                                    vm.run { send(deleteNotificationsId, n.id) }
                                }
                            }
                        }
                    }
                Link("当前分类全部已读") {
                    vm.run {
                        send(
                            postNotificationsReadAll,
                            body = if (category.isEmpty()) null else obj("category" to category),
                        )
                    }
                }
            }
        }
        if (pane == 1) {
            Heading("主动关怀")
            Load(vm, getCareSettings) { r ->
                val s = r.obj()
                var enabled by remember(s) { mutableStateOf(s.flag("enabled")) }
                val existing = (s["types"] as? JsonArray).orEmpty().map { it.jsonPrimitive.content }.toSet()
                var followUp by remember(s) { mutableStateOf("action_due" in existing) }
                var limit by remember(s) { mutableStateOf(s.str("daily_limit")) }
                var gap by remember(s) { mutableStateOf(s.str("min_gap_min")) }
                var start by remember(s) { mutableStateOf(s.str("quiet_start")) }
                var end by remember(s) { mutableStateOf(s.str("quiet_end")) }
                Panel {
                    Toggle("接收主动关怀", enabled) { enabled = it }
                    Toggle("行动预计结束时关怀", followUp) { followUp = it }
                    Hint("需服务端开放该类型。暂停或完成行动会取消原提醒。")
                    Field("每天最多几次", limit) { limit = it }
                    Field("间隔分钟", gap) { gap = it }
                    Field("免打扰开始 HH:mm", start) { start = it }
                    Field("免打扰结束 HH:mm", end) { end = it }
                    Primary("保存设置", start.isBlank() == end.isBlank() &&
                        (limit.toIntOrNull() ?: -1) >= 0 && (gap.toIntOrNull() ?: -1) >= 0) {
                        vm.run {
                            send(
                                patchCareSettings,
                                body =
                                    obj(
                                        "enabled" to enabled,
                                        "types" to (if (followUp) existing + "action_due" else existing - "action_due"),
                                        "daily_limit" to limit.toInt(),
                                        "min_gap_min" to gap.toInt(),
                                        "quiet_start" to start.ifBlank { null },
                                        "quiet_end" to end.ifBlank { null },
                                    ),
                            )
                            vm.notice("设置已保存")
                        }
                    }
                    Link(if (s.containsKey("paused_until")) "恢复关怀" else "暂停一天") {
                        vm.run {
                            send(
                                patchCareSettings,
                                body =
                                    obj(
                                        "paused_until" to
                                            if (s.containsKey("paused_until")) null
                                            else java.time.OffsetDateTime.now().plusDays(1)
                                    ),
                            )
                        }
                    }
                }
            }
            Load(vm, getUsersMeSettings) { r ->
                Panel {
                    val s = r.obj()
                    Toggle("系统通知", s.flag("push_enabled")) {
                        if (
                            it &&
                                Build.VERSION.SDK_INT >= 33 &&
                                ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) !=
                                    PackageManager.PERMISSION_GRANTED
                        )
                            permission.launch(Manifest.permission.POST_NOTIFICATIONS)
                        else vm.run { send(patchUsersMeSettings, body = obj("push_enabled" to it)) }
                    }
                    Hint("推送渠道尚未开放。站内消息不受系统权限影响。")
                    Row(
                        Modifier.horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        mapOf("full" to "完整", "summary" to "简略", "private" to "隐藏").forEach {
                            (k, label) ->
                            FilterChip(
                                s.str("preview") == k,
                                {
                                    vm.run {
                                        send(patchUsersMeSettings, body = obj("preview" to k))
                                    }
                                },
                                { Text(label) },
                            )
                        }
                    }
                }
            }
        }
    }
}
