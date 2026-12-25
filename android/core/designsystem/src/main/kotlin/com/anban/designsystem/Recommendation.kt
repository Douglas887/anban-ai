package com.anban.designsystem

import androidx.compose.animation.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.DirectionsRun
import androidx.compose.material.icons.outlined.*
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.text.font.*
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.anban.data.*
import com.anban.designsystem.*
import com.anban.model.*
import com.anban.network.*
import com.anban.network.Op.*
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

@Composable
fun ActivityEmblem(data: Obj) {
    val icon =
        when (data.str("category_id")) {
            "photo" -> Icons.Outlined.PhotoCamera
            "relax" -> Icons.Outlined.Spa
            "walk" -> Icons.AutoMirrored.Outlined.DirectionsRun
            "sketch" -> Icons.Outlined.Palette
            "music" -> Icons.Outlined.Headphones
            "plan" -> Icons.Outlined.Event
            else -> Icons.Outlined.Explore
        }
    when (data.str("category_id")) {
        "photo",
        "music" -> Emblem(icon, honey, Color(0xff97580f), 46)
        "walk",
        "sketch" -> Emblem(icon, Color(0xffe6effd), Color(0xff336581), 46)
        else -> Emblem(icon, side = 46)
    }
}

@Composable
fun Recommendation(
    vm: ClientModel,
    id: String,
    data: Obj,
    active: Boolean,
    go: (String) -> Unit,
    refresh: (() -> Unit)? = null,
) {
    var minutes by remember(id) { mutableIntStateOf(data.num("duration_minutes")) }
    val state by vm.state.collectAsStateWithLifecycle()
    val result = state.handled[id]
    val tick = selectionTick()
    Panel {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            ActivityEmblem(data)
            Column(Modifier.weight(1f)) {
                Heading(data.str("title"))
                Hint("${data.num("duration_minutes")} 分钟")
            }
        }
        Text(data.str("instructions"))
        if (data.str("rationale").isNotBlank()) Hint(data.str("rationale"))
        if (active && id.isNotBlank() && result == null) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Outlined.Timer, null, tint = pine)
                Text("  预计时长", Modifier.weight(1f))
                IconButton(
                    {
                        tick()
                        minutes--
                    },
                    enabled = minutes > 1,
                ) {
                    Icon(Icons.Rounded.Remove, "减少一分钟")
                }
                Text("$minutes 分钟", fontWeight = FontWeight.Bold)
                IconButton(
                    {
                        tick()
                        minutes++
                    },
                    enabled = minutes < data.num("duration_minutes"),
                ) {
                    Icon(Icons.Rounded.Add, "增加一分钟")
                }
            }
            Primary("接受行动", !state.busy && minutes in 1..data.num("duration_minutes")) {
                vm.run {
                    vm.action(
                        send(postRecommendationsIdAccept, id, obj("planned_minutes" to minutes)),
                        ActionPlan(data.str("title"), minutes),
                    )
                    vm.handled(id, "已接受")
                    go("action")
                }
            }
            var schedule by remember { mutableStateOf(false) }
            Row(
                Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Link("跳过") {
                    vm.run {
                        send(postRecommendationsIdSkip, id)
                        vm.handled(id, "已跳过")
                        vm.feedback(obj("id" to id, "status" to "skipped"))
                        go("feedback")
                    }
                }
                val favorite = id in state.favorites
                Link(if (favorite) "已收藏" else "收藏", !favorite && !state.busy) {
                    vm.run {
                        send(postActivitiesFavorites, body = obj("recommendation_id" to id))
                        vm.favorite(id, data)
                        vm.notice("已收藏，可在探索页查看")
                    }
                }
                if (refresh != null) Link("换一批", !state.busy) { refresh() }
                else Link("看更多") { go("explore") }
                Link(if (schedule) "收起" else "预约") { schedule = !schedule }
            }
            AnimatedVisibility(schedule) {
                Column {
                    val ctx = androidx.compose.ui.platform.LocalContext.current
                    var start by remember {
                        mutableStateOf(
                            java.time.LocalDateTime.now().withSecond(0).withNano(0).plusMinutes(15)
                        )
                    }
                    MenuRow(Icons.Outlined.Event, "预约时间", start.toString().replace("T", "  ")) {
                        android.app
                            .DatePickerDialog(
                                ctx,
                                { _, y, m, d ->
                                    android.app
                                        .TimePickerDialog(
                                            ctx,
                                            { _, hour, minute ->
                                                start =
                                                    java.time.LocalDateTime.of(
                                                        y,
                                                        m + 1,
                                                        d,
                                                        hour,
                                                        minute,
                                                    )
                                            },
                                            start.hour,
                                            start.minute,
                                            true,
                                        )
                                        .show()
                                },
                                start.year,
                                start.monthValue - 1,
                                start.dayOfMonth,
                            )
                            .show()
                    }
                    Confirm(
                        "预约行动",
                        "${start.toString().replace("T"," ")} 开始，共 $minutes 分钟。",
                        minutes in 1..data.num("duration_minutes"),
                    ) {
                        vm.run {
                            val time = start.atZone(java.time.ZoneId.systemDefault())
                            val body =
                                obj(
                                    "start" to time.toOffsetDateTime(),
                                    "end" to time.plusMinutes(minutes.toLong()).toOffsetDateTime(),
                                    "timezone" to time.zone.id,
                                    "allow_conflict" to false,
                                )
                            send(postRecommendationsIdSchedule, id, body)
                            vm.handled(id, "已预约")
                            vm.notice("已加入待执行行动")
                        }
                    }
                }
            }
        } else Hint(result ?: "仅供查看")
    }
}
