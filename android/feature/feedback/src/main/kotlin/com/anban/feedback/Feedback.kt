package com.anban.feedback

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.semantics.Role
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
fun Feedback(vm: ClientModel, go: (String) -> Unit) {
    val state by vm.state.collectAsStateWithLifecycle()
    val target = state.feedback
    var rating by remember { mutableIntStateOf(0) }
    var text by remember { mutableStateOf("") }
    var use by remember { mutableStateOf(false) }
    var tags by remember { mutableStateOf(setOf<String>()) }
    val completed = target.str("status") == "completed"
    Page(if (completed) "" else "感觉怎么样？") {
        if (completed) {
            key(target.id) { ExplorationProgress(vm, celebrating = true) }
            Hint("本次计时 ${actionDuration(target.num("elapsed_seconds"))}")
            Title("感觉怎么样？")
        }
        Hint("不想回答也没关系。长期记忆会另外征求你的同意。")
        Panel {
            Heading("给这次行动打分")
            val tick = selectionTick()
            Row(
                Modifier.fillMaxWidth().selectableGroup(),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                val faces =
                    listOf(
                        Icons.Outlined.SentimentVeryDissatisfied,
                        Icons.Outlined.SentimentNeutral,
                        Icons.Outlined.SentimentSatisfiedAlt,
                        Icons.Outlined.SentimentVerySatisfied,
                    )
                listOf("不喜欢", "一般", "喜欢", "很喜欢").forEachIndexed { i, label ->
                    val selected = rating == i + 1
                    val scale by
                        animateFloatAsState(
                            if (selected) 1.16f else 1f,
                            spring(.5f, 450f),
                            label = "rating",
                        )
                    val background by
                        animateColorAsState(
                            if (selected) sage else paper,
                            label = "rating background",
                        )
                    Column(
                        Modifier.weight(1f)
                            .clip(RoundedCornerShape(16.dp))
                            .background(background)
                            .selectable(selected, role = Role.RadioButton) {
                                if (!selected) tick()
                                rating = i + 1
                            }
                            .padding(vertical = 14.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Icon(
                            faces[i],
                            null,
                            Modifier.size(30.dp).scale(scale),
                            tint = if (selected) pine else muted,
                        )
                        Text(label, fontSize = 13.sp, color = if (selected) pine else muted)
                    }
                }
            }
            Load(vm, getFeedbackTags) { list ->
                list.rows().forEach { t ->
                    Toggle(t.str("name"), t.id in tags) {
                        tags = if (it) tags + t.id else tags - t.id
                    }
                }
            }
            Field("比如，下次想留在室内", text) { text = it }
            Load(vm, getUsersMeSettings) { settings ->
                if (settings.obj().flag("feedback_use")) Toggle("允许本条反馈用于推荐", use) { use = it }
                else {
                    Hint("个性化已关闭。开启后，仍需逐条选择是否允许使用。")
                    Confirm("开启反馈个性化", "允许已单独授权的反馈参与后续推荐？") {
                        vm.run { send(patchUsersMeSettings, body = obj("feedback_use" to true)) }
                    }
                }
            }
            Primary("提交反馈", !state.busy && (rating > 0 || text.isNotBlank() || tags.isNotEmpty())) {
                vm.run {
                    var body = obj("allow_personalization" to use)
                    if (rating > 0) body = body.with("rating" to rating)
                    if (text.isNotBlank()) body = body.with("text" to text)
                    if (tags.isNotEmpty()) body = body.with("tag_ids" to tags)
                    send(
                        if (target.str("status") == "skipped") postRecommendationsIdFeedback
                        else postActionsIdFeedback,
                        target.id,
                        body,
                    )
                    vm.notice("反馈已提交")
                    go("memory")
                }
            }
            Link("跳过反馈") { go("chat") }
        }
    }
}
