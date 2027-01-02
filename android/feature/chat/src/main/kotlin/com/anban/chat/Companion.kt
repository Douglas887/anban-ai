package com.anban.chat

import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.DirectionsWalk
import androidx.compose.material.icons.outlined.*
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.*
import com.anban.designsystem.*
import kotlin.math.sin

val companionSky = Color(0xFFEAF7F4)

@Composable
fun ChatActions(workspace: ChatWorkspace, go: (String) -> Unit) {
    val tick = selectionTick()
    val narrow =
        LocalConfiguration.current.screenWidthDp < 377 || LocalDensity.current.fontScale > 1.15f
    if (narrow) {
        IconButton({
            tick()
            go("memory")
        }) {
            Icon(Icons.Outlined.Bookmarks, "记忆", tint = ink)
        }
    } else {
        TextButton(
            {
                tick()
                go("memory")
            },
            colors = ButtonDefaults.textButtonColors(contentColor = ink),
            contentPadding = PaddingValues(horizontal = 6.dp),
        ) {
            Icon(Icons.Outlined.Bookmarks, null, Modifier.size(20.dp))
            Spacer(Modifier.width(5.dp))
            Text("记忆", fontSize = 14.sp)
        }
    }
    IconButton({
        tick()
        workspace.showRooms = true
    }) {
        Icon(Icons.Outlined.Forum, "切换会话", tint = ink)
    }
}

@Composable
internal fun SendControl(enabled: Boolean, send: () -> Unit) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val fill by
        animateColorAsState(
            if (enabled) pine else Color(0xFFE6F1EE),
            tween(200),
            label = "send color",
        )
    val tint by
        animateColorAsState(if (enabled) Color.White else Color(0xFF527871), label = "send icon")
    val scale by
        animateFloatAsState(
            when {
                pressed -> .88f
                enabled -> 1f
                else -> .9f
            },
            spring(.58f, 560f),
            label = "send scale",
        )
    IconButton(
        send,
        Modifier.size(48.dp)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .background(fill, CircleShape),
        enabled = enabled,
        interactionSource = interaction,
    ) {
        Icon(Icons.Rounded.ArrowUpward, "发送", Modifier.size(25.dp), tint = tint)
    }
}

@Composable
internal fun Modifier.sentBubble(): Modifier {
    val enter = remember { Animatable(0f) }
    LaunchedEffect(Unit) { enter.animateTo(1f, tween(230, easing = LinearOutSlowInEasing)) }
    return graphicsLayer {
        alpha = .45f + enter.value * .55f
        translationY = 14.dp.toPx() * (1f - enter.value)
    }
}

@Composable
internal fun ReplyStatus(interrupted: Boolean, usingTool: Boolean) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        CompanionMark(Modifier.size(23.dp))
        Text(
            if (interrupted) "连接中断" else if (usingTool) "正在查询" else "正在回答",
            color = pine,
            fontSize = 15.sp,
            fontWeight = FontWeight.Medium,
        )
        if (!interrupted) {
            val phase = remember { Animatable(0f) }
            LaunchedEffect(Unit) { phase.animateTo(4f, tween(4200, easing = LinearEasing)) }
            Canvas(Modifier.size(26.dp, 14.dp)) {
                repeat(3) { i ->
                    val cycle = (phase.value - .14f * i).coerceAtLeast(0f) % 1
                    val lift =
                        if (phase.value >= 4f) 0f
                        else sin(Math.PI * (cycle * 2).coerceAtMost(1f)).toFloat()
                    drawCircle(
                        pine.copy(.55f + .45f * lift),
                        2.dp.toPx(),
                        center.copy(x = (4 + i * 9).dp.toPx(), y = center.y - lift * 4.dp.toPx()),
                    )
                }
            }
        }
    }
}

