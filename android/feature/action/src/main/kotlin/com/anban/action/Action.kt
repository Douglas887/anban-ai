package com.anban.action

import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.geometry.*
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
fun Action(vm: ClientModel, go: (String) -> Unit) {
    val state by vm.state.collectAsStateWithLifecycle()
    val item = state.action
    val status = item.str("status")
    val plan = state.plan
    fun elapsed() =
        item.num("elapsed_seconds") +
            if (status == "running")
                ((android.os.SystemClock.elapsedRealtime() - state.actionUpdatedAt) / 1000)
                    .toInt()
                    .coerceAtLeast(0)
            else 0
    var seconds by remember(item, state.actionUpdatedAt) { mutableIntStateOf(elapsed()) }
    var note by remember { mutableStateOf("") }
    var files by remember(item.id) { mutableStateOf<List<String>>(emptyList()) }
    LaunchedEffect(item, state.actionUpdatedAt) {
        if (status == "running")
            while (true) {
                delay(500)
                seconds = elapsed()
            }
    }
    fun change(op: Op) =
        vm.run {
            var body = obj("version" to item.num("version"))
            if (op == postActionsIdComplete) {
                body = body.with("confirmed" to true)
                if (note.isNotBlank()) body = body.with("note" to note)
                if (files.isNotEmpty()) body = body.with("file_ids" to files)
            }
            val next = send(op, item.id, body)
            vm.action(next)
            if (next.str("status") in setOf("completed", "cancelled")) {
                vm.feedback(next)
                go("feedback")
            }
        }
    val reached = plan != null && seconds >= plan.minutes * 60L
    Page(
        plan?.title?.ifBlank { "我的行动" } ?: "我的行动",
        when {
            status == "completed" -> "本次计时 ${actionDuration(item.num("elapsed_seconds"))}"
            status == "cancelled" -> "本次行动未计入成长记录。"
            plan == null -> "计时只作参考，完成后请亲自确认。"
            else -> "计划 ${plan.minutes} 分钟，完成后请亲自确认。"
        },
    ) {
        Panel {
            Box(
                Modifier.align(Alignment.CenterHorizontally)
                    .sizeIn(maxWidth = 232.dp)
                    .fillMaxWidth()
                    .aspectRatio(1f),
                contentAlignment = Alignment.Center,
            ) {
                val progress by
                    animateFloatAsState(
                        if (plan == null) (seconds % 60) / 60f
                        else (seconds / (plan.minutes * 60f)).coerceIn(0f, 1f),
                        tween(450),
                        label = "progress",
                    )
                Canvas(Modifier.fillMaxSize().padding(9.dp)) {
                    val r = size.minDimension / 2
                    val stroke =
                        androidx.compose.ui.graphics.drawscope.Stroke(
                            7.dp.toPx(),
                            cap = StrokeCap.Round,
                        )
                    drawCircle(sage, style = stroke)
                    drawArc(pine, -90f, progress * 360f, false, style = stroke)
                    repeat(60) { i ->
                        val a = Math.PI * i / 30
                        val x = kotlin.math.cos(a).toFloat()
                        val y = kotlin.math.sin(a).toFloat()
                        drawCircle(
                            if (i % 5 == 0) pine else Color(0xffbddbd1),
                            if (i % 5 == 0) 2.dp.toPx() else 1.dp.toPx(),
                            center + Offset(x, y) * (r - 15.dp.toPx()),
                        )
                    }
                }
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Icon(
                        when {
                            status == "paused" -> Icons.Outlined.Pause
                            reached -> Icons.Outlined.Check
                            else -> Icons.Outlined.Timer
                        },
                        null,
                        tint = pine,
                    )
                    Text(
                        "%02d:%02d".format(seconds / 60, seconds % 60),
                        fontSize = 42.sp,
                        lineHeight = 54.sp,
                        color = ink,
                        fontWeight = FontWeight.Bold,
                    )
                    Hint(
                        when (status) {
                            "paused" -> "已暂停"
                            "running" -> if (reached) "已到计划时长" else "正在计时"
                            "accepted" -> "准备开始"
                            "completed" -> "已完成"
                            else -> "已结束"
                        }
                    )
                }
            }
            when (status) {
                "accepted" -> {
                    Primary("开始计时", !state.busy) { change(postActionsIdStart) }
                    Confirm("不计时，直接完成", "确认已经完成这次行动？将记录一次完成，不增加计时时长。", !state.busy) {
                        change(postActionsIdComplete)
                    }
                }
                "paused" -> Primary("继续计时", !state.busy) { change(postActionsIdResume) }
                "running" ->
                    OutlinedButton(
                        onClick = { change(postActionsIdPause) },
                        enabled = !state.busy,
                        modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp),
                        shape = androidx.compose.foundation.shape.RoundedCornerShape(16.dp),
                    ) {
                        Icon(Icons.Outlined.Pause, null, Modifier.size(21.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("暂停")
                    }
                "completed" -> Heading("已完成")
                else -> Hint("行动已结束")
            }
            if (status in listOf("running", "paused")) {
                Fold(
                    Icons.Outlined.EditNote,
                    "记录此刻",
                    if (files.isNotEmpty()) "已添加作品" else note.ifBlank { "可选，写一句话或添加作品" },
                ) {
                    Field("记录此刻（可选）", note) { note = it }
                    Attachments(vm, files) { id ->
                        vm.run {
                            send(deleteFilesId, id)
                            files = files - id
                        }
                    }
                    if (files.size < 10)
                        PickMany(if (files.isEmpty()) "添加作品" else "继续添加作品") { uris ->
                            vm.run { files = photos(uris, "artwork", files) }
                        }
                }
                var done by remember { mutableStateOf(false) }
                Primary("确认完成", !state.busy) { done = true }
                if (done)
                    AlertDialog(
                        onDismissRequest = { done = false },
                        title = { Heading("确认完成") },
                        text = { Text("确认后计为一次完成。只累计实际计时的整秒数，暂停时间不计入。") },
                        confirmButton = {
                            Link("确认") {
                                done = false
                                change(postActionsIdComplete)
                            }
                        },
                        dismissButton = { Link("返回") { done = false } },
                    )
            }
            if (status in listOf("accepted", "running", "paused")) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Confirm("中止行动", "中止不会计入完成。") { change(postActionsIdCancel) }
                    Link("刷新进度") { vm.run { vm.action(get(getActionsIdProgress, item.id).obj()) } }
                }
            }
        }
    }
}
