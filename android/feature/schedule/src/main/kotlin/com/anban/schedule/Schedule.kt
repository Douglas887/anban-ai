package com.anban.schedule

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anban.data.*
import com.anban.designsystem.*
import com.anban.model.*
import com.anban.network.*
import com.anban.network.Op.*
import java.time.*
import java.time.temporal.TemporalAdjusters
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

private val today
    get() = LocalDate.now()

@Composable
fun Schedule(vm: ClientModel, showTimetable: Boolean = false) {
    var term by rememberSaveable { mutableStateOf("") }
    var date by remember {
        mutableStateOf(today.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY)).toString())
    }
    var tab by rememberSaveable { mutableIntStateOf(if (showTimetable) 1 else 0) }
    Page("课表与日程") {
        ChoicesBar(listOf("个人日程", "课程表"), tab) { tab = it }
        if (tab == 0) Events(vm)
        if (tab == 1) {
            Load(vm, getSchedulesCurrentScene) { scene ->
                if (scene.obj().str("scene") == "in_class") Hint("上课中，主动关怀暂停")
            }
            Load(vm, getSemesters) { result ->
                val terms = result.rows()
                if (terms.isEmpty())
                    Panel {
                        EmptyLine(
                            Icons.Outlined.School,
                            "新学期从哪天开始？",
                            "选择开学第一周的周一，之后可手动添加课程或导入课表截图。",
                        )
                        var semesterWeeks by rememberSaveable { mutableStateOf("18") }
                        Field("教学周数（1–52）", semesterWeeks) { semesterWeeks = it }
                        val ctx = androidx.compose.ui.platform.LocalContext.current
                        MenuRow(Icons.Outlined.CalendarMonth, "开学周一", date) {
                            chooseDay(ctx, LocalDate.parse(date)) {
                                if (it.dayOfWeek == DayOfWeek.MONDAY) date = it.toString()
                                else vm.notice("请选择周一")
                            }
                        }
                        Confirm(
                            "建立学期",
                            "从 $date 开始，共 $semesterWeeks 周，每天 8 节，每节 45 分钟。上午 8 点、下午 14 点开始，每小时一节。",
                            semesterWeeks.toIntOrNull() in 1..52,
                        ) {
                            vm.run {
                                val slots =
                                    listOf(8, 9, 10, 11, 14, 15, 16, 17).mapIndexed { i, h ->
                                        obj(
                                            "slot" to i + 1,
                                            "start" to LocalTime.of(h, 0),
                                            "end" to LocalTime.of(h, 45),
                                        )
                                    }
                                send(
                                    postSemesters,
                                    body =
                                        obj(
                                            "name" to "本学期",
                                            "weeks" to semesterWeeks.toInt(),
                                            "timezone" to ZoneId.systemDefault().id,
                                            "starts_on" to LocalDate.parse(date),
                                            "slots" to slots,
                                        ),
                                )
                            }
                        }
                    }
                else {
                    terms.forEach { t -> Link(t.child("details").str("name")) { term = t.id } }
                    val current = terms.find { it.id == term } ?: terms.first()
                    Load(vm, getTimetable, query = mapOf("semester_id" to current.id)) { data ->
                        val table = data.obj()
                        val version = table.num("version")
                        val details = current.child("details")
                        val owner = vm.state.value.user.str("public_id")
                        var draft by remember(owner, current.id) { mutableStateOf("") }
                        LaunchedEffect(owner, current.id) {
                            val saved =
                                vm.repo.tasks.find(owner).firstOrNull {
                                    it.kind == "timetable" && it.resource == current.id
                                }
                            if (draft.isEmpty() && saved != null) draft = saved.task
                        }
                        fun discard() {
                            val id = draft
                            vm.run {
                                tasks.finish(owner, id)
                                draft = ""
                            }
                        }
                        table.list("exceptions").forEach { ex ->
                            val course = table.list("courses").find { it.id == ex.str("course_id") }
                            Hint(
                                course?.child("course")?.str("name").orEmpty() +
                                    " · " +
                                    ex.str("original_day") +
                                    " · " +
                                    when (ex.str("kind")) {
                                        "cancel" -> "停课"
                                        "move" -> "调课"
                                        else -> "补课"
                                    }
                            )
                        }
                        table.list("courses").forEach { item ->
                            Panel {
                                val course = item.child("course")
                                Heading(course.str("name"))
                                if (course.str("teacher").isNotBlank())
                                    Hint("任课老师 · " + course.str("teacher"))
                                course.list("times").forEach { t ->
                                    Hint(
                                        "周${"一二三四五六日"[t.num("weekday")-1]} · 第 ${t.num("first_slot")}–${t.num("last_slot")} 节" +
                                            t.str("location").let {
                                                if (it.isBlank()) "" else " · $it"
                                            }
                                    )
                                    val weeks = t["weeks"]!!.jsonArray.map { it.jsonPrimitive.int }
                                    val all = (1..details.num("weeks")).toList()
                                    Hint(
                                        when (weeks) {
                                            all -> "每周"
                                            all.filter { it % 2 == 1 } -> "单周"
                                            all.filter { it % 2 == 0 } -> "双周"
                                            else -> "第 " + weeks.joinToString("、") + " 周"
                                        }
                                    )
                                }
                                var updated by remember(item) { mutableStateOf(course) }
                                var editing by remember(item) { mutableStateOf(false) }
                                Link(if (editing) "收起" else "管理课程") { editing = !editing }
                                if (editing) {
                                    CourseFields(updated, details) { updated = it }
                                    Confirm(
                                        "保存课程",
                                        updated.str("name"),
                                        validCourse(updated, details) && updated != course,
                                    ) {
                                        val body = obj("course" to updated, "version" to version)
                                        vm.run {
                                            send(patchCoursesId, item.id, body)
                                            vm.notice("课程已更新")
                                        }
                                    }
                                    ExceptionEditor(vm, item, details, version)
                                    Confirm("删除课程", "个人日程会保留。") {
                                        vm.run {
                                            send(
                                                deleteCoursesId,
                                                item.id,
                                                query = mapOf("version" to version.toString()),
                                            )
                                        }
                                    }
                                }
                            }
                        }
                        val initial =
                            remember(details) {
                                val slot = details.list("slots").first().num("slot")
                                obj(
                                    "times" to
                                        listOf(
                                            obj(
                                                "weekday" to 1,
                                                "first_slot" to slot,
                                                "last_slot" to slot,
                                                "weeks" to (1..details.num("weeks")).toList(),
                                            )
                                        )
                                )
                            }
                        var courseDraft by remember(current.id) { mutableStateOf(initial) }
                        Fold(
                            Icons.Outlined.Add,
                            "添加课程",
                            "手动填写或上传课表截图",
                            startOpen = table.list("courses").isEmpty(),
                        ) {
                            CourseFields(courseDraft, details) { courseDraft = it }
                            Confirm(
                                "添加课程",
                                courseDraft.str("name") +
                                    " · 共 " +
                                    courseDraft.list("times").size +
                                    " 个上课时段",
                                validCourse(courseDraft, details),
                            ) {
                                val body =
                                    obj(
                                        "semester_id" to current.id,
                                        "version" to version,
                                        "course" to courseDraft,
                                    )
                                vm.run {
                                    send(postCourses, body = body)
                                    courseDraft = initial
                                    vm.notice("课程已添加")
                                }
                            }
                            if (draft.isBlank())
                                PickMany("上传截图并识别") { uris ->
                                    vm.run {
                                        val files = photos(uris, "timetable")
                                        val taskId =
                                            send(
                                                    postTimetableRecognize,
                                                    body =
                                                        obj(
                                                            "semester_id" to current.id,
                                                            "file_ids" to files,
                                                        ),
                                                )
                                                .id
                                        tasks.save(
                                            com.anban.database.Pending(
                                                owner,
                                                "timetable",
                                                current.id,
                                                taskId,
                                            )
                                        )
                                        draft = taskId
                                    }
                                }
                        }
                        if (draft.isNotBlank()) {
                            Link("放弃本次草稿") { discard() }
                            Load(vm, getTimetableImportsId, draft) { r ->
                                val d = r.obj()
                                when (d.str("status")) {
                                    "ready" -> Review(vm, d, table, details) { draft = "" }
                                    "queued" -> Link("正在识别 · 刷新") { vm.refresh() }
                                    else ->
                                        Hint(
                                            if (d.num("error_code") == 15003) "草稿已过期，请重新上传"
                                            else "草稿已处理或识别失败，请重新上传"
                                        )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Review(vm: ClientModel, d: Obj, table: Obj, details: Obj, done: () -> Unit) {
    var rows by remember(d) { mutableStateOf(d.list("courses")) }
    var replace by remember(d) { mutableStateOf(false) }
    var checked by remember(d, table.num("version")) { mutableStateOf(false) }
    var removals by remember(d) { mutableStateOf(setOf<String>()) }
    val stale = d.num("version") != table.num("version")
    Panel(honey) {
        Heading("核对识别结果")
        if (stale) Hint("课表已有变更，请重新上传并核对")
        d.list("issues").forEach { issue ->
            val row = rows.indexOfFirst { it.id == issue.str("field") }
            Hint(
                (if (row < 0) issue.str("field") else "课程 " + (row + 1)) +
                    " · " +
                    issue.str("reason")
            )
        }
        rows.forEachIndexed { i, c ->
            Heading("课程 " + (i + 1))
            CourseFields(c, details) { next ->
                rows = rows.toMutableList().apply { set(i, next) }
                checked = false
            }
        }
        val absent = d.child("diff")["absent"]?.jsonArray.orEmpty().map { it.jsonPrimitive.content }
        if (absent.isNotEmpty()) {
            Toggle("移除截图中未出现的旧课程", replace) {
                replace = it
                removals = emptySet()
                checked = false
            }
            if (replace)
                absent.forEach { id ->
                    val name =
                        table.list("courses").find { it.id == id }?.child("course")?.str("name")
                            ?: id
                    Toggle("移除 · " + name, id in removals) {
                        removals = if (it) removals + id else removals - id
                        checked = false
                    }
                }
        }
        Toggle("我已核对以上课程与变更", checked) { checked = it }
        val valid = rows.isNotEmpty() && rows.all { validCourse(it, details) }
        if (!valid) Hint("请补全课程名称、节次与周次")
        Confirm(
            "确认导入",
            "导入 ${rows.size} 门课程，移除 ${removals.size} 门旧课，保留个人日程。",
            checked && valid && !stale && (!replace || removals.isNotEmpty()),
        ) {
            val body = importBody(d, rows, removals)
            vm.run {
                send(postTimetableImport, body = body)
                tasks.finish(vm.state.value.user.str("public_id"), d.id)
                done()
            }
        }
    }
}

internal fun importBody(d: Obj, rows: List<Obj>, removals: Set<String>): Obj {
    val courses = rows.map { obj("id" to it.id, "course" to Obj(it - "id")) }
    val body =
        obj(
            "import_id" to d.id,
            "version" to d.num("version"),
            "courses" to courses,
            "confirmed" to true,
        )
    return if (removals.isEmpty()) body.with("mode" to "merge")
    else body.with("mode" to "replace", "remove_ids" to removals.sorted())
}

@Composable
private fun Events(vm: ClientModel) {
    val context = androidx.compose.ui.platform.LocalContext.current
    var date by rememberSaveable { mutableStateOf(today.toString()) }
    var title by remember { mutableStateOf("") }
    var start by remember { mutableStateOf("12:00") }
    var end by remember { mutableStateOf("12:30") }
    var frequency by remember { mutableIntStateOf(0) }
    var weekdays by remember(date) { mutableStateOf(setOf(LocalDate.parse(date).dayOfWeek.value)) }
    var until by remember(date) { mutableStateOf<LocalDate?>(null) }
    var reminder by remember { mutableStateOf<Int?>(5) }
    var mute by remember { mutableStateOf(true) }
    val repeatLabels = listOf("不重复", "每天", "每周")
    var conflict by
        remember(date, start, end, frequency, weekdays, until) { mutableStateOf<Obj?>(null) }
    val selected = LocalDate.parse(date)
    Week(selected) { date = it.toString() }
    Row(
        Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Heading(
            if (selected == today) "今天的安排" else "${selected.monthValue}月${selected.dayOfMonth}日"
        )
        if (selected != today) Link("回到今天") { date = today.toString() }
    }
    Fold(Icons.Outlined.Add, "新建日程", "查看空档，安排提醒") {
        var periods by remember(date) { mutableStateOf<List<Obj>?>(null) }
        Row {
            Link("查看空档") {
                vm.run { periods = get(getSchedulesFreeTime, query = mapOf("date" to date)).rows() }
            }
            Link("推荐半小时时段") {
                vm.run {
                    periods =
                        api.call(
                                CallSpec(
                                    postSchedulesSuggestions,
                                    body = obj("date" to date, "duration_minutes" to 30),
                                )
                            )
                            .rows()
                }
            }
        }
        if (periods?.isEmpty() == true) Hint("暂无可用时段")
        periods?.forEach { p -> Hint(p.str("start") + " – " + p.str("end")) }
        Field("日程名称", title) { title = it }
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            listOf("开始" to start, "结束" to end).forEachIndexed { i, (label, t) ->
                OutlinedButton(
                    {
                        val time = LocalTime.parse(t)
                        android.app
                            .TimePickerDialog(
                                context,
                                { _, h, m ->
                                    val newTime = LocalTime.of(h, m).toString()
                                    if (i == 0) start = newTime else end = newTime
                                },
                                time.hour,
                                time.minute,
                                true,
                            )
                            .show()
                    },
                    Modifier.weight(1f).heightIn(min = 48.dp),
                    contentPadding = PaddingValues(4.dp),
                ) {
                    Text("$label  $t", fontSize = 14.sp)
                }
            }
        }
        Heading("重复安排")
        ChoicesBar(repeatLabels, frequency) { frequency = it }
        if (frequency == 2) {
            Hint("选择每周重复的日期，包含首次日期")
            Row(
                Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                "一二三四五六日"
                    .forEachIndexed { i, day ->
                        val weekday = i + 1
                        FilterChip(
                            weekday in weekdays,
                            {
                                weekdays =
                                    if (weekday in weekdays) weekdays - weekday
                                    else weekdays + weekday
                            },
                            { Text("周$day") },
                            enabled = weekday != selected.dayOfWeek.value,
                        )
                    }
            }
        }
        if (frequency != 0) {
            Row {
                Link("截止日期 · " + (until?.toString() ?: "不限")) {
                    chooseDay(context, until ?: selected.plusWeeks(4)) {
                        if (it >= selected) until = it else vm.notice("截止日期不能早于首次日程")
                    }
                }
                if (until != null) Link("清除") { until = null }
            }
        }
        Heading("提前提醒")
        Row(
            Modifier.horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            listOf(null, 0, 5, 10, 15, 30, 60).forEach { m ->
                FilterChip(
                    reminder == m,
                    { reminder = m },
                    {
                        Text(
                            when (m) {
                                null -> "不提醒"
                                0 -> "准时"
                                else -> "$m 分钟"
                            }
                        )
                    },
                )
            }
        }
        if (reminder != null) Hint("当前仅保存提醒时间，系统推送尚未开放。")
        Toggle("日程期间暂停主动关怀", mute) { mute = it }
        fun time(s: String) =
            LocalDate.parse(date)
                .atTime(LocalTime.parse(s))
                .atZone(ZoneId.systemDefault())
                .toInstant()
        val ordered = LocalTime.parse(start) < LocalTime.parse(end)
        if (!ordered) Hint("结束时间需要晚于开始时间")
        Link("检查冲突", ordered) {
            vm.run {
                conflict =
                    send(
                        postSchedulesCheckConflicts,
                        body = obj("start" to time(start), "end" to time(end)),
                    )
            }
        }
        conflict?.let { check ->
            val overlap = check.list("conflicts").isNotEmpty()
            if (frequency != 0) Hint("已检查首次时段，后续冲突以保存时的校验为准。")
            if (overlap) {
                Hint("与现有安排冲突，可选时段")
                check.list("alternatives").forEach { Hint(it.str("start") + " – " + it.str("end")) }
            }
            Confirm(
                if (overlap) "允许重叠并保存" else "保存日程",
                "$title · $date $start–$end · " +
                    repeatLabels[frequency] +
                    (if (frequency != 0 && until != null) " 至 $until" else "") +
                    (if (mute) " · 暂停关怀" else ""),
                title.trim().length in 1..150,
            ) {
                vm.run {
                    var event =
                        obj(
                            "title" to title,
                            "start" to time(start),
                            "end" to time(end),
                            "timezone" to ZoneId.systemDefault().id,
                            "mute_care" to mute,
                        )
                    reminder?.let { event = event.with("reminder_minutes" to it) }
                    if (frequency != 0) {
                        var rule = obj("frequency" to if (frequency == 1) "daily" else "weekly")
                        if (frequency == 2) rule = rule.with("weekdays" to weekdays.sorted())
                        until?.let { rule = rule.with("until" to it) }
                        event = event.with("repeat" to rule)
                    }
                    send(
                        postPersonalEvents,
                        body = obj("event" to event, "allow_conflict" to overlap),
                    )
                    conflict = null
                    title = ""
                    frequency = 0
                    until = null
                    weekdays = setOf(selected.dayOfWeek.value)
                    vm.notice("日程已保存")
                }
            }
        }
    }
    if (runCatching { LocalDate.parse(date) }.isSuccess)
        Load(vm, getPersonalEvents, query = mapOf("start_date" to date, "end_date" to date)) { r ->
            if (r.rows().isEmpty())
                Panel(sage) {
                    EmptyLine(Icons.Outlined.EventAvailable, "这一天还没有日程", "可以先查看空档，再决定怎么安排。")
                }
            r.rows().forEach { e ->
                Panel {
                    val details = e.child("details")
                    Heading(details.str("title"))
                    fun displayTime(key: String) =
                        OffsetDateTime.parse(details.str(key))
                            .atZoneSameInstant(ZoneId.systemDefault())
                            .toLocalTime()
                            .toString()
                            .take(5)
                    Hint(
                        displayTime("start") +
                            " – " +
                            displayTime("end") +
                            when (details.child("repeat").str("frequency")) {
                                "weekly" -> " · 每周"
                                "daily" -> " · 每天"
                                else -> ""
                            }
                    )
                    if (details.flag("mute_care")) Hint("期间暂停关怀")
                    var editing by remember(e) { mutableStateOf(false) }
                    Link(if (editing) "收起" else "编辑日程") { editing = !editing }
                    if (editing) {
                        var scope by remember(e) { mutableStateOf("single") }
                        if (details.containsKey("repeat"))
                            Row {
                                mapOf("single" to "本次", "future" to "今后", "all" to "全部").forEach {
                                    (k, label) ->
                                    FilterChip(scope == k, { scope = k }, { Text(label) })
                                }
                            }
                        var edit by remember(e) { mutableStateOf(details.str("title")) }
                        Field("更改名称", edit) { edit = it }
                        Confirm("更新日程", edit, edit.isNotBlank() && edit != details.str("title")) {
                            vm.run {
                                send(
                                    patchPersonalEventsId,
                                    e.id,
                                    obj(
                                        "event" to details.with("title" to edit),
                                        "scope" to scope,
                                        "version" to e.num("version"),
                                        "occurrence_date" to
                                            e.str("occurrence_date").ifBlank { date },
                                        "allow_conflict" to false,
                                    ),
                                )
                            }
                        }
                        Confirm("删除日程", "删除所选范围内的日程？") {
                            vm.run {
                                send(
                                    deletePersonalEventsId,
                                    e.id,
                                    query =
                                        mapOf(
                                            "scope" to scope,
                                            "occurrence_date" to
                                                e.str("occurrence_date").ifBlank { date },
                                            "version" to e.str("version"),
                                        ),
                                )
                            }
                        }
                    }
                }
            }
        }
}
