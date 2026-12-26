package com.anban.schedule

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.anban.data.*
import com.anban.designsystem.*
import com.anban.model.*
import com.anban.network.Op.*
import java.time.*
import kotlinx.serialization.json.*

internal fun parseWeeks(input: String, max: Int): List<Int> {
    val result = sortedSetOf<Int>()
    for (part in input.replace('，', ',').split(',')) {
        val ends = part.split('-').map { it.trim().toIntOrNull() ?: return emptyList() }
        if (ends.size !in 1..2 || ends.first() !in 1..max || ends.last() !in ends.first()..max)
            return emptyList()
        result.addAll(ends.first()..ends.last())
    }
    return result.toList()
}

internal fun validCourse(course: Obj, term: Obj): Boolean {
    val slots = term.list("slots").map { it.num("slot") }
    val times = course.list("times")
    return course.str("name").trim().length in 1..100 &&
        course.str("teacher").length <= 64 &&
        times.size in 1..32 &&
        times.all { t ->
            val weeks = t["weeks"] as? JsonArray
            t.num("weekday") in 1..7 &&
                t.num("first_slot") in slots &&
                t.num("last_slot") in slots &&
                t.num("first_slot") <= t.num("last_slot") &&
                t.str("location").length <= 128 &&
                !weeks.isNullOrEmpty() &&
                weeks.all { it.jsonPrimitive.intOrNull in 1..term.num("weeks") }
        }
}

@Composable
internal fun CourseFields(course: Obj, term: Obj, update: (Obj) -> Unit) {
    val max = term.num("weeks")
    val slots = term.list("slots").map { it.num("slot") }
    val times = course.list("times")
    fun saveTimes(list: List<Obj>) = update(course.with("times" to list))
    Field("课程名称", course.str("name")) { update(course.with("name" to it)) }
    Field("任课老师（可选）", course.str("teacher")) { update(course.with("teacher" to it)) }
    times.forEachIndexed { i, t ->
        fun change(next: Obj) = saveTimes(times.toMutableList().apply { set(i, next) })
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Heading("时段 ${i+1}")
            if (times.size > 1)
                Link("移除时段") { saveTimes(times.filterIndexed { index, _ -> index != i }) }
        }
        ChoicesBar(
            listOf("一", "二", "三", "四", "五", "六", "日"),
            (t.num("weekday") - 1).coerceIn(0, 6),
        ) {
            change(t.with("weekday" to it + 1))
        }
        if (t.num("weekday") !in 1..7) Hint("请选择星期")
        listOf("first_slot" to "开始节次", "last_slot" to "结束节次").forEach { (k, label) ->
            Hint(label)
            Row(
                Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                slots.forEach { slot ->
                    FilterChip(
                        t.num(k) == slot,
                        {
                            var next = t.with(k to slot)
                            if (k == "first_slot" && slot > t.num("last_slot"))
                                next = next.with("last_slot" to slot)
                            change(next)
                        },
                        { Text("第 $slot 节") },
                        enabled = k == "first_slot" || slot >= t.num("first_slot"),
                    )
                }
            }
        }
        val input = (t["weeks"] as? JsonArray)?.joinToString(",").orEmpty()
        val currentWeeks = t["weeks"] as? JsonArray
        var raw by remember { mutableStateOf<Pair<JsonElement?, String>?>(null) }
        Row {
            listOf("每周", "单周", "双周").forEachIndexed { mode, label ->
                Link(label) {
                    raw = null
                    change(t.with("weeks" to (1..max).filter { mode == 0 || it % 2 == mode % 2 }))
                }
            }
        }
        Field("周次（如 1-4,6,8）", raw?.takeIf { it.first == currentWeeks }?.second ?: input) { s ->
            val weeks = value(parseWeeks(s, max))
            raw = weeks to s
            change(t.with("weeks" to weeks))
        }
        if (currentWeeks.isNullOrEmpty()) Hint("请填写第 1 至 $max 周内的有效周次")
        Field("上课地点（可选）", t.str("location")) { change(t.with("location" to it)) }
    }
    Link("添加上课时段", times.size < 32 && slots.isNotEmpty()) {
        saveTimes(
            times +
                obj(
                    "weekday" to 1,
                    "first_slot" to slots.first(),
                    "last_slot" to slots.first(),
                    "weeks" to (1..max).toList(),
                )
        )
    }
}

@Composable
internal fun ExceptionEditor(vm: ClientModel, item: Obj, term: Obj, version: Int) {
    val ctx = LocalContext.current
    val times = item.child("course").list("times")
    val zone = ZoneId.of(term.str("timezone"))
    val first = LocalDate.parse(term.str("starts_on"))
    var mode by remember { mutableIntStateOf(0) }
    var index by remember { mutableIntStateOf(0) }
    if (times.isEmpty()) return
    Heading("临时变更")
    ChoicesBar(listOf("停课", "调课", "补课"), mode) { mode = it }
    if (times.size > 1)
        Row(Modifier.horizontalScroll(rememberScrollState())) {
            times.forEachIndexed { i, t ->
                FilterChip(
                    index == i,
                    { index = i },
                    { Text("周${t.num("weekday")} · 第${t.num("first_slot")}节") },
                )
            }
        }
    val time = times[index]
    val days =
        time["weeks"]!!.jsonArray.map {
            first.plusWeeks(it.jsonPrimitive.long - 1).plusDays(time.num("weekday") - 1L)
        }
    var original by
        remember(index) {
            mutableStateOf(days.firstOrNull { !it.isBefore(LocalDate.now(zone)) } ?: days.last())
        }
    var dest by remember(original) { mutableStateOf(original) }
    val slots = term.list("slots")
    var start by
        remember(index) {
            mutableStateOf(slots.first { it.num("slot") == time.num("first_slot") }.str("start"))
        }
    var end by
        remember(index) {
            mutableStateOf(slots.first { it.num("slot") == time.num("last_slot") }.str("end"))
        }
    if (mode != 2)
        Link("原课次  $original") {
            chooseDay(ctx, original) { if (it in days) original = it else vm.notice("当天没有这个时段的课") }
        }
    if (mode != 0) {
        Link("新日期  $dest") { chooseDay(ctx, dest) { dest = it } }
        Row {
            listOf(start, end).forEachIndexed { i, t ->
                Link((if (i == 0) "开始 " else "结束 ") + t) {
                    val p = LocalTime.parse(t)
                    android.app
                        .TimePickerDialog(
                            ctx,
                            { _, h, m ->
                                if (i == 0) start = LocalTime.of(h, m).toString()
                                else end = LocalTime.of(h, m).toString()
                            },
                            p.hour,
                            p.minute,
                            true,
                        )
                        .show()
                }
            }
        }
        if (start >= end) Hint("结束时间需晚于开始时间")
    }
    val summary =
        when (mode) {
            0 -> "停课 $original"
            1 -> "$original 调至 $dest $start–$end"
            else -> "补课 $dest $start–$end"
        }
    Confirm("确认课次变更", summary, mode == 0 || start < end) {
        var body =
            obj(
                "course_id" to item.id,
                "schedule_index" to index,
                "kind" to listOf("cancel", "move", "add")[mode],
                "version" to version,
            )
        if (mode != 2) body = body.with("original_day" to original)
        if (mode != 0)
            body =
                body.with(
                    "start" to dest.atTime(LocalTime.parse(start)).atZone(zone).toInstant(),
                    "end" to dest.atTime(LocalTime.parse(end)).atZone(zone).toInstant(),
                )
        val request = body
        vm.run {
            send(postTimetableExceptions, body = request)
            vm.notice("课次已更新")
        }
    }
}
