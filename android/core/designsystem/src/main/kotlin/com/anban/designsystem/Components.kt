package com.anban.designsystem

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.interaction.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.*
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.input.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

val pine = Color(0xFF006D60)
val ink = Color(0xFF192F2D)
val muted = Color(0xFF576E6A)
val paper = Color(0xFFF8F9F7)
val sage = Color(0xFFDCF3E9)
val honey = Color(0xFFFFF2D9)
val line = Color(0xFFE4E9E6)
val clay = Color(0xFFAE452D)
val panelShape = RoundedCornerShape(20.dp)

@Composable
fun AnbanTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme =
            lightColorScheme(
                primary = pine,
                onPrimary = Color.White,
                primaryContainer = sage,
                onPrimaryContainer = ink,
                secondary = pine,
                secondaryContainer = sage,
                onSecondaryContainer = ink,
                surface = Color.White,
                background = paper,
                onBackground = ink,
                onSurface = ink,
                surfaceContainer = Color.White,
                surfaceContainerHigh = Color.White,
                surfaceVariant = paper,
                onSurfaceVariant = muted,
                outline = muted,
                outlineVariant = line,
                error = clay,
            ),
        typography =
            Typography(
                bodyLarge = TextStyle(fontSize = 16.sp, lineHeight = 25.sp),
                bodyMedium = TextStyle(fontSize = 15.sp, lineHeight = 23.sp),
                labelLarge =
                    TextStyle(fontSize = 15.sp, lineHeight = 20.sp, fontWeight = FontWeight.Medium),
                titleLarge =
                    TextStyle(fontSize = 22.sp, lineHeight = 30.sp, fontWeight = FontWeight.Bold),
            ),
        content = content,
    )
}

@Composable
fun Page(
    title: String,
    subtitle: String = "",
    scroll: ScrollState = rememberScrollState(),
    content: @Composable ColumnScope.() -> Unit,
) {
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        Column(
            Modifier.widthIn(max = 640.dp)
                .fillMaxSize()
                .verticalScroll(scroll)
                .padding(start = 20.dp, end = 20.dp, top = 10.dp, bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            if (title.isNotBlank())
                Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                    Title(title)
                    if (subtitle.isNotBlank()) Hint(subtitle)
                }
            content()
        }
    }
}

@Composable
fun Title(text: String) =
    Text(text, color = ink, fontWeight = FontWeight.Bold, fontSize = 27.sp, lineHeight = 36.sp)

@Composable
fun Panel(color: Color = Color.White, content: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier.fillMaxWidth()
            .clip(panelShape)
            .background(color)
            .then(if (color == Color.White) Modifier.border(1.dp, line, panelShape) else Modifier)
            .padding(18.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
        content = content,
    )
}

@Composable
fun Heading(text: String) =
    Text(text, color = ink, fontSize = 18.sp, lineHeight = 26.sp, fontWeight = FontWeight.Bold)

@Composable fun Hint(text: String) = Text(text, color = muted, fontSize = 14.sp, lineHeight = 21.sp)

@Composable
fun Primary(title: String, enabled: Boolean = true, click: () -> Unit) {
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val size by animateFloatAsState(if (pressed) .975f else 1f, label = "button")
    Button(
        click,
        modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp).scale(size),
        enabled = enabled,
        interactionSource = source,
        shape = RoundedCornerShape(16.dp),
        colors =
            ButtonDefaults.buttonColors(
                disabledContainerColor = Color(0xffd2e6de),
                disabledContentColor = Color(0xff486960),
            ),
    ) {
        Text(
            title,
            fontSize = 16.sp,
            fontWeight = FontWeight.SemiBold,
            color = if (enabled) Color.White else Color(0xff486960),
        )
    }
}

@Composable
fun Link(title: String, enabled: Boolean = true, click: () -> Unit) {
    val danger = listOf("删除", "中止", "清空", "退出", "断开").any { title.startsWith(it) }
    TextButton(
        click,
        enabled = enabled,
        colors = ButtonDefaults.textButtonColors(contentColor = if (danger) clay else pine),
    ) {
        Text(title, fontSize = 14.sp)
    }
}

