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
    var term by remember { mutableStateOf("") }
    var draft by remember { mutableStateOf("") }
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
                        val ctx = androidx.compose.ui.platform.LocalContext.current
                        MenuRow(Icons.Outlined.CalendarMonth, "开学周一", date) {
                            chooseDay(ctx, LocalDate.parse(date)) {
                                if (it.dayOfWeek == DayOfWeek.MONDAY) date = it.toString()
                                else vm.notice("请选择周一")
                            }
                        }
                        Confirm(
                            "建立学期",
                            "从 $date 开始，共 18 周，每天 8 节，每节 45 分钟。上午 8 点、下午 14 点开始，每小时一节。",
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
                                            "weeks" to 18,
                                            "timezone" to ZoneId.systemDefault().id,
                                            "starts_on" to LocalDate.parse(date),
                                            "slots" to slots,
                                        ),
                                )
                            }
                        }
                    }
                else {
                    terms.forEach { t ->
                        Link(t.child("details").str("name")) {
                            term = t.id
                            draft = ""
                        }
                    }
                    val current = terms.find { it.id == term } ?: terms.first()
                    Load(vm, getTimetable, query = mapOf("semester_id" to current.id)) { data ->
                        val table = data.obj()
                        val version = table.num("version")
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
                                course.list("times").forEach { t ->
                                    Hint(
                                        "周${t.num("weekday")} · 第 ${t.num("first_slot")}–${t.num("last_slot")} 节 · ${t.str("location")}"
                                    )
                                }
                                var rename by remember(item) { mutableStateOf(course.str("name")) }
                                var editing by remember(item) { mutableStateOf(false) }
                                Link(if (editing) "收起" else "管理课程") { editing = !editing }
                                if (editing) {
                                    Field("修改课程名称", rename) { rename = it }
                                    Confirm(
                                        "保存课程",
                                        rename,
                                        rename.isNotBlank() && rename != course.str("name"),
                                    ) {
                                        vm.run {
                                            send(
                                                patchCoursesId,
                                                item.id,
                                                obj(
                                                    "course" to course.with("name" to rename),
                                                    "version" to version,
                                                ),
                                            )
                                        }
                                    }
                                    var day by remember(item) { mutableStateOf(today.toString()) }
                                    Field("停课日期", day) { day = it }
                                    Confirm("停课一次", "确认 $day 停课？") {
                                        vm.run {
                                            send(
                                                postTimetableExceptions,
                                                body =
                                                    obj(
                                                        "course_id" to item.id,
                                                        "kind" to "cancel",
                                                        "original_day" to LocalDate.parse(day),
                                                        "version" to version,
                                                    ),
                                            )
                                        }
                                    }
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
                        var name by remember { mutableStateOf("") }
                        var weekday by remember { mutableStateOf("1") }
                        var slot by remember { mutableStateOf("1") }
                        Fold(
                            Icons.Outlined.Add,
                            "添加课程",
                            "手动填写或上传课表截图",
                            startOpen = table.list("courses").isEmpty(),
                        ) {
                            Field("每周课程名称", name) { name = it }
                            Field("星期几（1–7）", weekday) { weekday = it }
                            Field("第几节", slot) { slot = it }
                            Confirm("添加课程", "每周 $weekday 第 $slot 节 · $name", name.isNotBlank()) {
                                vm.run {
                                    val time =
                                        obj(
                                            "weekday" to weekday.toInt(),
                                            "first_slot" to slot.toInt(),
                                            "last_slot" to slot.toInt(),
                                            "weeks" to
                                                (1..current.child("details").num("weeks")).toList(),
                                        )
                                    send(
                                        postCourses,
                                        body =
                                            obj(
                                                "semester_id" to current.id,
                                                "version" to version,
                                                "course" to
                                                    obj("name" to name, "times" to listOf(time)),
                                            ),
                                    )
                                    name = ""
                                }
                            }
                            Pick("上传截图并识别") { uri ->
                                vm.run {
                                    val file = photo(uri, "timetable")
                                    draft =
                                        send(
                                                postTimetableRecognize,
                                                body =
                                                    obj(
                                                        "semester_id" to current.id,
                                                        "file_ids" to listOf(file),
                                                    ),
                                            )
                                            .id
                                }
                            }
                        }
                        if (draft.isNotBlank())
                            Load(vm, getTimetableImportsId, draft) { r ->
                                val d = r.obj()
                                when (d.str("status")) {
                                    "ready" -> Review(vm, d, table) { draft = "" }
                                    "queued" -> Link("正在识别 · 刷新") { vm.refresh() }
                                    else -> Hint("草稿已处理或识别失败")
                                }
                            }
                    }
                }
            }
        }
    }
}

