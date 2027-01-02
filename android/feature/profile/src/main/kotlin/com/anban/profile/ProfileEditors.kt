package com.anban.profile

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.anban.data.ClientModel
import com.anban.designsystem.*
import com.anban.model.*
import com.anban.network.CallSpec
import com.anban.network.Op.*
import com.anban.network.PendingWrite
import com.anban.network.uploadImage
import java.util.Locale
import kotlinx.serialization.json.*

private enum class Editor(val title: String) {
    Basics("个人资料"),
    Interests("兴趣"),
    Goals("成长目标"),
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ProfileEditors(vm: ClientModel, overview: Obj, editBasics: Boolean) {
    var editor by remember { mutableStateOf(if (editBasics) Editor.Basics else null) }
    val state by vm.state.collectAsStateWithLifecycle()
    val profile = overview.child("profile")
    val tick = selectionTick()
    fun summary(key: String, hint: String): String {
        val tags = overview.list(key)
        if (tags.isEmpty()) return hint
        val first = tags.take(2).joinToString("、") { it.str("name").take(12) }
        return if (tags.size <= 2) first else "$first 等 ${tags.size} 项"
    }
    fun show(which: Editor) {
        tick()
        vm.notice("")
        editor = which
    }
    Panel {
        MenuRow(
            Icons.Outlined.Badge,
            "个人资料",
            listOf(
                    profile.str("grade"),
                    profile.str("wake_time").let { if (it.isEmpty()) "" else "$it 起床" },
                    profile.str("sleep_time").let { if (it.isEmpty()) "" else "$it 入睡" },
                )
                .filter(String::isNotBlank)
                .joinToString(" · ")
                .ifBlank { "昵称、年级、简介与作息" },
        ) {
            show(Editor.Basics)
        }
        HorizontalDivider(color = line)
        MenuRow(
            Icons.Outlined.Interests,
            "兴趣",
            summary("interests", "挑选喜欢的活动"),
            honey,
            Color(0xFF995910),
        ) {
            show(Editor.Interests)
        }
        HorizontalDivider(color = line)
        MenuRow(
            Icons.Outlined.Flag,
            "成长目标",
            summary("goals", "最近想做出哪些改变？"),
            Color(0xFFECE8FF),
            Color(0xFF6553A3),
        ) {
            show(Editor.Goals)
        }
    }
    val active = editor ?: return
    fun dismiss() {
        if (!state.busy) editor = null
    }
    fun saved() {
        editor = null
        vm.notice("${active.title}已保存")
    }
    ModalBottomSheet(
        onDismissRequest = ::dismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = Color.White,
        dragHandle = null,
    ) {
        Column(
            Modifier.fillMaxWidth()
                .then(if (active == Editor.Interests) Modifier.fillMaxHeight(.92f) else Modifier)
                .padding(horizontal = 20.dp)
                .padding(bottom = 16.dp)
        ) {
            Box(
                Modifier.align(Alignment.CenterHorizontally)
                    .padding(vertical = 12.dp)
                    .size(34.dp, 4.dp)
                    .background(line, CircleShape)
            )
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(active.title, Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                IconButton(onClick = ::dismiss, enabled = !state.busy) {
                    Icon(
                        Icons.Outlined.Close,
                        "关闭编辑",
                        Modifier.background(paper, CircleShape).padding(6.dp),
                        tint = muted,
                    )
                }
            }
            when (active) {
                Editor.Basics -> Basics(vm, profile, ::saved)
                else -> {
                    val interest = active == Editor.Interests
                    Load(vm, if (interest) getInterests else getGoals) { options ->
                        Tags(
                            vm,
                            interest,
                            options.rows(),
                            overview.list(if (interest) "interests" else "goals"),
                            ::saved,
                        )
                    }
                }
            }
        }
    }
}

@Composable
internal fun ColumnScope.Form(
    vm: ClientModel,
    hint: String,
    action: String,
    changed: Boolean,
    save: () -> Unit,
    content: @Composable ColumnScope.() -> Unit,
) {
    val state by vm.state.collectAsStateWithLifecycle()
    val focus = LocalFocusManager.current
    Hint(hint)
    Column(
        Modifier.weight(1f, fill = false)
            .verticalScroll(rememberScrollState())
            .padding(vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
        content = content,
    )
    if (state.notice.isNotBlank()) Text(state.notice, color = clay, fontSize = 14.sp)
    HorizontalDivider(color = line)
    Spacer(Modifier.height(12.dp))
    Primary(if (state.busy) "正在保存…" else action, changed && !state.busy) {
        focus.clearFocus()
        save()
    }
}

private val grades = listOf("大一", "大二", "大三", "大四", "大五", "硕士", "博士", "自填")

@Composable
private fun ColumnScope.Basics(vm: ClientModel, profile: Obj, saved: () -> Unit) {
    var fields by remember(profile) { mutableStateOf(empty) }
    var avatar by remember(profile) { mutableStateOf<android.graphics.Bitmap?>(null) }
    val submission = remember(profile) { PendingWrite() }
    var uploadedAvatar by remember(avatar) { mutableStateOf<String?>(null) }
    fun read(key: String) = if (key in fields) fields.str(key) else profile.str(key)
    fun edit(key: String, text: String) {
        fields =
            if (text == profile.str(key)) Obj(fields - key)
            else fields.with(key to text.ifBlank { null })
    }
    var other by
        remember(profile) {
            mutableStateOf(read("grade").isNotEmpty() && read("grade") !in grades.dropLast(1))
        }
    val grade = read("grade")
    val focus = LocalFocusManager.current
    Form(
        vm,
        "所有内容都可以选填",
        "保存资料",
        (fields.isNotEmpty() || avatar != null) && (!other || grade.isNotBlank()),
        {
            vm.run {
                val image = avatar
                var body = fields
                if (image != null && uploadedAvatar == null) {
                    val config =
                        get(getFilesConfig).rows().firstOrNull { it.str("purpose") == "avatar" }
                            ?: throw com.anban.common.ApiError(15004)
                    val bytes = avatarBytes(image)
                    if (
                        config["mime_types"]?.jsonArray?.contains(JsonPrimitive("image/jpeg")) !=
                            true
                    )
                        throw com.anban.common.ApiError(15004)
                    if (bytes.size > config.num("max_bytes")) throw com.anban.common.ApiError(15002)
                    uploadedAvatar = api.uploadImage("avatar", bytes, "image/jpeg")
                }
                if (image != null) body = body.with("avatar_file_id" to uploadedAvatar)
                submission.submit(api, CallSpec(patchUsersMeProfile, body = body))
                saved()
            }
        },
    ) {
        Field("昵称", read("nickname")) { if (it.length <= 64) edit("nickname", it) }
        AvatarPicker(avatar, read("avatar_file_id")) { next ->
            avatar = next
            if (next == null) edit("avatar_file_id", "")
            else fields = Obj(fields - "avatar_file_id")
        }
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("年级", fontWeight = FontWeight.Bold)
            grades.chunked(4).forEach { row ->
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    row.forEach { label ->
                        val active = if (other) label == grades.last() else label == grade
                        Option(label, active, Modifier.weight(1f)) {
                            focus.clearFocus()
                            other = !active && label == grades.last()
                            edit("grade", if (active || other) "" else label)
                        }
                    }
                }
            }
            if (other) Field("填写年级", grade) { if (it.length <= 32) edit("grade", it) }
        }
        Text("平时的作息", fontWeight = FontWeight.Bold)
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            TimeCard(true, read("wake_time")) { edit("wake_time", it) }
            TimeCard(false, read("sleep_time")) { edit("sleep_time", it) }
        }
        OutlinedTextField(
            read("bio"),
            { if (it.length <= 2000) edit("bio", it) },
            Modifier.fillMaxWidth(),
            label = { Text("个人简介") },
            placeholder = { Text("最近在忙什么？") },
            minLines = 2,
            maxLines = 4,
            shape = RoundedCornerShape(15.dp),
        )
    }
}

