package com.anban.profile

import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.text.font.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.anban.data.*
import com.anban.designsystem.*
import com.anban.model.*
import com.anban.network.*
import com.anban.network.Op.*
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

@Composable
fun Profile(vm: ClientModel, go: (String) -> Unit) {
    val state by vm.state.collectAsStateWithLifecycle()
    var password by remember { mutableStateOf("") }
    var next by remember { mutableStateOf("") }
    Page("我的") {
        val user = state.user
        Panel(sage) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                Box(
                    Modifier.size(60.dp).clip(CircleShape).background(pine),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        user.str("username").take(1).uppercase(),
                        color = Color.White,
                        fontSize = 26.sp,
                        fontWeight = FontWeight.Bold,
                    )
                }
                Column(Modifier.weight(1f)) {
                    Heading(user.str("nickname").ifBlank { user.str("username") })
                    Hint("安伴号  " + user.str("public_id"))
                }
            }
            Load(vm, getUsersMeOverview) { data ->
                val progress = data.obj().child("completeness")
                if (progress.containsKey("percent")) {
                    val n = progress.num("percent")
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Hint("资料完整度")
                        Hint("$n%")
                    }
                    LinearProgressIndicator(
                        progress = { n / 100f },
                        modifier = Modifier.fillMaxWidth().height(6.dp).clip(CircleShape),
                        trackColor = Color.White.copy(.8f),
                    )
                }
            }
        }
        Panel {
            MenuRow(Icons.Outlined.Psychology, "记忆与偏好") { go("memory") }
            HorizontalDivider(color = line)
            MenuRow(
                Icons.Outlined.NotificationsNone,
                "消息与主动关怀",
                bg = honey,
                fg = Color(0xff995910),
            ) {
                go("notification")
            }
            HorizontalDivider(color = line)
            MenuRow(
                Icons.Outlined.Watch,
                "手环授权与记录",
                bg = Color(0xffe6f1ff),
                fg = Color(0xff356284),
            ) {
                go("health")
            }
        }
        Fold(Icons.Outlined.Badge, "个人资料") {
            Load(vm, getUsersMeProfile) { result ->
                val p = result.obj()
                var fields by remember(p) { mutableStateOf(empty) }
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    mapOf(
                            "nickname" to "昵称",
                            "grade" to "年级",
                            "bio" to "简介",
                            "wake_time" to "起床 HH:mm",
                            "sleep_time" to "睡觉 HH:mm",
                        )
                        .forEach { (k, label) ->
                            Field(label, if (fields.containsKey(k)) fields.str(k) else p.str(k)) {
                                fields = fields.with(k to it.ifBlank { null })
                            }
                        }
                    Primary("保存资料", fields.isNotEmpty()) {
                        vm.run {
                            send(patchUsersMeProfile, body = fields)
                            vm.notice("资料已保存")
                        }
                    }
                }
            }
        }
        Choices(vm, true)
        Choices(vm, false)
        Load(vm, getUsersMeSettings) { result ->
            val s = result.obj()
            Panel {
                Toggle("允许获准的反馈参与推荐", s.flag("feedback_use")) {
                    vm.run { send(patchUsersMeSettings, body = obj("feedback_use" to it)) }
                }
                Hint("还需在每条反馈中单独选择。关闭后不影响已确认的记忆。")
            }
        }
        Fold(Icons.Outlined.History, "反馈记录") {
            Load(vm, getFeedbackHistory) { list ->
                if (list.rows().isEmpty()) Hint("还没有提交过反馈")
                list.rows().forEach { f ->
                    Panel {
                        val input = f.child("entry")
                        Text(input.str("text").ifEmpty { "评价 " + input.str("rating") })
                        var edit by remember(f) { mutableStateOf(input.str("text")) }
                        Field("补充感受", edit) { edit = it }
                        Confirm("更新反馈", edit, edit.isNotBlank() && edit != input.str("text")) {
                            vm.run {
                                send(
                                    patchFeedbackId,
                                    f.id,
                                    obj(
                                        "version" to f.num("version"),
                                        "entry" to input.with("text" to edit),
                                    ),
                                )
                            }
                        }
                        Confirm("删除反馈", "后续推荐不再引用该反馈，独立记忆保留。") {
                            vm.run {
                                send(
                                    deleteFeedbackId,
                                    f.id,
                                    query = mapOf("version" to f.str("version")),
                                )
                            }
                        }
                    }
                }
            }
        }
        Fold(Icons.Outlined.Shield, "账号安全", "登录设备与密码") {
            Load(vm, getAuthDevices) {
                it.rows().forEach { d -> Hint(d.str("label") + " · " + d.str("last_seen_at")) }
            }
            Field("原密码", password, true) { password = it }
            Field("新密码", next, true) { next = it }
            Confirm("修改密码", "修改后需重新登录。", password.isNotEmpty() && next.isNotEmpty()) {
                vm.run {
                    send(
                        patchAuthPassword,
                        body = obj("old_password" to password, "new_password" to next),
                    )
                    vm.reset()
                }
            }
        }
        Confirm("退出登录", "清除这台设备上的会话和任务信息。") {
            vm.run {
                try {
                    send(postAuthLogout)
                } finally {
                    vm.reset()
                }
            }
        }
    }
}

@Composable
private fun Choices(vm: ClientModel, interest: Boolean) {
    var open by remember { mutableStateOf(false) }
    val title = if (interest) "兴趣" else "成长目标"
    Panel {
        MenuRow(
            if (interest) Icons.Outlined.Interests else Icons.Outlined.Flag,
            title,
            expanded = open,
        ) {
            open = !open
        }
    }
    if (open)
        Load(vm, if (interest) getInterests else getGoals) { options ->
            Load(vm, if (interest) getUsersMeInterests else getUsersMeGoals) { current ->
                val ids = options.rows().map { it.id }.toSet()
                var chosen by
                    remember(current) {
                        mutableStateOf(current.rows().map { it.id }.intersect(ids))
                    }
                var custom by
                    remember(current) {
                        mutableStateOf(
                            current
                                .rows()
                                .filter { it.id !in ids }
                                .joinToString("、") { it.str("name") }
                        )
                    }
                Panel {
                    options.rows().forEach { t ->
                        Toggle(t.str("name"), t.id in chosen) {
                            chosen = if (it) chosen + t.id else chosen - t.id
                        }
                    }
                    Field("自定义，用顿号分隔", custom) { custom = it }
                    Primary("保存$title") {
                        vm.run {
                            send(
                                if (interest) putUsersMeInterests else putUsersMeGoals,
                                body =
                                    obj(
                                        "preset_ids" to chosen,
                                        "custom" to custom.split("、").filter { it.isNotBlank() },
                                    ),
                            )
                            open = false
                        }
                    }
                }
            }
        }
}
