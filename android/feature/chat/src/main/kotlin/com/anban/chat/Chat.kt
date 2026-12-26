package com.anban.chat

import androidx.compose.animation.Crossfade
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.shape.*
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.DirectionsWalk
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
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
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
import kotlinx.serialization.json.*

// Per-user, in-memory drafts only. The authenticated root owns this state.
class ChatWorkspace {
    internal var target by mutableStateOf("")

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
    var topic by remember { mutableStateOf("") }
    var manage by remember { mutableStateOf(false) }
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        Column(Modifier.widthIn(max = 640.dp).fillMaxSize().padding(horizontal = 20.dp)) {
            Load(vm, getConversations) { result ->
                val items = result.rows()
                val room =
                    items.find { it.id == workspace.selected }
                        ?: items.find { it.str("kind") == "main" }
                        ?: return@Load
                Row(
                    Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        room.str("title").ifBlank { "主陪伴" },
                        modifier = Modifier.weight(1f),
                        fontWeight = FontWeight.SemiBold,
                        color = ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    TextButton({ go("memory") }) { Text("记忆", fontSize = 14.sp) }
                    TextButton({
                        topic = ""
                        manage = true
                    }) {
                        Icon(Icons.Outlined.Forum, null, Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("切换会话", fontSize = 14.sp)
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
        val focus = androidx.compose.ui.platform.LocalFocusManager.current
        val picker =
            androidx.activity.compose.rememberLauncherForActivityResult(
                androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia(
                    10
                )
            ) { uris ->
                if (uris.isNotEmpty()) vm.run { files = photos(uris, "chat", files) }
            }
        Column(
            Modifier.weight(1f)
                .fillMaxWidth()
                .verticalScroll(scroll)
                .padding(top = 4.dp, bottom = 12.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Load(vm, getConversationsIdMessages, room) { response ->
                val messages = response.rows()
                LaunchedEffect(messages.firstOrNull()?.id, state.task?.task) {
                    if (
                        workspace.target.isNotBlank() && messages.none { it.id == workspace.target }
                    ) {
                        vm.notice("该消息不在当前记录中，请加载更早的对话")
                        workspace.target = ""
                    }
                    if (messages.isNotEmpty() && workspace.target.isBlank()) {
                        delay(110)
                        scroll.animateScrollTo(scroll.maxValue)
                    }
                }
                if (messages.isEmpty() && state.task == null) {
                    Starters { label ->
                        draft.text =
                            if (text.isBlank() || prompts.flatten().any { it.first == text }) label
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
                                delay(250)
                                locator.bringIntoView()
                                workspace.target = ""
                            }
                        }
                        val mine = msg.str("sender") == "user"
                        val active =
                            msg.str("status") == "completed" && msg.str("is_selected") != "false"
                        var more by remember { mutableStateOf(false) }
                        Column(
                            Modifier.fillMaxWidth(),
                            horizontalAlignment = if (mine) Alignment.End else Alignment.Start,
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                if (!mine) {
                                    Icon(
                                        Icons.Outlined.ChatBubbleOutline,
                                        null,
                                        tint = pine,
                                        modifier = Modifier.size(17.dp),
                                    )
                                    Spacer(Modifier.width(6.dp))
                                }
                                Text(if (mine) "我" else "安伴", color = muted, fontSize = 13.sp)
                                IconButton({ more = !more }, Modifier.size(44.dp)) {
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
                                    key(block.str("block_id")) { Block(block, active, vm, go, msg) }
                                }
                                if (msg.str("status") == "interrupted") Hint("回答未完成")
                            }
                            if (more)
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
            state.task?.let { task ->
                if (task.resource == room)
                    Panel {
                        Heading(
                            if (state.interrupted) "连接中断"
                            else if (state.answer.tool.isEmpty()) "正在回答…" else "正在查询…"
                        )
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
        val generatingHere = state.task?.resource == room
        var chooseMode by remember(room) { mutableStateOf(false) }
        val canSend =
            !state.busy &&
                (state.task == null || (generatingHere && edit == null)) &&
                (text.isNotBlank() || files.isNotEmpty())
        fun sendMessage(mode: String = "") {
            if (!canSend) return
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
                vm.generate(room, api.call(req).obj(), mode == "interrupt")
                outgoing = null
                text = if (edit == null) "" else beforeEdit
                files = if (edit == null) emptyList() else beforeEditFiles
                beforeEdit = ""
                beforeEditFiles = emptyList<String>()
                edit = null
            }
        }
        val outline by
            animateColorAsState(if (focused) pine else Color(0xffcbded6), label = "input")
        Column(
            Modifier.fillMaxWidth()
                .padding(vertical = 10.dp)
                .background(Color.White, panelShape)
                .border(if (focused) 1.5.dp else 1.dp, outline, panelShape)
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
                        Icons.Outlined.AddPhotoAlternate,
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
                                IconButton(onClick = { text = "" }, enabled = !state.busy) {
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
                FilledIconButton(
                    enabled = canSend,
                    modifier = Modifier.size(48.dp),
                    colors =
                        IconButtonDefaults.filledIconButtonColors(
                            disabledContainerColor = paper,
                            disabledContentColor = muted,
                        ),
                    onClick = { sendMessage() },
                ) {
                    Icon(
                        Icons.Rounded.ArrowUpward,
                        "发送",
                        tint = if (canSend) Color.White else muted,
                    )
                }
            }
        }
    }
}

private val prompts =
    listOf(
        listOf(
            "还有五分钟，想拍照" to Icons.Outlined.PhotoCamera,
            "有点累，想放松一下" to Icons.Outlined.Spa,
            "想给今天安排一点运动" to Icons.AutoMirrored.Outlined.DirectionsWalk,
        ),
        listOf(
            "想听首歌，换个心情" to Icons.Outlined.Headphones,
            "今天有什么日程？" to Icons.Outlined.Event,
            "给我一个画画的灵感" to Icons.Outlined.Palette,
        ),
        listOf(
            "下节课前能做什么？" to Icons.Outlined.Spa,
            "明天下午三点安排十分钟摄影" to Icons.Outlined.PhotoCamera,
            "查一下我的成长统计" to Icons.Outlined.Event,
        ),
    )

@Composable
private fun Starters(choose: (String) -> Unit) {
    var group by remember { mutableIntStateOf(0) }
    val typing = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    val compact = typing || LocalConfiguration.current.screenHeightDp < 700
    val tick = selectionTick()
    if (!typing)
        Column(
            Modifier.fillMaxWidth()
                .padding(top = if (compact) 2.dp else 30.dp, bottom = if (compact) 0.dp else 16.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            CompanionMark(Modifier.size(if (compact) 50.dp else 76.dp))
            Spacer(Modifier.height(if (compact) 6.dp else 16.dp))
            Text(
                "今天想聊点什么？",
                fontWeight = FontWeight.Bold,
                fontSize = if (compact) 23.sp else 27.sp,
                lineHeight = 34.sp,
                color = ink,
            )
            if (!compact) {
                Spacer(Modifier.height(6.dp))
                Hint("聊聊近况，或一起安排这段课间。")
            }
        }
    Column(Modifier.fillMaxWidth()) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("试试这样问", fontSize = 14.sp, color = muted, modifier = Modifier.weight(1f))
            TextButton(
                {
                    tick()
                    group = (group + 1) % prompts.size
                },
                contentPadding = PaddingValues(horizontal = 6.dp),
            ) {
                Icon(Icons.Rounded.Refresh, null, Modifier.size(17.dp))
                Spacer(Modifier.width(4.dp))
                Text("换一组", fontSize = 14.sp)
            }
        }
        Crossfade(group, animationSpec = tween(175), label = "prompts") { page ->
            Column(
                Modifier.fillMaxWidth()
                    .clip(panelShape)
                    .background(Color.White)
                    .border(1.dp, line, panelShape)
            ) {
                prompts[page].forEachIndexed { i, (label, glyph) ->
                    if (i > 0)
                        HorizontalDivider(
                            Modifier.padding(start = 64.dp, end = 16.dp),
                            color = line,
                        )
                    Row(
                        Modifier.fillMaxWidth()
                            .clickable(role = Role.Button, onClickLabel = "填入输入框") { choose(label) }
                            .padding(horizontal = 14.dp, vertical = if (compact) 7.dp else 11.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Emblem(
                            glyph,
                            listOf(honey, sage, Color(0xffe6effd))[i],
                            listOf(Color(0xff965313), pine, Color(0xff336581))[i],
                            38,
                        )
                        Text(label, fontSize = 15.sp, modifier = Modifier.weight(1f))
                        Icon(Icons.Rounded.NorthWest, null, Modifier.size(18.dp), tint = muted)
                    }
                }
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
