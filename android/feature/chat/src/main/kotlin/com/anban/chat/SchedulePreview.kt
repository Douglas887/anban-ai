package com.anban.chat

import androidx.compose.material3.Text
import androidx.compose.runtime.*
import com.anban.designsystem.*
import com.anban.model.*
import java.time.*
import java.time.format.DateTimeFormatter

internal data class EventSummary(val title: String, val detail: String)

internal fun eventSummary(event: Obj, now: Instant = Instant.now()): EventSummary? {
    val zone = runCatching { ZoneId.of(event.str("timezone")) }.getOrNull() ?: return null
    fun time(key: String) =
        runCatching { OffsetDateTime.parse(event.str(key)).atZoneSameInstant(zone) }.getOrNull()
    val start = time("start") ?: return null
    val end = time("end") ?: return null
    if (!start.isBefore(end)) return null
    val day = start.toLocalDate()
    val today = now.atZone(zone).toLocalDate()
    val date =
        when (day) {
            today -> "今天"
            today.plusDays(1) -> "明天"
            else ->
                day.format(
                    DateTimeFormatter.ofPattern(if (day.year == today.year) "M月d日" else "yyyy年M月d日")
                )
        }
    val clock = DateTimeFormatter.ofPattern("HH:mm")
    val until =
        if (end.toLocalDate() == day) end.format(clock)
        else
            end.format(
                DateTimeFormatter.ofPattern(
                    if (end.year == start.year) "M月d日 HH:mm" else "yyyy年M月d日 HH:mm"
                )
            )
    val title = event.str("title").ifBlank { "未命名日程" }
    val duration = Duration.between(start, end).toMinutes()
    val details = listOf("location", "repeat", "reminder_minutes", "mute_care")
    val other = event.keys - setOf("title", "start", "end", "timezone") - details.toSet()
    val lines =
        (details + other.sorted())
            .filter { it in event }
            .map { fieldLabel(it) + "  " + describe(event[it], it) }
    return EventSummary(
        "$date ${start.format(clock)}–$until · $title",
        (listOf("$day · $zone · $duration 分钟") + lines).joinToString("\n"),
    )
}

@Composable
internal fun SchedulePreview(preview: Preview) {
    val event = preview.changes.child("event")
    val before = event.child("before")
    val after = event.child("after")
    val update = preview.operation == Operation.Update
    var expanded by remember(preview.key) { mutableStateOf(false) }
    @Composable
    fun entry(data: Obj, label: String) {
        if (label.isNotBlank()) Hint(label)
        val summary = eventSummary(data)
        if (summary == null) Text(describe(data))
        else {
            Heading(summary.title)
            if (expanded) Hint(summary.detail)
        }
    }
    if (preview.operation == Operation.Delete) entry(before, "确认后将删除")
    else {
        entry(after, if (update) "调整后" else "")
        if (update) entry(before, "调整前")
    }
    preview.changes["range"]?.let { Text(describe(it)) }
    if (preview.changes.child("allow_conflict").flag("after")) Text("允许与其他日程重叠", color = clay)
    Link(if (expanded) "收起详情" else "查看日程详情") { expanded = !expanded }
    if (expanded) Hint("有效期至 ${preview.expires.displayTime()}（本机时间）")
    else
        Hint(
            "请在 ${preview.expires.atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofPattern("M月d日 HH:mm"))} 前确认（本机时间）"
        )
}