@Composable
fun Field(
    title: String,
    text: String,
    secret: Boolean = false,
    keyboard: KeyboardType = KeyboardType.Text,
    ime: ImeAction = ImeAction.Done,
    onEdit: (String) -> Unit,
) {
    val focus = LocalFocusManager.current
    var reveal by remember { mutableStateOf(false) }
    val glyph =
        when {
            secret -> Icons.Outlined.Lock
            title == "账号" -> Icons.Outlined.Person
            title.contains("日期") || title.contains("周一") -> Icons.Outlined.CalendarMonth
            title.contains("HH:mm") -> Icons.Outlined.Schedule
            else -> null
        }
    OutlinedTextField(
        text,
        onEdit,
        label = { Text(title) },
        modifier = Modifier.fillMaxWidth(),
        singleLine = true,
        shape = RoundedCornerShape(15.dp),
        leadingIcon = glyph?.let { g -> { Icon(g, null, Modifier.size(21.dp), tint = pine) } },
        trailingIcon =
            if (secret) {
                {
                    IconButton({ reveal = !reveal }) {
                        Icon(
                            if (reveal) Icons.Outlined.VisibilityOff else Icons.Outlined.Visibility,
                            if (reveal) "隐藏密码" else "显示密码",
                            Modifier.size(20.dp),
                        )
                    }
                }
            } else null,
        colors =
            OutlinedTextFieldDefaults.colors(
                unfocusedBorderColor = Color(0xffcdDed7),
                unfocusedContainerColor = Color.White.copy(.76f),
                focusedContainerColor = Color.White,
            ),
        keyboardOptions =
            KeyboardOptions(
                keyboardType = if (secret) KeyboardType.Password else keyboard,
                imeAction = ime,
            ),
        keyboardActions = KeyboardActions(onDone = { focus.clearFocus() }),
        visualTransformation =
            if (secret && !reveal) PasswordVisualTransformation() else VisualTransformation.None,
    )
}

@Composable
fun Toggle(label: String, on: Boolean, change: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = 48.dp)
            .clip(RoundedCornerShape(12.dp))
            .toggleable(on, role = Role.Switch, onValueChange = change),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(label, Modifier.weight(1f))
        Switch(
            on,
            null,
            colors =
                SwitchDefaults.colors(
                    uncheckedTrackColor = line,
                    uncheckedBorderColor = Color.Transparent,
                    uncheckedThumbColor = Color.White,
                ),
        )
    }
}

@Composable
fun Confirm(label: String, details: String, enabled: Boolean = true, commit: () -> Unit) {
    var ask by remember { mutableStateOf(false) }
    Link(label, enabled) { ask = true }
    if (ask)
        AlertDialog(
            onDismissRequest = { ask = false },
            title = { Text(label) },
            text = { Text(details) },
            confirmButton = {
                Link("确认") {
                    ask = false
                    commit()
                }
            },
            dismissButton = { Link("取消") { ask = false } },
        )
}

@Composable
fun PickMany(label: String, chosen: (List<android.net.Uri>) -> Unit) {
    val picker =
        rememberLauncherForActivityResult(
            androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia(10)
        ) {
            if (it.isNotEmpty()) chosen(it)
        }
    Link(label) { picker.launch(PickVisualMediaRequest(PickVisualMedia.ImageOnly)) }
}

@Composable
fun Pick(label: String, chosen: (android.net.Uri) -> Unit) {
    val picker = rememberLauncherForActivityResult(PickVisualMedia()) { it?.let(chosen) }
    TextButton({ picker.launch(PickVisualMediaRequest(PickVisualMedia.ImageOnly)) }) {
        Icon(Icons.Outlined.AddPhotoAlternate, null, Modifier.size(21.dp))
        Spacer(Modifier.width(6.dp))
        Text(label)
    }
}
