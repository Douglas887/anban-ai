package com.anban.memory

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.graphics.*
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.anban.data.*
import com.anban.designsystem.*
import com.anban.model.*
import com.anban.network.*
import com.anban.network.Op.*
import java.time.OffsetDateTime
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

@Composable
fun Memory(vm: ClientModel, go: (String) -> Unit) {
    var text by remember { mutableStateOf("") }
    val state by vm.state.collectAsStateWithLifecycle()
    var refreshKey by remember { mutableIntStateOf(0) }
    var resumedBefore by remember { mutableStateOf(false) }
    var checking by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    // Suggestions can arrive after SSE done. Only recheck while this page is visible.
    LifecycleResumeEffect(state.lastAnswerAt) {
        if (resumedBefore) refreshKey++ else resumedBefore = true
        val finished = state.lastAnswerAt
        val job =
            scope.launch {
                if (finished == null) return@launch
                for (offset in listOf(2_000L, 5_000L, 9_000L)) {
                    val wait = finished + offset - android.os.SystemClock.elapsedRealtime()
                    if (wait <= 0L) continue
                    checking = true
                    delay(wait)
                    if (!vm.state.value.busy) refreshKey++
                }
                checking = false
            }
        onPauseOrDispose {
            job.cancel()
            checking = false
        }
    }
    fun entry(content: String, short: Boolean, category: String = "interest"): Obj {
        val data = obj("content" to content, "category" to category)
        return if (short) data.with("valid_until" to OffsetDateTime.now().plusDays(7)) else data
    }
    Page("记忆管理", "由你决定哪些偏好可以带到下一次对话。") {
        MenuRow(Icons.Outlined.Forum, "回到陪伴", "试试下一次推荐") { go("chat") }
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Heading("等待确认")
            Link("刷新提议", !state.busy) { refreshKey++ }
        }
        if (checking) Hint("新提议可能稍后出现，将自动刷新。只有你确认后才会保存。")
        Load(vm, getMemoriesCandidates, refreshKey = refreshKey) { list ->
            // Conflicts are resolved separately. They cannot be confirmed as a new memory.
            val candidates = list.rows().distinctBy { it.id }
            val pending = candidates.filter { it.str("target_id").isBlank() }
            if (candidates.isEmpty() && !checking)
                Panel { EmptyLine(Icons.Outlined.DoneAll, "没有待确认的提议") }
            if (pending.size < candidates.size) Hint("部分提议与已有记忆冲突，请在下方选择如何处理。")
            pending.forEach { c ->
                key(c.id, c.num("version")) {
                    val proposal = c.child("proposed")
                    var edited by remember { mutableStateOf(proposal.str("content")) }
                    val originalExpiry = proposal.str("valid_until")
                    var short by remember { mutableStateOf(originalExpiry.isNotBlank()) }
                    var editedExpiry by remember { mutableStateOf(false) }
                    Panel(sage) {
                        Field("建议记住", edited) { edited = it }
                        val preserve = originalExpiry.isNotBlank() && !editedExpiry
                        Toggle(if (preserve) "保留至 $originalExpiry" else "仅保留 7 天", short) {
                            editedExpiry = true
                            short = it
                        }
                        val label =
                            when {
                                preserve -> "按原期限保存"
                                short -> "确认保存 7 天"
                                else -> "确认长期保存"
                            }
                        Primary(label, edited.isNotBlank() && edited.length <= 2000) {
                            vm.run {
                                send(
                                    postMemoriesCandidatesIdConfirm,
                                    c.id,
                                    obj(
                                        "entry" to
                                            if (preserve) proposal.with("content" to edited)
                                            else entry(edited, short, proposal.str("category")),
                                        "version" to c.num("version"),
                                    ),
                                )
                            }
                        }
                        Link("不保存") {
                            vm.run {
                                send(
                                    postMemoriesCandidatesIdReject,
                                    c.id,
                                    obj("version" to c.num("version")),
                                )
                            }
                        }
                    }
                }
            }
        }
        Load(vm, getMemoriesConflicts, refreshKey = refreshKey) { list ->
            list
                .rows()
                .distinctBy { it.id }
                .forEach { c ->
                    key(c.id, c.num("version")) {
                        Panel(honey) {
                            Heading("记忆冲突")
                            Text("已有记忆：" + c.child("existing").str("content"))
                            val proposal = c.child("candidate").child("proposed")
                            Text("本次提议：" + proposal.str("content"))
                            Hint("替换或合并后的期限：" + proposal.str("valid_until").ifBlank { "长期" })
                            var merged by remember(c.id, c.num("version")) { mutableStateOf("") }
                            Field("合并后的内容", merged) { merged = it }
                            mapOf(
                                    "replace" to "替换",
                                    "merge" to "合并",
                                    "keep" to "保留原文",
                                    "defer" to "暂缓",
                                )
                                .forEach { (choice, label) ->
                                    Confirm(
                                        label,
                                        "按此选择处理冲突？",
                                        choice != "merge" ||
                                            (merged.isNotBlank() && merged.length <= 2000),
                                    ) {
                                        vm.run {
                                            val body =
                                                obj(
                                                    "version" to c.num("version"),
                                                    "choice" to choice,
                                                )
                                            send(
                                                postMemoriesConflictsIdResolve,
                                                c.id,
                                                if (choice == "merge")
                                                    body.with("merged_content" to merged)
                                                else body,
                                            )
                                        }
                                    }
                                }
                        }
                    }
                }
        }
        Heading("已经记住")
        Load(vm, getMemories) { list ->
            if (list.rows().isEmpty())
                Panel { EmptyLine(Icons.Outlined.BookmarkBorder, "还没有保存偏好", "可以在下方添加，或从对话中逐条确认。") }
            list.rows().forEach { m ->
                Panel {
                    var details by remember(m) { mutableStateOf(false) }
                    Link("查看来源与期限") { details = !details }
                    if (details)
                        Load(vm, getMemoriesId, m.id) { r ->
                            Hint(
                                r.obj().str("source") +
                                    " · " +
                                    r.obj().str("valid_until").ifBlank { "长期" }
                            )
                        }
                    var edit by remember(m) { mutableStateOf(m.str("content")) }
                    Field("偏好", edit) { edit = it }
                    Hint(
                        m.str("source") +
                            " · " +
                            m.str("confirmed_at").take(10) +
                            " · " +
                            m.str("valid_until").take(10).ifEmpty { "长期" }
                    )
                    Confirm("保存修改", edit, edit.isNotBlank() && edit != m.str("content")) {
                        vm.run {
                            val data = entry(edit, false, m.str("category"))
                            send(
                                patchMemoriesId,
                                m.id,
                                obj(
                                    "version" to m.num("version"),
                                    "entry" to
                                        if (m.containsKey("valid_until"))
                                            data.with("valid_until" to m.str("valid_until"))
                                        else data,
                                ),
                            )
                        }
                    }
                    Confirm("删除记忆", "后续推荐将不再使用这条记忆。") {
                        vm.run {
                            send(
                                deleteMemoriesId,
                                m.id,
                                query = mapOf("version" to m.str("version")),
                            )
                        }
                    }
                }
            }
        }
        Panel(sage) {
            Field("主动添加偏好", text) { text = it }
            Confirm("长期保存", text, text.isNotBlank()) {
                vm.run {
                    send(postMemories, body = entry(text, false))
                    text = ""
                }
            }
        }
    }
}
