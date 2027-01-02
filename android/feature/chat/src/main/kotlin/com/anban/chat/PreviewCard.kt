package com.anban.chat

import androidx.compose.foundation.layout.Row
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.anban.data.ClientModel
import com.anban.designsystem.*
import com.anban.model.*
import java.time.Instant
import kotlinx.coroutines.delay

@Composable
internal fun PreviewCard(block: Obj, message: Obj, vm: ClientModel) {
    val preview = remember(block) { previewOf(block) }
    if (preview == null) {
        Hint("无法核对这项变更，请重新获取预览")
        return
    }
    val state by vm.state.collectAsStateWithLifecycle()
    val label = state.handled[preview.key]
    if (
        message.str("status") == "completed" &&
            message.str("is_selected") == "false" &&
            label == null
    ) {
        LaunchedEffect(preview.key) { vm.handled(preview.key, "此版本的预览已失效") }
    }
    var expired by remember(preview) { mutableStateOf(!Instant.now().isBefore(preview.expires)) }
    LaunchedEffect(preview, label) {
        if (label == null && !expired) {
            delay((preview.expires.toEpochMilli() - System.currentTimeMillis()).coerceAtLeast(0))
            expired = true
        }
    }
    var selected by remember(preview) { mutableStateOf(preview.changes.keys.toSet()) }
    val editable =
        message.isSelectedAnswer() && !expired && label == null && !state.busy && state.task == null
    fun decide(confirm: Boolean) {
        val request = preview.request(confirm, selected, Instant.now())
        if (request == null) vm.notice("请重新核对预览及所选字段") else vm.decidePreview(preview.key, request)
    }

    Panel {
        Heading(preview.operation.title)
        if (label != null) {
            Hint(label)
            return@Panel
        }
        if (expired) {
            Hint("预览已过期，请重新发起")
            return@Panel
        }
        if (preview.operation.kind == "schedule_card") SchedulePreview(preview)
        else {
            Hint("本机时间 · ${preview.expires.displayTime()} 前有效")
            if (preview.partial && editable)
                Hint(if ("quiet_start" in preview.changes) "只保存勾选项，免打扰起止时间需一起调整" else "只保存勾选的变更")
            preview.changes.forEach { (name, raw) ->
                val field = fieldLabel(name)
                if (preview.partial && editable)
                    Toggle(field, name in selected) {
                        selected = preview.toggle(selected, name, it)
                    }
                else Text(field)
                if (name == "range") Hint(describe(raw))
                else {
                    val change = raw.obj()
                    Hint("原来  " + describe(change["before"], name))
                    Text("改为  " + describe(change["after"], name))
                }
            }
        }
        if (preview.conflicts.isNotEmpty()) {
            Text("与已有安排重叠", color = clay)
            preview.conflicts.forEach {
                Hint(describe(it["start"], "start") + " 至 " + describe(it["end"], "end"))
            }
            if (preview.blocked) Hint("请调整时间后重新预览")
        }
        if (!editable) {
            Hint(if (message.isEmpty()) "回答完成后可核对" else "仅供查看")
            return@Panel
        }
        val details =
            when {
                preview.partial -> "仅提交所选的 ${selected.size} 项变更。"
                preview.conflicts.isNotEmpty() -> "确认保留时间重叠并提交整项变更？"
                preview.operation == Operation.Delete -> "将按所示范围删除日程，请核对日期。"
                else -> "确认提交本次预览的全部内容？"
            }
        Row {
            Confirm("确认变更", details, !preview.blocked && selected.isNotEmpty()) { decide(true) }
            Link("拒绝") { decide(false) }
        }
    }
}
