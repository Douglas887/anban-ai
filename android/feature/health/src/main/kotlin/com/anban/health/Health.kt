package com.anban.health

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.shape.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.DirectionsWalk
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.text.font.*
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.anban.data.*
import com.anban.designsystem.*
import com.anban.model.*
import com.anban.network.*
import com.anban.network.Op.*
import java.time.*
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

internal val names =
    mapOf(
        "sleep_duration" to "睡眠",
        "steps" to "步数",
        "heart_rate" to "心率",
        "activity_duration" to "活动",
    )

@Composable
private fun TrendList(data: Obj, zone: ZoneId, metric: String, manual: () -> Unit) {
    val rows = remember(data, zone) { trendRows(data, zone) }
    if (rows.isEmpty()) {
        EmptyLine(Icons.Outlined.Insights, "这段时间暂无${names[metric]}记录", "同步设备后可查看趋势，也可以单独记录自己的感受。")
        Link("手动记录感受", click = manual)
        return
    }
    rows.forEach { row ->
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(row.date, Modifier.weight(1f), color = muted)
            Column(horizontalAlignment = Alignment.End) {
                Text(
                    row.reading ?: "暂无记录",
                    color = if (row.reading == null) muted else ink,
                    fontWeight = FontWeight.Medium,
                )
                when (row.status) {
                    "partial" -> Hint("部分数据")
                    "incomparable" -> Hint("不可比较")
                    "outdated" -> Hint("数据已过期")
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun Health(vm: ClientModel) {
    var detail by remember { mutableStateOf(false) }
    var metric by remember { mutableStateOf("steps") }
    var note by remember { mutableStateOf("") }
    var zone by remember(vm) { mutableStateOf(ZoneId.systemDefault()) }
    LaunchedEffect(vm) {
        try {
            val name = vm.repo.get(getUsersMeSettings).obj().str("timezone")
            if (name.isNotBlank()) zone = ZoneId.of(name)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Keep device time when the account zone is unavailable.
        }
    }
    val day = LocalDate.now(zone).toString()
    val manual = remember { BringIntoViewRequester() }
    var showManual by remember { mutableStateOf(false) }
    val openManual = {
        detail = false
        showManual = true
    }
    LaunchedEffect(showManual) {
        if (showManual) {
            withFrameNanos {}
            manual.bringIntoView()
            showManual = false
        }
    }
    val range = mapOf("start_date" to day, "end_date" to day)
    LifecycleResumeEffect(Unit) {
        vm.refresh()
        onPauseOrDispose {}
    }
    Page(
        "我的状态",
        "${LocalDate.now(zone).monthValue}月${LocalDate.now(zone).dayOfMonth}日  ·  设备记录和自述分开保存",
    ) {
        val categories = names.keys.toList()
        Load(vm, getHealthOverview) { r ->
            val readings = r.obj().list("values")
            if (detail)
                ModalBottomSheet(
                    onDismissRequest = { detail = false },
                    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
                    containerColor = Color.White,
                ) {
                    Column(
                        Modifier.fillMaxWidth()
                            .navigationBarsPadding()
                            .verticalScroll(rememberScrollState())
                            .padding(start = 22.dp, end = 22.dp, bottom = 40.dp),
                        verticalArrangement = Arrangement.spacedBy(14.dp),
                    ) {
                        Heading(names.getValue(metric) + "趋势")
                        val reading = readings.find { it.str("metric") == metric }
                        val label = reading?.let { readingLabel(it.str("value"), it.str("unit")) }
                        if (label == null) Hint("今天暂无记录")
                        else Text("今天  $label  ·  ${reading.str("source")}")
                        var rangeIndex by remember { mutableIntStateOf(0) }
                        ChoicesBar(listOf("近 7 天", "近 30 天", "近 90 天"), rangeIndex) {
                            rangeIndex = it
                        }
                        Load(
                            vm,
                            getHealthTrends,
                            query =
                                mapOf(
                                    "metric" to metric,
                                    "range" to listOf("7d", "30d", "90d")[rangeIndex],
                                ),
                        ) { trends ->
                            TrendList(trends.obj(), zone, metric, openManual)
                        }
                    }
                }
            val icons =
                listOf(
                    Icons.Outlined.Bedtime,
                    Icons.AutoMirrored.Outlined.DirectionsWalk,
                    Icons.Outlined.FavoriteBorder,
                    Icons.Outlined.Timer,
                )
            val tints = listOf(Color(0xffe1edfc), sage, Color(0xffffe8df), honey)
            val colors = listOf(Color(0xff376797), pine, clay, Color(0xff925814))
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                categories.chunked(2).forEach { pair ->
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        pair.forEach { k ->
                            val i = categories.indexOf(k)
                            val item = readings.find { it.str("metric") == k }
                            Column(
                                Modifier.weight(1f)
                                    .clip(panelShape)
                                    .background(tints[i])
                                    .clickable(onClickLabel = "查看趋势") {
                                        metric = k
                                        detail = true
                                    }
                                    .padding(15.dp),
                                verticalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                                ) {
                                    Icon(icons[i], null, Modifier.size(21.dp), tint = colors[i])
                                    Text(
                                        names.getValue(k),
                                        color = ink,
                                        fontWeight = FontWeight.Medium,
                                    )
                                    Spacer(Modifier.weight(1f))
                                    Icon(
                                        Icons.Outlined.ChevronRight,
                                        null,
                                        Modifier.size(17.dp),
                                        tint = colors[i],
                                    )
                                }
                                val number =
                                    item?.let { readingLabel(it.str("value"), it.str("unit")) }
                                if (number == null) Hint("暂无记录")
                                else {
                                    Heading(number)
                                    Hint(item?.str("source").orEmpty())
                                }
                            }
                        }
                    }
                }
            }
        }
        HuaweiPanel(vm)
        Fold(Icons.Outlined.Insights, "设备记录与趋势", "来源、基线与数据纠正") {
            Load(vm, getHealthOverview) { r ->
                if (r.obj().list("values").isEmpty()) Hint("今天还没有设备记录")
                r.obj().list("values").forEach { v ->
                    Panel {
                        Heading(
                            names[v.str("metric")].orEmpty() +
                                "  " +
                                (readingLabel(v.str("value"), v.str("unit")) ?: "暂无记录")
                        )
                        Hint(
                            v.str("source") +
                                " · " +
                                v.str("status") +
                                " · 测量 " +
                                localDateLabel(v.str("measured_at"), zone, true) +
                                " · 同步 " +
                                localDateLabel(v.str("synced_at"), zone, true)
                        )
                    }
                }
            }
            ChoicesBar(names.values.toList(), categories.indexOf(metric)) {
                metric = categories[it]
            }
            Load(vm, getHealthBaselines, query = mapOf("date" to day, "metric" to metric)) { r ->
                r.rows().forEach { b ->
                    Hint("${b.num("days")} 天基线 · " + b.str("mean").ifBlank { "样本不足" })
                }
            }
            var trend by remember { mutableStateOf(false) }
            Link("查看趋势和近七天摘要") { trend = !trend }
            if (trend) {
                var span by remember { mutableStateOf("7d") }
                Row(Modifier.horizontalScroll(rememberScrollState())) {
                    listOf("1d", "7d", "30d", "90d", "1y").forEach { r ->
                        FilterChip(r == span, { span = r }, { Text(r) })
                    }
                }
                Load(vm, getHealthTrends, query = mapOf("metric" to metric, "range" to span)) { r ->
                    TrendList(r.obj(), zone, metric, openManual)
                }
                Load(
                    vm,
                    getHealthSummaries,
                    query = range + ("start_date" to LocalDate.now(zone).minusDays(6).toString()),
                ) { r ->
                    r.rows().forEach { d ->
                        val reading = d.list("values").find { it.str("metric") == metric }
                        val label = reading?.let { readingLabel(it.str("value"), it.str("unit")) }
                        Hint(localDateLabel(d.str("day"), zone) + " · " + (label ?: "暂无记录"))
                    }
                }
            }
            val op =
                when (metric) {
                    "steps" -> getHealthSteps
                    "heart_rate" -> getHealthHeartRate
                    "sleep_duration" -> getHealthSleep
                    else -> getHealthActivities
                }
            Load(vm, op, query = range) { r ->
                r.rows().forEach { row ->
                    Panel {
                        val reading = row.child("value")
                        val label = readingLabel(reading.str("value"), reading.str("unit"))
                        Text(
                            localDateLabel(row.str("start"), zone, true) +
                                " · 原值 " +
                                (label ?: "暂无记录")
                        )
                        if (row.flag("invalid")) Hint("已标记无效")
                        if (row.containsKey("corrected_value"))
                            Hint("纠正值 " + row.str("corrected_value"))
                        var edit by remember(row) { mutableStateOf("") }
                        Field("纠正值或说明", edit) { edit = it }
                        mapOf("invalid" to "标记无效", "replace" to "纠正数值", "note" to "补充说明").forEach {
                            (key, label) ->
                            Confirm(
                                label,
                                "仅修改安伴记录，保留原始读数。",
                                when (key) {
                                    "replace" -> edit.toDoubleOrNull() != null
                                    "note" -> edit.isNotBlank()
                                    else -> true
                                },
                            ) {
                                vm.run {
                                    var body =
                                        obj(
                                            "record_id" to row.id,
                                            "metric" to metric,
                                            "kind" to key,
                                            "version" to row.num("version"),
                                        )
                                    if (key == "replace")
                                        body = body.with("value" to edit.toDouble())
                                    if (key == "note") body = body.with("note" to edit)
                                    send(postHealthCorrections, body = body)
                                }
                            }
                        }
                    }
                }
            }
            Load(vm, getHealthCorrections) { r ->
                r.rows()
                    .filterNot { it.flag("revoked") }
                    .forEach { c ->
                        Load(vm, getHealthCorrectionsId, c.id) { details ->
                            Hint(details.obj().str("note").ifBlank { details.obj().str("kind") })
                        }
                        Confirm("撤销纠正 · " + names[c.str("metric")], "恢复原始记录？") {
                            vm.run {
                                send(
                                    postHealthCorrectionsIdRevoke,
                                    c.id,
                                    obj("version" to c.num("version")),
                                )
                            }
                        }
                    }
            }
        }
        Box(Modifier.bringIntoViewRequester(manual)) {
            Panel {
                Heading("我的自述")
                Field("现在精力如何？", note) { note = it }
                Primary("记录感受", note.isNotBlank()) {
                    vm.run {
                        send(
                            postHealthManualRecords,
                            body =
                                obj(
                                    "at" to OffsetDateTime.now(),
                                    "kind" to "energy",
                                    "description" to note,
                                ),
                        )
                        note = ""
                    }
                }
            }
        }
        Load(vm, getHealthManualRecords, query = range) { list ->
            list.rows().forEach { m ->
                Text(m.child("entry").str("description"))
                Confirm("删除自述", "删除这条手动记录？") { vm.run { send(deleteHealthManualRecordsId, m.id) } }
            }
        }
    }
}
