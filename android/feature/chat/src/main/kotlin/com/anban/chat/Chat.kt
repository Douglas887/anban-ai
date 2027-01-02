package com.anban.chat

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.*
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.shape.*
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.anban.data.*
import com.anban.designsystem.*
import com.anban.model.*
import com.anban.network.*
import com.anban.network.Op.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.collectLatest
import kotlinx.serialization.json.*

// Per-user, in-memory drafts only. The authenticated root owns this state.
class ChatWorkspace {
    internal var target by mutableStateOf("")
    internal var showRooms by mutableStateOf(false)

    fun openMessage(room: String, message: String) {
        selected = room
        target = message
    }

    internal var selected by mutableStateOf("")
    internal val drafts = mutableMapOf<String, Draft>()
}

internal class Draft {
    var text by mutableStateOf("")
    var files by mutableStateOf<List<String>>(emptyList())
    var edit by mutableStateOf<Obj?>(null)
    var beforeEdit = ""
    var beforeEditFiles = emptyList<String>()
    var outgoing by mutableStateOf<CallSpec?>(null)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Chat(vm: ClientModel, go: (String) -> Unit, workspace: ChatWorkspace) {
    val state by vm.state.collectAsStateWithLifecycle()
    LaunchedEffect(workspace) {
        if (workspace.selected.isEmpty()) workspace.selected = state.task?.resource.orEmpty()
    }
    var topic by remember(workspace.showRooms) { mutableStateOf("") }
    var manage by workspace::showRooms
    Box(
        Modifier.fillMaxSize()
            .background(
                Brush.verticalGradient(
                    listOf(companionSky, paper),
                    endY = with(androidx.compose.ui.platform.LocalDensity.current) { 145.dp.toPx() },
                )
            ),
        contentAlignment = Alignment.TopCenter,
    ) {
        Column(Modifier.widthIn(max = 640.dp).fillMaxSize().padding(horizontal = 20.dp)) {
            Load(vm, getConversations) { result ->
                val items = result.rows()
                val room =
                    items.find { it.id == workspace.selected }
                        ?: items.find { it.str("kind") == "main" }
                        ?: return@Load
                if (room.str("kind") == "topic") {
                    TextButton({ manage = true }, Modifier.fillMaxWidth()) {
                        Text(
                            room.str("title"),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                            fontWeight = FontWeight.SemiBold,
                        )
                        Icon(Icons.Rounded.KeyboardArrowDown, "切换会话", Modifier.size(20.dp))
                    }
                }
                key(room.id) {
                    val draft = remember { workspace.drafts.getOrPut(room.id) { Draft() } }
                    ThreadView(room.id, vm, state, go, draft, workspace)
                }
                if (manage)
                    ModalBottomSheet(
                        onDismissRequest = { manage = false },
                        containerColor = Color.White,
                        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
                    ) {
                        Column(
                            Modifier.fillMaxWidth()
                                .verticalScroll(rememberScrollState())
                                .padding(start = 22.dp, end = 22.dp, bottom = 22.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Heading("切换会话")
                            items.forEach { t ->
                                val current = room.id == t.id
                                Row(
                                    Modifier.fillMaxWidth()
                                        .clip(RoundedCornerShape(15.dp))
                                        .background(if (current) sage else paper)
                                        .clickable(enabled = !state.busy) {
                                            workspace.selected = t.id
                                            manage = false
                                        }
                                        .padding(14.dp),
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Icon(Icons.Outlined.ChatBubbleOutline, null, tint = pine)
                                    Text(t.str("title").ifBlank { "主陪伴" }, Modifier.weight(1f))
                                    if (current) Icon(Icons.Rounded.Check, "当前会话", tint = pine)
                                }
                            }
                            HorizontalDivider(color = line)
                            Column {
                                Field("主题名称", topic) { topic = it }
                                Link("新建主题", topic.isNotBlank()) {
                                    vm.run {
                                        workspace.selected =
                                            send(postConversations, body = obj("title" to topic)).id
                                        manage = false
                                    }
                                }
                                if (room.str("kind") == "topic") {
                                    Link("重命名", topic.isNotBlank()) {
                                        vm.run {
                                            send(
                                                patchConversationsId,
                                                room.id,
                                                obj(
                                                    "title" to topic,
                                                    "version" to room.num("version"),
                                                ),
                                            )
                                        }
                                    }
                                    Confirm("删除主题", "主题及其消息将删除，独立保存的记忆会保留。") {
                                        vm.run {
                                            send(
                                                deleteConversationsId,
                                                room.id,
                                                query = mapOf("version" to room.str("version")),
                                            )
                                            workspace.drafts.remove(room.id)
                                            workspace.selected = ""
                                            manage = false
                                        }
                                    }
                                }
                                Confirm("清空对话", "清空历史与摘要，保留已确认的记忆。") {
                                    vm.run {
                                        send(
                                            deleteConversationsIdMessages,
                                            room.id,
                                            query = mapOf("version" to room.str("version")),
                                        )
                                        workspace.drafts[room.id]?.apply {
                                            edit = null
                                            beforeEdit = ""
                                            beforeEditFiles = emptyList<String>()
                                            outgoing = null
                                            text = ""
                                            files = emptyList()
                                        }
                                        manage = false
                                        vm.notice("对话已清空")
                                    }
                                }
                            }
                        }
                    }
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ColumnScope.ThreadView(
    room: String,
    vm: ClientModel,
    state: ScreenState,
    go: (String) -> Unit,
    draft: Draft,
    workspace: ChatWorkspace,
) {
    with(draft) {
        var focused by remember { mutableStateOf(false) }
        val scroll = rememberScrollState()
        var following by remember(room) { mutableStateOf(workspace.target.isBlank()) }
        var welcome by remember(room) { mutableStateOf(false) }
        var sentId by remember(room) { mutableStateOf("") }
        val tick = selectionTick()
        val navigation =
            remember(scroll) {
                object : NestedScrollConnection {
                    override fun onPostScroll(
                        consumed: Offset,
                        available: Offset,
                        source: NestedScrollSource,
                    ): Offset {
                        if (consumed.y != 0f) following = !scroll.canScrollForward
                        return Offset.Zero
                    }
                }
            }
        // Follow measured content and viewport changes, including IME animation and SSE deltas.
        // Programmatic scrolling must never take over an active user gesture.
        LaunchedEffect(following, workspace.target, scroll, welcome) {
            if (following && !welcome && workspace.target.isBlank()) {
                snapshotFlow { scroll.maxValue }
                    .collectLatest { bottom ->
                        if (bottom != Int.MAX_VALUE && scroll.value != bottom)
                            scroll.scrollTo(bottom)
                    }
            }
        }
        val focus = androidx.compose.ui.platform.LocalFocusManager.current
        val picker =
            androidx.activity.compose.rememberLauncherForActivityResult(
                androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia(
                    10
                )
            ) { uris ->
                if (uris.isNotEmpty()) vm.run { files = photos(uris, "chat", files) }
            }
        BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
            val viewport = maxHeight
            Column(
                Modifier.fillMaxSize()
                    .testTag("chat-history")
                    .nestedScroll(navigation)
                    .verticalScroll(scroll)
                    .padding(bottom = 10.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Load(vm, getConversationsIdMessages, room) { response ->
                    val messages = response.rows()
                    LaunchedEffect(workspace.target, messages) {
                        if (
                            workspace.target.isNotBlank() &&
                                messages.none { it.id == workspace.target }
                        ) {
                            vm.notice("该消息不在当前记录中，请加载更早的对话")
                            workspace.target = ""
                            following = true
                        }
                    }
                    if (messages.isEmpty() && state.task == null) {
                        DisposableEffect(room) {
                            welcome = true
                            onDispose { welcome = false }
                        }
                        Starters(text, viewport, enabled = !state.busy) { label ->
                            draft.text =
                                if (
                                    text.isBlank() ||
                                        prompts.any { group -> group.any { it.first == text } }
                                )
                                    label
                                else if (text.endsWith(" $label")) text
                                else text.trimEnd() + " " + label
                            focus.clearFocus()
                        }
                    }
                    messages.asReversed().forEach { msg ->
                        key(msg.id) {
                            if (workspace.target == msg.id) {
                                val locator = remember {
                                    androidx.compose.foundation.relocation.BringIntoViewRequester()
                                }
                                Box(Modifier.bringIntoViewRequester(locator)) { Hint("来自消息中心") }
                                LaunchedEffect(msg.id) {
                                    following = false
                                    withFrameNanos {}
                                    locator.bringIntoView()
                                    workspace.target = ""
                                }
                            }
                            val mine = msg.str("sender") == "user"
                            val active =
                                msg.str("status") == "completed" &&
                                    msg.str("is_selected") != "false"
                            var more by remember { mutableStateOf(false) }
                            // Only the server-acknowledged message enters, never paged history.
                            val fresh = mine && sentId.isNotBlank() && msg.id == sentId
                            Column(
                                if (fresh) Modifier.fillMaxWidth().sentBubble()
                                else Modifier.fillMaxWidth(),
                                horizontalAlignment = if (mine) Alignment.End else Alignment.Start,
                            ) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    if (!mine) {
                                        CompanionMark(Modifier.size(22.dp))
                                        Spacer(Modifier.width(6.dp))
                                    }
                                    Text(if (mine) "我" else "安伴", color = muted, fontSize = 13.sp)
                                    IconButton(
                                        {
                                            tick()
                                            more = !more
                                        },
                                        Modifier.size(44.dp),
                                    ) {
                                        Icon(
                                            Icons.Rounded.MoreHoriz,
                                            "消息操作",
                                            Modifier.size(20.dp),
                                            tint = muted,
                                        )
                                    }
                                }
                                Column(
                                    Modifier.then(
                                        if (mine)
                                            Modifier.fillMaxWidth(.88f)
                                                .wrapContentWidth(Alignment.End)
                                                .background(
                                                    sage,
                                                    RoundedCornerShape(18.dp, 4.dp, 18.dp, 18.dp),
                                                )
                                                .padding(14.dp)
                                        else Modifier.fillMaxWidth()
                                    ),
                                    verticalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    if (
                                        msg.str("text").isNotBlank() &&
                                            msg.list("blocks").none { it.str("type") == "text" }
                                    )
                                        Text(msg.str("text"))
                                    msg["file_ids"]?.jsonArray?.forEach {
                                        Picture(vm, it.jsonPrimitive.content)
                                    }
                                    msg.list("blocks").forEach { block ->
                                        key(block.str("block_id")) {
                                            Block(block, active, vm, go, msg)
                                        }
                                    }
                                    if (msg.str("status") == "interrupted") Hint("回答未完成")
                                }
                                AnimatedVisibility(
                                    more,
                                    enter = fadeIn() + expandVertically(),
                                    exit = fadeOut() + shrinkVertically(),
                                ) {
                                    Row(Modifier.horizontalScroll(rememberScrollState())) {
                                        if (
                                            mine &&
                                                msg.id ==
                                                    messages
                                                        .firstOrNull { it.str("sender") == "user" }
                                                        ?.id
                                        )
                                            Link("编辑", !state.busy && edit == null) {
                                                beforeEdit = text
                                                beforeEditFiles = files
                                                files =
                                                    msg["file_ids"]?.jsonArray.orEmpty().map {
                                                        it.jsonPrimitive.content
                                                    }
                                                edit = msg
                                                text = msg.str("text")
                                            }
                                        if (!mine && msg.str("is_selected") == "false")
                                            Link("选用此版") {
                                                vm.run {
                                                    send(
                                                        postMessagesIdSelect,
                                                        msg.id,
                                                        obj("version" to msg.num("version")),
                                                    )
                                                }
                                            }
                                        if (!mine)
                                            Link("重新生成", state.task == null) {
                                                vm.run {
                                                    vm.generate(
                                                        room,
                                                        send(postMessagesIdRegenerate, msg.id),
                                                    )
                                                }
                                            }
                                        Confirm("删除", "同时使关联的未执行卡片失效。") {
                                            vm.run {
                                                send(
                                                    deleteMessagesId,
                                                    msg.id,
                                                    query = mapOf("version" to msg.str("version")),
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                state.task?.let { task ->
                    if (task.resource == room)
                        Panel {
                            ReplyStatus(state.interrupted, state.answer.tool.isNotEmpty())
                            state.answer.blocks.forEach { Block(it, false, vm, go) }
                            if (state.queued.isNotEmpty()) Hint("还有 ${state.queued.size} 条消息排队中")
                            if (state.interrupted) Link("继续接收") { vm.watch(task) }
                            Link("停止生成") {
                                vm.run {
                                    send(postGenerationsIdCancel, task.task)
                                    if (vm.state.value.task == task) vm.watch(task)
                                }
                            }
                        }
                    else Hint("另一会话正在生成回答")
                }
            }
            if (!welcome && !following && scroll.canScrollForward && workspace.target.isBlank()) {
                SmallFloatingActionButton(
                    onClick = {
                        tick()
                        following = true
                    },
                    modifier = Modifier.align(Alignment.BottomEnd).padding(8.dp),
                    containerColor = pine,
                    contentColor = Color.White,
                ) {
                    Icon(Icons.Outlined.KeyboardArrowDown, "回到底部")
                }
            }
        }
        val generatingHere = state.task?.resource == room
        var chooseMode by remember(room) { mutableStateOf(false) }
        val canSend =
            !state.busy &&
                (state.task == null || (generatingHere && edit == null)) &&
                (text.isNotBlank() || files.isNotEmpty())
        fun sendMessage(mode: String = "") {
            if (!canSend) return
            tick()
            if (generatingHere && mode.isEmpty()) {
                chooseMode = true
                return
            }

            focus.clearFocus()
            vm.run {
                var body =
                    edit?.let { obj("version" to it.num("version")) }
                        ?: obj("mode" to mode.ifBlank { "queue" })
                if (text.isNotBlank()) body = body.with("text" to text)
                if (files.isNotEmpty() || edit != null) body = body.with("file_ids" to files)
                val next =
                    edit?.let { CallSpec(patchMessagesId, it.id, body) }
                        ?: CallSpec(postConversationsIdMessages, room, body)
                val req =
                    outgoing?.takeIf { it.op == next.op && it.id == next.id && it.body == body }
                        ?: next
                outgoing = req
                val task = api.call(req).obj()
                sentId = task.str("message_id")
                following = true
                vm.generate(room, task, mode == "interrupt")
                outgoing = null
                text = if (edit == null) "" else beforeEdit
                files = if (edit == null) emptyList() else beforeEditFiles
                beforeEdit = ""
                beforeEditFiles = emptyList<String>()
                edit = null
            }
        }
        val outline by
            animateColorAsState(
                if (focused) pine else if (canSend) Color(0xFF78BEAA) else Color(0xffDCE8E3),
                tween(190),
                label = "input",
            )
        val inputShape = RoundedCornerShape(29.dp)
        val elevation by
            animateDpAsState(if (focused || canSend) 6.dp else 3.dp, label = "draft elevation")
        Column(
            Modifier.fillMaxWidth()
                .padding(vertical = 10.dp)
                .shadow(elevation, inputShape, ambientColor = pine, spotColor = Color(0xFF478476))
                .background(Color.White, inputShape)
                .border(if (focused) 1.5.dp else 1.dp, outline, inputShape)
                .animateContentSize()
                .padding(5.dp)
        ) {
            if (chooseMode)
                AlertDialog(
                    onDismissRequest = { chooseMode = false },
                    title = { Text("上条消息还在回答") },
                    text = { Text("排队会保留当前回答。立即发送会停止本次回答，并取消本会话中还在排队的消息。") },
                    confirmButton = {
                        Link("排队发送") {
                            chooseMode = false
                            sendMessage("queue")
                        }
                    },
                    dismissButton = {
                        Link("中断并发送") {
                            chooseMode = false
                            sendMessage("interrupt")
                        }
                    },
                )
            Attachments(vm, files) { id ->
                if (!state.busy)
                    vm.run {
                        if (
                            edit?.get("file_ids")?.jsonArray?.any {
                                it.jsonPrimitive.content == id
                            } != true
                        )
                            send(deleteFilesId, id)
                        files = files - id
                    }
            }
            Row {
                if (edit != null)
                    Link("取消编辑", !state.busy) {
                        edit = null
                        text = beforeEdit
                        files = beforeEditFiles
                        beforeEditFiles = emptyList<String>()
                        beforeEdit = ""
                    }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconButton(
                    enabled = !state.busy && files.size < 10,
                    onClick = {
                        tick()
                        picker.launch(
                            androidx.activity.result.PickVisualMediaRequest(
                                androidx.activity.result.contract.ActivityResultContracts
                                    .PickVisualMedia
                                    .ImageOnly
                            )
                        )
                    },
                ) {
                    Icon(
                        Icons.Outlined.Image,
                        if (files.isEmpty()) "添加图片" else "继续添加图片",
                        tint = pine,
                    )
                }
                TextField(
                    text,
                    { text = it },
                    modifier = Modifier.weight(1f).onFocusChanged { focused = it.isFocused },
                    readOnly = state.busy,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                    keyboardActions = KeyboardActions(onSend = { sendMessage() }),
                    placeholder = {
                        Text(if (edit == null) "说说现在的感受…" else "修改最近的消息", fontSize = 14.sp)
                    },
                    trailingIcon =
                        if (text.isNotEmpty()) {
                            {
                                IconButton(
                                    onClick = {
                                        tick()
                                        text = ""
                                    },
                                    enabled = !state.busy,
                                ) {
                                    Icon(Icons.Rounded.Close, "清空输入", Modifier.size(18.dp))
                                }
                            }
                        } else null,
                    maxLines = 3,
                    colors =
                        TextFieldDefaults.colors(
                            focusedContainerColor = Color.Transparent,
                            unfocusedContainerColor = Color.Transparent,
                            focusedIndicatorColor = Color.Transparent,
                            unfocusedIndicatorColor = Color.Transparent,
                        ),
                )
                SendControl(canSend) { sendMessage() }
            }
        }
    }
}

@Composable
private fun Block(
    block: Obj,
    active: Boolean,
    vm: ClientModel,
    go: (String) -> Unit,
    message: Obj = empty,
) {
    val data = block.child("data")
    val rec = block.str("recommendation_id")
    when (block.str("type")) {
        "text" -> Text(data.str("text"), lineHeight = 24.sp)
        "activity_card" -> Recommendation(vm, rec, data, active, go)
        "health_card" ->
            data.list("values").forEach {
                Hint("${it.str("source")} · ${it.str("value").ifBlank {"暂无数据"}} ${it.str("unit")}")
            }
        "profile_card",
        "schedule_card",
        "memory_card" -> PreviewCard(block, message, vm)
        "feedback_card" -> {
            Heading("反馈邀请")
            data.child("fields").forEach { (name, value) ->
                Text(fieldLabel(name) + "  " + describe(value))
            }
            Hint("仅供查看，可在行动结束后评价")
        }
        "suggested_actions" ->
            if (message.isSelectedAnswer()) {
                shortcuts(data).forEach { action -> Link(action.label) { go(action.route) } }
            }
        else -> Hint("暂不支持此消息")
    }
}
