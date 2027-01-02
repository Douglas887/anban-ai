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
fun Profile(vm: ClientModel, go: (String) -> Unit, editBasics: Boolean = false) {
    val state by vm.state.collectAsStateWithLifecycle()
    var password by remember { mutableStateOf("") }
    var next by remember { mutableStateOf("") }
    Page("我的") {
        Load(vm, getUsersMeOverview) { data ->
            val overview = data.obj()
            val profile = overview.child("profile")
            val name = profile.str("nickname").ifBlank { state.user.str("username") }
            Panel(sage) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    Box(
                        Modifier.size(56.dp).background(pine, CircleShape),
                        contentAlignment = Alignment.Center,
                    ) {
                        val avatar = profile.str("avatar_file_id")
                        if (avatar.isNotBlank())
                            Picture(vm, avatar, Modifier.size(56.dp).clip(CircleShape))
                        else
                            Text(
                                name.take(1).uppercase(),
                                color = Color.White,
                                fontSize = 26.sp,
                                fontWeight = FontWeight.Bold,
                            )
                    }
                    Column(Modifier.weight(1f)) {
                        Heading(name)
                        Hint("安伴号  " + state.user.str("public_id"))
                    }
                }
                val percent = overview.child("completeness").num("percent")
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Hint("资料完整度")
                    Hint("$percent%")
                }
                LinearProgressIndicator(
                    progress = { percent / 100f },
                    modifier = Modifier.fillMaxWidth().height(6.dp).clip(CircleShape),
                    trackColor = Color.White.copy(.8f),
                )
            }
            ProfileEditors(vm, overview, editBasics)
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
        Load(vm, getUsersMeSettings) { result ->
            val s = result.obj()
            Panel {
                Toggle("允许获准的反馈参与推荐", s.flag("feedback_use")) {
                    vm.run { send(patchUsersMeSettings, body = obj("feedback_use" to it)) }
                }
                Hint("还需在每条反馈中单独选择。关闭后不影响已确认的记忆。")
            }
            Fold(Icons.Outlined.History, "反馈记录") {
                val enabled = s.flag("feedback_use")
                if (!enabled) Hint("总开关已关闭，所有反馈都暂停用于推荐。仍可撤销单条授权。")
                Load(vm, getFeedbackHistory) { list ->
                    if (list.rows().isEmpty()) Hint("还没有提交过反馈")
                    list.rows().forEach { f ->
                        key(f.id) {
                            Panel {
                                val input = f.child("entry")
                                val allowed = input.flag("allow_personalization")
                                val text = input.str("text")
                                Text(
                                    text.ifBlank {
                                        input
                                            .str("rating")
                                            .takeIf { it.isNotEmpty() }
                                            ?.let { "评分 $it / 4" } ?: "标签反馈"
                                    }
                                )
                                Hint(
                                    when {
                                        !allowed -> "本条未授权"
                                        !enabled -> "本条已授权 · 已暂停"
                                        else -> "本条已授权用于推荐"
                                    }
                                )
                                if (allowed || enabled) {
                                    val label = if (allowed) "撤销本条授权" else "授权本条用于推荐"
                                    val message =
                                        if (allowed) "撤销后，后续推荐不再使用这条反馈。已确认的记忆将保留。"
                                        else "允许将这条反馈用于今后的个性化推荐？保存长期记忆仍需另行确认。"
                                    Confirm(label, message, !state.busy) {
                                        vm.run {
                                            send(
                                                patchFeedbackId,
                                                f.id,
                                                obj(
                                                    "version" to f.num("version"),
                                                    "entry" to
                                                        input.with(
                                                            "allow_personalization" to !allowed
                                                        ),
                                                ),
                                            )
                                            vm.notice(if (allowed) "已撤销本条授权" else "已授权本条反馈")
                                        }
                                    }
                                }
                                var edit by remember(f.id, text) { mutableStateOf(text) }
                                Field("补充感受", edit) { edit = it }
                                Confirm(
                                    "更新反馈",
                                    edit,
                                    edit.isNotBlank() && edit != input.str("text"),
                                ) {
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
        Fold(Icons.Outlined.Settings, "设置") {
            MenuRow(Icons.Outlined.Info, "关于安伴", "应用版本") { go("about") }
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