@Composable
private fun Review(vm: ClientModel, d: Obj, table: Obj, done: () -> Unit) {
    var rows by remember(d) { mutableStateOf(d.list("courses")) }
    var replace by remember(d) { mutableStateOf(false) }
    var checked by remember(d) { mutableStateOf(false) }
    Panel(honey) {
        Heading("核对识别结果")
        d.list("issues").forEach { Hint(it.str("field") + " · " + it.str("reason")) }
        rows.forEachIndexed { i, c ->
            Field("课程名称", c.str("name")) { s ->
                rows = rows.toMutableList().apply { set(i, c.with("name" to s)) }
                checked = false
            }
            c.list("times").forEachIndexed { j, t ->
                fun update(k: String, v: Any) {
                    val times = c.list("times").toMutableList().apply { set(j, t.with(k to v)) }
                    rows = rows.toMutableList().apply { set(i, c.with("times" to times)) }
                    checked = false
                }
                mapOf("weekday" to "星期", "first_slot" to "起始节", "last_slot" to "结束节").forEach {
                    (k, label) ->
                    Field(label, t.str(k)) { update(k, it.toIntOrNull() ?: 0) }
                }
                var weeks by
                    remember(c.id, j) {
                        mutableStateOf(t["weeks"]?.jsonArray?.joinToString(",").orEmpty())
                    }
                Field("周次，逗号分隔", weeks) {
                    weeks = it
                    update("weeks", it.split(",").mapNotNull(String::toIntOrNull))
                }
            }
        }
        Toggle("替换原课程（默认合并）", replace) {
            replace = it
            checked = false
        }
        if (replace) {
            val absent =
                d.child("diff")["absent"]?.jsonArray?.map { it.jsonPrimitive.content }.orEmpty()
            Hint(
                "待移除：" +
                    absent.joinToString { id ->
                        table.list("courses").find { it.id == id }?.child("course")?.str("name")
                            ?: id
                    }
            )
        }
        Toggle("我已核对以上课程与变更", checked) { checked = it }
        Confirm("确认导入", "将提交校对后的课表，保留个人日程。", checked && rows.isNotEmpty()) {
            vm.run {
                val courses = rows.map { obj("id" to it.id, "course" to Obj(it - "id")) }
                send(
                    postTimetableImport,
                    body =
                        obj(
                            "import_id" to d.id,
                            "version" to d.num("version"),
                            "mode" to if (replace) "replace" else "merge",
                            "courses" to courses,
                            "confirmed" to true,
                        ),
                )
                done()
            }
        }
    }
}

@Composable
private fun Events(vm: ClientModel) {
    val context = androidx.compose.ui.platform.LocalContext.current
    var date by rememberSaveable { mutableStateOf(today.toString()) }
    var title by remember { mutableStateOf("") }
    var start by remember { mutableStateOf("12:00") }
    var end by remember { mutableStateOf("12:30") }
    var repeat by remember { mutableStateOf(false) }
    var conflict by remember(date, start, end) { mutableStateOf<Obj?>(null) }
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
        Toggle("每天重复", repeat) { repeat = it }
        fun time(s: String) =
            LocalDate.parse(date)
                .atTime(LocalTime.parse(s))
                .atZone(ZoneId.systemDefault())
                .toOffsetDateTime()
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
            if (overlap) {
                Hint("与现有安排冲突，可选时段")
                check.list("alternatives").forEach { Hint(it.str("start") + " – " + it.str("end")) }
            }
            Confirm(
                if (overlap) "允许重叠并保存" else "保存日程",
                "$title · $date $start–$end，提前 5 分钟提醒，期间暂停关怀。",
                title.isNotBlank(),
            ) {
                vm.run {
                    var event =
                        obj(
                            "title" to title,
                            "start" to time(start),
                            "end" to time(end),
                            "timezone" to ZoneId.systemDefault().id,
                            "mute_care" to true,
                            "reminder_minutes" to 5,
                        )
                    if (repeat) event = event.with("repeat" to obj("frequency" to "daily"))
                    send(
                        postPersonalEvents,
                        body = obj("event" to event, "allow_conflict" to overlap),
                    )
                    conflict = null
                    title = ""
                    repeat = false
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
                    Hint(
                        details.str("start").substringAfter('T').take(5) +
                            " – " +
                            details.str("end").substringAfter('T').take(5)
                    )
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
                                        "occurrence_date" to date,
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
                                            "occurrence_date" to date,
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