@Composable
private fun RowScope.TimeCard(wake: Boolean, time: String, select: (String) -> Unit) {
    val focus = LocalFocusManager.current
    val label = if (wake) "起床" else "入睡"
    var picking by remember { mutableStateOf(false) }
    Column(
        Modifier.weight(1f)
            .clip(RoundedCornerShape(16.dp))
            .background(if (wake) honey else Color(0xFFEEEDFF))
            .clickable(role = Role.Button) {
                focus.clearFocus()
                picking = true
            }
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Icon(
                if (wake) Icons.Outlined.WbSunny else Icons.Outlined.DarkMode,
                null,
                Modifier.size(19.dp),
                tint = if (wake) Color(0xFFA6630D) else Color(0xFF6359AA),
            )
            Text(label, fontSize = 14.sp)
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                time.ifEmpty { "选择时间" },
                Modifier.weight(1f),
                fontSize = if (time.isEmpty()) 16.sp else 21.sp,
                fontWeight = FontWeight.Bold,
            )
            Icon(Icons.Outlined.ExpandMore, null, Modifier.size(18.dp), tint = muted)
        }
    }
    if (picking)
        Clock(wake, time, { picking = false }) {
            select(it)
            picking = false
        }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Clock(wake: Boolean, time: String, close: () -> Unit, select: (String) -> Unit) {
    val clock =
        rememberTimePickerState(
            initialHour = time.substringBefore(':').toIntOrNull() ?: if (wake) 7 else 23,
            initialMinute = time.substringAfter(':').toIntOrNull() ?: 0,
            is24Hour = true,
        )
    val quick = if (wake) listOf("06:30", "07:00", "08:00") else listOf("22:30", "23:00", "00:00")
    Dialog(
        onDismissRequest = close,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Surface(
            Modifier.widthIn(max = 376.dp).fillMaxWidth(.96f),
            shape = RoundedCornerShape(26.dp),
        ) {
            Column(
                Modifier.verticalScroll(rememberScrollState()).padding(16.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Heading(if (wake) "起床时间" else "入睡时间")
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    quick.forEach { value ->
                        FilledTonalButton(
                            onClick = { select(value) },
                            modifier = Modifier.weight(1f),
                            contentPadding = PaddingValues(4.dp),
                            colors =
                                ButtonDefaults.filledTonalButtonColors(
                                    containerColor = sage,
                                    contentColor = pine,
                                ),
                        ) {
                            Text(value)
                        }
                    }
                }
                TimePicker(state = clock)
                Row(Modifier.fillMaxWidth()) {
                    if (time.isNotEmpty()) Link("清除") { select("") }
                    Spacer(Modifier.weight(1f))
                    Link("取消", click = close)
                    Button(
                        onClick = {
                            select(
                                String.format(Locale.ROOT, "%02d:%02d", clock.hour, clock.minute)
                            )
                        }
                    ) {
                        Text("确定")
                    }
                }
            }
        }
    }
}

@Composable
internal fun Option(
    label: String,
    selected: Boolean,
    modifier: Modifier = Modifier,
    change: () -> Unit,
) {
    val shape = RoundedCornerShape(14.dp)
    val tick = selectionTick()
    Row(
        modifier
            .heightIn(min = 46.dp)
            .clip(shape)
            .background(if (selected) sage else paper)
            .border(1.dp, if (selected) pine else line, shape)
            .toggleable(selected, role = Role.Checkbox) {
                tick()
                change()
            }
            .padding(horizontal = 6.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.Center,
    ) {
        if (selected) Icon(Icons.Outlined.Check, null, Modifier.size(16.dp), tint = pine)
        Text(
            label,
            color = if (selected) pine else ink,
            fontSize = 15.sp,
            fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal,
        )
    }
}
