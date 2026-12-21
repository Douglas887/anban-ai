package com.anban.explore

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.input.KeyboardType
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
fun Explore(vm: ClientModel, go: (String) -> Unit) {
    val focus = LocalFocusManager.current
    var minutes by rememberSaveable { mutableStateOf("5") }
    var recs by remember { mutableStateOf<List<Obj>?>(null) }
    val state by vm.state.collectAsStateWithLifecycle()
    var section by rememberSaveable { mutableIntStateOf(0) }
    var custom by rememberSaveable { mutableStateOf(false) }
    val scroll = rememberScrollState()
    val scope = rememberCoroutineScope()
    fun recommend(description: String = "") {
        val count = minutes.toIntOrNull()?.takeIf { it > 0 } ?: return
        focus.clearFocus()
        vm.run {
            var filters = obj("available_minutes" to count)
            if (description.isNotEmpty()) filters = filters.with("description" to description)
            recs = api.call(CallSpec(postActivitiesRecommendations, body = filters)).rows()
            scope.launch { scroll.animateScrollTo(0) }
        }
    }
    Page("探索", scroll = scroll) {
        ChoicesBar(listOf("活动库", "我的收藏", "行动记录"), section) {
            focus.clearFocus()
            section = it
        }
        if (section == 0) {
            Panel {
                Heading("现在有多少空闲？")
                val options = listOf("5", "10", "15")
                ChoicesBar(
                    listOf("5 分钟", "10 分钟", "15 分钟", "自定"),
                    if (custom) 3 else options.indexOf(minutes),
                ) {
                    focus.clearFocus()
                    recs = null
                    custom = it == 3
                    if (!custom) minutes = options[it]
                }
                AnimatedVisibility(custom) {
                    Field("可用分钟数", minutes, keyboard = KeyboardType.Number) {
                        if (it.all(Char::isDigit)) {
                            minutes = it
                            recs = null
                        }
                    }
                }
                if (recs == null)
                    Primary("推荐活动", !state.busy && (minutes.toIntOrNull() ?: 0) > 0) { recommend() }
            }
            if (recs?.isEmpty() == true) Hint("暂时没有符合条件的活动")
            if (recs != null) Link("返回活动库") { recs = null }
            recs?.forEach {
                Recommendation(
                    vm,
                    it.id,
                    it.child("activity"),
                    it.str("status") == "recommended",
                    go,
                    refresh = { recommend() },
                )
            }
        }
        if (state.action.str("status") == "accepted") Link("返回待开始的行动") { go("action") }
        if (section == 2) {
            Link("恢复计时中的行动") {
                vm.run {
                    vm.action(get(getActionsCurrent).obj())
                    go("action")
                }
            }
            Heading("待执行")
            Load(vm, getActionsUpcoming) { r ->
                r.rows().forEach { a ->
                    Link("查看待执行行动") {
                        vm.run {
                            vm.action(get(getActionsIdProgress, a.id).obj())
                            go("action")
                        }
                    }
                }
                if (r.rows().isEmpty()) Hint("还没有预约的行动")
            }
        }
        if (section == 0 && recs == null) {
            Load(vm, getActivitiesCategories) { r ->
                if (r.rows().size > 1) Hint(r.rows().joinToString(" · ") { it.str("name") })
            }
            Load(vm, getActivitiesTemplates) { list ->
                if (list.rows().isEmpty()) EmptyLine(Icons.Outlined.Explore, "还没有可用的活动")
                list.rows().forEach { activity ->
                    Panel {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            ActivityEmblem(activity)
                            Column(Modifier.weight(1f)) {
                                Heading(activity.str("title"))
                                Hint(activity.str("duration_minutes") + " 分钟")
                            }
                        }
                        Text(activity.str("instructions"), fontSize = 15.sp, lineHeight = 23.sp)
                        Row(Modifier.align(Alignment.End)) {
                            Link("按这个主题推荐", !state.busy && (minutes.toIntOrNull() ?: 0) > 0) {
                                recommend(activity.str("title"))
                            }
                        }
                    }
                }
            }
        }
        if (section == 1) {
            Load(vm, getActivitiesFavorites) { list ->
                if (list.rows().isEmpty())
                    EmptyLine(Icons.Outlined.BookmarkBorder, "还没有收藏", "可以在推荐卡片中收藏感兴趣的行动。")
                list.rows().forEachIndexed { i, f ->
                    val recommendation = f.str("recommendation_id")
                    val saved = state.favorites[recommendation]
                    Panel {
                        Heading(saved?.str("title") ?: "收藏的行动 ${i+1}")
                        if (saved != null) {
                            Text(saved.str("instructions"))
                            Link("按这个主题推荐") {
                                section = 0
                                custom = true
                                minutes = saved.str("duration_minutes")
                                recommend(saved.str("title"))
                            }
                        }
                        Confirm("移除收藏", "移除后已安排的日程保留。") {
                            vm.run {
                                send(deleteActivitiesFavoritesId, f.id)
                                vm.favorite(recommendation, null)
                                vm.notice("已移除收藏")
                            }
                        }
                    }
                }
            }
        }
        if (section == 2) {
            Load(vm, getActionsHistory) { history ->
                if (history.rows().isEmpty()) EmptyLine(Icons.Outlined.History, "暂无行动记录")
                history.rows().forEach { a ->
                    val title =
                        mapOf(
                            "accepted" to "已接受",
                            "paused" to "暂停",
                            "running" to "计时中",
                            "completed" to "已完成",
                            "cancelled" to "已中止",
                        )
                    Link("${title[a.str("status")]} · ${a.num("elapsed_seconds")} 秒") {
                        vm.run {
                            vm.action(get(getActionsIdProgress, a.id).obj())
                            go("action")
                        }
                    }
                }
            }
        }
        if (section == 2)
            Load(vm, getGrowthOverview) { g ->
                Panel(sage) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Icon(Icons.Outlined.EmojiEvents, null, tint = pine)
                        Text(
                            "已完成 ${g.obj().num("completed")} 次   ·   活跃 ${g.obj().num("active_days")} 天",
                            fontWeight = FontWeight.Medium,
                        )
                    }
                    Load(vm, getAchievements) { a -> a.rows().forEach { Text(it.str("name")) } }
                }
            }
    }
}
