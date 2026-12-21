package com.anban.profile

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.*
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.DirectionsWalk
import androidx.compose.material.icons.automirrored.outlined.MenuBook
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anban.data.ClientModel
import com.anban.designsystem.*
import com.anban.model.*
import java.text.Normalizer

private fun normalize(name: String) =
    Normalizer.normalize(name, Normalizer.Form.NFKC).trim().replace(Regex("\\s+"), " ").lowercase()

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ColumnScope.Tags(
    vm: ClientModel,
    interest: Boolean,
    catalog: List<Obj>,
    current: List<Obj>,
    saved: () -> Unit,
) {
    val title = if (interest) "兴趣" else "成长目标"
    val presets = remember(catalog) { catalog.associateBy { normalize(it.str("name")) } }
    val initial =
        remember(current) { current.associate { normalize(it.str("name")) to it.str("name") } }
    var selected by remember(initial) { mutableStateOf(initial) }
    var draft by remember { mutableStateOf("") }
    val focus = LocalFocusManager.current
    val pending =
        draft
            .split('、', ',', '，', '\n')
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .associateBy { normalize(it) }
    val all = pending + selected
    val ids = all.keys.mapNotNull { presets[it]?.id }
    val custom = all.filterKeys { it !in presets }.values
    val limit = if (interest) 80 else 160
    val error =
        when {
            custom.any {
                it.isBlank() || Normalizer.normalize(it, Normalizer.Form.NFKC).length > limit
            } -> "每项最多 $limit 个字符"
            ids.size > 50 || custom.size > 50 -> "预设和自定义各最多 50 项"
            else -> ""
        }
    fun add() {
        if (error.isBlank() && pending.isNotEmpty()) {
            selected = all
            draft = ""
            focus.clearFocus()
        }
    }
    Form(
        vm,
        if (interest) "喜欢做什么？可多选，也可以自己添加。" else "选几个想尝试的方向，随时可以调整。",
        "保存$title · 已选 ${all.size} 项",
        all.keys != initial.keys && error.isEmpty(),
        {
            vm.run {
                saveTags(interest, ids, custom)
                saved()
            }
        },
    ) {
        val groups = catalog.groupBy { it.str("category") }
        groups.forEach { (category, items) ->
            Column(verticalArrangement = Arrangement.spacedBy(9.dp)) {
                if (category.isNotBlank())
                    Text(category, color = ink, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                val columns = if (interest) 3 else 2
                items.chunked(columns).forEach { row ->
                    Row(horizontalArrangement = Arrangement.spacedBy(9.dp)) {
                        row.forEach { item ->
                            val name = item.str("name")
                            val key = normalize(name)
                            val change = {
                                focus.clearFocus()
                                val base = if (error.isBlank()) all else selected
                                selected = if (key in base) base - key else base + (key to name)
                                if (error.isEmpty()) draft = ""
                            }
                            if (interest) Option(name, key in all, Modifier.weight(1f), change)
                            else GoalCard(item, key in all, change)
                        }
                        repeat(columns - row.size) { Spacer(Modifier.weight(1f)) }
                    }
                }
            }
        }
        Text("自定义$title", fontWeight = FontWeight.Bold)
        val extras = selected.filterKeys { it !in presets }
        if (extras.isNotEmpty())
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                extras.forEach { (key, name) ->
                    InputChip(
                        selected = true,
                        onClick = { selected = selected - key },
                        label = { Text(name) },
                        trailingIcon = {
                            Icon(Icons.Outlined.Close, "移除$name", Modifier.size(16.dp))
                        },
                    )
                }
            }
        OutlinedTextField(
            draft,
            { draft = it },
            Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(16.dp),
            placeholder = { Text(if (interest) "例如，手工、观鸟" else "例如，每周去一次图书馆", fontSize = 14.sp) },
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { add() }),
            singleLine = true,
            trailingIcon = {
                IconButton(onClick = ::add, enabled = error.isBlank() && pending.isNotEmpty()) {
                    Icon(
                        Icons.Outlined.AddCircle,
                        "添加$title",
                        tint = if (pending.isEmpty()) muted else pine,
                    )
                }
            },
            isError = error.isNotBlank(),
        )
        if (error.isNotBlank()) Text(error, color = clay)
    }
}

@Composable
private fun RowScope.GoalCard(item: Obj, selected: Boolean, change: () -> Unit) {
    val icon =
        when (item.id) {
            "regular_sleep" -> Icons.Outlined.DarkMode
            "daily_activity" -> Icons.AutoMirrored.Outlined.DirectionsWalk
            "explore_interests" -> Icons.Outlined.Explore
            "reading_habit" -> Icons.AutoMirrored.Outlined.MenuBook
            "relaxation" -> Icons.Outlined.Spa
            "campus_life" -> Icons.Outlined.School
            else -> Icons.Outlined.Flag
        }
    val (bg, fg) =
        when (item.id) {
            "regular_sleep",
            "campus_life" -> Color(0xFFEBE9FF) to Color(0xFF6655AA)
            "daily_activity",
            "explore_interests" -> honey to Color(0xFFA35B01)
            else -> sage to pine
        }
    val shape = RoundedCornerShape(18.dp)
    val tick = selectionTick()
    Column(
        Modifier.weight(1f)
            .clip(shape)
            .background(if (selected) Color(0xFFEDF9F3) else Color.White)
            .border(if (selected) 1.5.dp else 1.dp, if (selected) pine else line, shape)
            .toggleable(selected, role = Role.Checkbox) {
                tick()
                change()
            }
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Emblem(icon, bg, fg, 36)
            if (selected)
                Icon(Icons.Outlined.CheckCircle, null, tint = pine, modifier = Modifier.size(21.dp))
            else Box(Modifier.size(20.dp).border(1.5.dp, Color(0xFFC6D4CE), CircleShape))
        }
        Text(
            item.str("name"),
            color = if (selected) pine else ink,
            fontSize = 15.sp,
            fontWeight = FontWeight.Bold,
        )
    }
}
