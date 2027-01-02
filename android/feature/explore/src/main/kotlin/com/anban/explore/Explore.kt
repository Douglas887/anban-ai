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

internal fun Obj.favoriteSnapshot(): Obj? {
    val rec = child("recommendation")
    val id = str("recommendation_id")
    if (id.isBlank() || (rec.id.isNotBlank() && rec.id != id)) return null
    return rec.child("activity").takeIf { it.str("title").isNotBlank() }
}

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
    var descriptionInput by rememberSaveable { mutableStateOf("") }
    val submission = remember { PendingWrite() }
    var failure by remember { mutableStateOf<String?>(null) }
    fun editFilters() {
        recs = null
        failure = null
    }
    fun recommend(description: String = descriptionInput.trim()) {
        val count = minutes.toIntOrNull()?.takeIf { it in 1..10080 } ?: return
        if (vm.state.value.busy) return
        descriptionInput = description
        focus.clearFocus()
        fun unchanged() = count == minutes.toIntOrNull() && descriptionInput == description
        vm.run {
            var filters = obj("available_minutes" to count)
            if (description.isNotEmpty()) filters = filters.with("description" to description)
            try {
                val rows =
                    submission
                        .submit(api, CallSpec(postActivitiesRecommendations, body = filters))
                        .rows()
                if (unchanged()) {
                    recs = rows
                    failure = null
                }
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                if (unchanged()) {
                    recs = null
                    failure =
                        if (error is java.io.IOException) "连接中断，请检查网络后重试。" else "暂时未能获取推荐，请稍后再试。"
                }
                throw error
            } finally {
                if (unchanged() && section == 0) scope.launch { scroll.animateScrollTo(0) }
            }
        }
    }
    Page("探索", scroll = scroll) {
        ChoicesBar(listOf("活动库", "我的收藏", "行动记录"), section) {
            focus.clearFocus()
            section = it
        }
        if ((section == 0 && recs == null && failure == null) || section == 2) {
            ExplorationProgress(vm)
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
                    editFilters()
                    custom = it == 3
                    if (!custom) minutes = options[it]
                }
                AnimatedVisibility(custom) {
                    Field("可用分钟数", minutes, keyboard = KeyboardType.Number) {
                        if (it.all(Char::isDigit)) {
                            minutes = it
                            editFilters()
                        }
                    }
                }
                Field("想做什么（选填）", descriptionInput) {
                    if (it.length <= 2000) {
                        descriptionInput = it
                        editFilters()
                    }
                }
                failure?.let { Hint(it + " 已保留时长和描述。") }
                if (recs == null)
                    Primary(
                        if (failure != null) "重试推荐" else "推荐活动",
                        !state.busy && (minutes.toIntOrNull() ?: 0) in 1..10080,
                    ) {
                        recommend()
                    }
            }
            if (recs?.isEmpty() == true) {
                Panel(sage) {
                    Heading("暂时没有符合条件的活动")
                    Hint("已保留你的条件。可以修改上方描述，或换一个空闲时长再试。")
                    val more =
                        listOf(5, 10, 15, 30).firstOrNull { it > (minutes.toIntOrNull() ?: 0) }
                    if (more != null) {
                        Primary("按 $more 分钟推荐", !state.busy) {
                            minutes = more.toString()
                            custom = more > 15
                            recommend()
                        }
                    }
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Link("调整条件", !state.busy) {
                            editFilters()
                            scope.launch { scroll.animateScrollTo(0) }
                        }
                        Link("重新推荐", !state.busy) { recommend() }
                    }
                }
            }
            if (recs != null || failure != null) Link("返回活动库") { editFilters() }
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
        if (section == 0 && recs == null && failure == null) {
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
                LaunchedEffect(list) {
                    list.rows().forEach { row ->
                        row.favoriteSnapshot()?.let {
                            vm.favorite(row.str("recommendation_id"), it)
                        }
                    }
                }
                list.rows().forEach { f ->
                    val recommendation = f.str("recommendation_id")
                    val saved = f.favoriteSnapshot() ?: state.favorites[recommendation]
                    key(f.id) {
                        Panel {
                            if (saved != null) {
                                val duration = saved.num("duration_minutes")
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                ) {
                                    ActivityEmblem(saved)
                                    Column(Modifier.weight(1f)) {
                                        Heading(saved.str("title"))
                                        if (duration > 0) Hint("$duration 分钟")
                                    }
                                }
                                saved
                                    .str("instructions")
                                    .takeIf { it.isNotBlank() }
                                    ?.let { Text(it) }
                                Link("按这个主题推荐", !state.busy) {
                                    section = 0
                                    recs = null
                                    minutes = duration.takeIf { it in 1..10080 }?.toString() ?: "5"
                                    custom = minutes !in listOf("5", "10", "15")
                                    recommend(saved.str("title"))
                                }
                            } else Hint("暂时无法读取活动详情，请稍后刷新")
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
                    val status = a.str("status")
                    val duration = actionDuration(a.num("elapsed_seconds"), status == "completed")
                    Link("${title[status] ?: "行动"} · $duration") {
                        vm.run {
                            vm.action(get(getActionsIdProgress, a.id).obj())
                            go("action")
                        }
                    }
                }
            }
        }
        if (section == 2) {
            Load(vm, getAchievements) { a ->
                if (a.rows().isNotEmpty())
                    Panel(sage) {
                        Heading("已获得的成就")
                        a.rows().forEach { Text(it.str("name")) }
                    }
            }
        }
    }
}