internal val prompts =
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
internal fun Starters(text: String, viewport: Dp, enabled: Boolean, choose: (String) -> Unit) {
    var group by rememberSaveable { mutableIntStateOf(0) }
    val typing = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    val compact = viewport < 458.dp
    val tick = selectionTick()
    val spin = remember { Animatable(0f) }
    var presses by remember { mutableIntStateOf(0) }
    LaunchedEffect(presses) {
        if (presses > 0) {
            spin.animateTo(
                presses * 360f,
                tween(525, easing = CubicBezierEasing(.24f, .68f, .25f, 1f)),
            )
        }
    }
    Column(Modifier.fillMaxWidth()) {
        val height = (viewport - (if (compact) 226.dp else 273.dp)).coerceIn(156.dp, 298.dp)
        CompanionGreeting(if (typing) 0.dp else height, presses, text)
        Row(
            Modifier.fillMaxWidth().heightIn(min = 52.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("试试这样问", fontSize = 17.sp, color = ink, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.width(10.dp))
            repeat(prompts.size) { index ->
                val width by
                    animateDpAsState(
                        if (index == group) 14.dp else 5.dp,
                        tween(240),
                        label = "group indicator",
                    )
                Box(
                    Modifier.padding(end = 4.dp)
                        .size(width, 5.dp)
                        .background(if (index == group) pine else Color(0xFFCBDCD6), CircleShape)
                )
            }
            Spacer(Modifier.weight(1f))
            TextButton(
                onClick = {
                    tick()
                    presses++
                    group = (group + 1) % prompts.size
                },
                modifier =
                    Modifier.semantics { stateDescription = "第 ${group+1} 组，共 ${prompts.size} 组" },
                contentPadding = PaddingValues(horizontal = 5.dp),
            ) {
                Icon(
                    Icons.Rounded.Refresh,
                    null,
                    Modifier.size(19.dp).graphicsLayer { rotationZ = spin.value },
                )
                Spacer(Modifier.width(4.dp))
                Text("换一组", fontSize = 14.sp)
            }
        }
        Column(
            Modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(if (compact) 7.dp else 10.dp),
        ) {
            repeat(prompts[group].size) { i ->
                AnimatedContent(
                    targetState = group,
                    transitionSpec = {
                        val delay = 65 + 32 * i
                        (fadeIn(tween(180, delay)) +
                                slideInVertically(tween(250, delay)) { it / 4 })
                            .togetherWith(
                                fadeOut(tween(95)) + slideOutVertically(tween(125)) { -it / 6 }
                            )
                    },
                    label = "suggestion $i",
                ) { page ->
                    val (label, glyph) = prompts[page][i]
                    PromptRow(
                        label,
                        glyph,
                        i,
                        compact,
                        text == label || text.endsWith(" $label"),
                        enabled && group == page,
                    ) {
                        tick()
                        choose(label)
                    }
                }
            }
        }
    }
}

@Composable
private fun PromptRow(
    label: String,
    icon: ImageVector,
    index: Int,
    compact: Boolean,
    active: Boolean,
    enabled: Boolean,
    choose: () -> Unit,
) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by
        animateFloatAsState(
            if (pressed) .975f else 1f,
            spring(.65f, 800f),
            label = "press suggestion",
        )
    val background by
        animateColorAsState(
            if (active) Color(0xFFEBF8F2) else Color.White,
            tween(190),
            label = "suggestion fill",
        )
    val outline by
        animateColorAsState(
            if (active) Color(0xFF48A48B) else Color(0xFFE2EAE6),
            label = "suggestion outline",
        )
    val shape = RoundedCornerShape(19.dp)
    Row(
        Modifier.fillMaxWidth()
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .shadow(2.dp, shape, ambientColor = Color(0xFFAAC8BC), spotColor = Color(0xFFBCD3C7))
            .background(background, shape)
            .border(1.dp, outline, shape)
            .clip(shape)
            .semantics { selected = active }
            .clickable(
                interactionSource = interaction,
                indication = LocalIndication.current,
                enabled = enabled,
                role = Role.Button,
                onClickLabel = "填入输入框",
                onClick = choose,
            )
            .heightIn(min = if (compact) 48.dp else 63.dp)
            .padding(horizontal = 13.dp, vertical = if (compact) 5.dp else 7.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Emblem(
            icon,
            listOf(Color(0xFFFFF0D5), Color(0xFFDEF5EB), Color(0xFFE6F0FF))[index],
            listOf(Color(0xFF9B580B), pine, Color(0xFF3168AA))[index],
            if (compact) 35 else 39,
        )
        Text(
            label,
            Modifier.weight(1f),
            fontSize = 15.sp,
            lineHeight = 21.sp,
            color = if (active) pine else ink,
            fontWeight = FontWeight.Medium,
        )
        AnimatedContent(
            active,
            transitionSpec = {
                (scaleIn(tween(200)) + fadeIn()).togetherWith(
                    scaleOut(tween(120)) + fadeOut(tween(120))
                )
            },
            label = "prompt selected",
        ) { chosen ->
            if (chosen) Icon(Icons.Rounded.CheckCircle, "已填入", Modifier.size(22.dp), tint = pine)
            else Icon(Icons.Rounded.NorthWest, null, Modifier.size(18.dp), tint = Color(0xFF708681))
        }
    }
}
