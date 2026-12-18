package com.anban.designsystem

import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.style.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
fun CompanionMark(modifier: Modifier = Modifier) {
    Canvas(modifier) {
        val u = size.minDimension / 80
        fun point(x: Float, y: Float) = Offset(x * u, y * u)
        drawPath(
            Path().apply {
                moveTo(39 * u, 18 * u)
                cubicTo(25 * u, 18 * u, 22 * u, 10 * u, 22 * u, 5 * u)
                cubicTo(34 * u, 5 * u, 39 * u, 9 * u, 39 * u, 18 * u)
            },
            pine,
        )
        drawCircle(Color(0xffffb44b), 8 * u, point(50f, 10f))
        drawPath(
            Path().apply {
                moveTo(40 * u, 21 * u)
                cubicTo(61 * u, 21 * u, 74 * u, 30 * u, 74 * u, 47 * u)
                cubicTo(74 * u, 64 * u, 61 * u, 73 * u, 41 * u, 73 * u)
                quadraticTo(34 * u, 73 * u, 28 * u, 71 * u)
                lineTo(14 * u, 77 * u)
                quadraticTo(10 * u, 79 * u, 11 * u, 74 * u)
                lineTo(14 * u, 64 * u)
                quadraticTo(6 * u, 57 * u, 6 * u, 47 * u)
                cubicTo(6 * u, 30 * u, 19 * u, 21 * u, 40 * u, 21 * u)
            },
            pine,
        )
        for (x in listOf(29f, 51f)) drawLine(
            Color.White,
            point(x, 40f),
            point(x, 45f),
            4 * u,
            StrokeCap.Round,
        )
        drawArc(
            Color.White,
            26f,
            128f,
            false,
            point(32f, 44f),
            Size(16 * u, 12 * u),
            style = androidx.compose.ui.graphics.drawscope.Stroke(3 * u, cap = StrokeCap.Round),
        )
    }
}

@Composable
fun selectionTick(): () -> Unit {
    val view = LocalView.current
    return { view.performHapticFeedback(android.view.HapticFeedbackConstants.CLOCK_TICK) }
}

@Composable
fun Emblem(icon: ImageVector, bg: Color = sage, fg: Color = pine, side: Int = 40) {
    Box(
        Modifier.size(side.dp).background(bg, RoundedCornerShape((side * .34f).dp)),
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, null, tint = fg, modifier = Modifier.size((side * .54f).dp))
    }
}

@Composable
fun Brand(demo: Boolean) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(9.dp),
    ) {
        Box(
            Modifier.size(33.dp).background(pine, RoundedCornerShape(12.dp)),
            contentAlignment = Alignment.Center,
        ) {
            Canvas(Modifier.size(26.dp)) {
                val u = size.width / 26
                drawCircle(Color(0xffffcc71), 5.4f * u, Offset(13 * u, 9 * u))
                val leaf =
                    Path().apply {
                        moveTo(2 * u, 12 * u)
                        quadraticTo(11 * u, 12 * u, 13 * u, 20 * u)
                        quadraticTo(16 * u, 11 * u, 24 * u, 11 * u)
                        quadraticTo(23 * u, 22 * u, 13 * u, 22 * u)
                        quadraticTo(4 * u, 21 * u, 2 * u, 12 * u)
                    }
                drawPath(leaf, Color(0xffdcffed))
            }
        }
        Text(
            "安伴",
            color = ink,
            fontSize = 21.sp,
            fontWeight = FontWeight.Bold,
            letterSpacing = 1.sp,
        )
        if (demo)
            Text(
                "模拟数据",
                fontSize = 11.sp,
                lineHeight = 16.sp,
                color = Color(0xff47635c),
                modifier =
                    Modifier.background(Color.White.copy(.82f), CircleShape)
                        .border(1.dp, line, CircleShape)
                        .padding(horizontal = 9.dp, vertical = 3.dp),
            )
    }
}

@Composable
fun MenuRow(
    icon: ImageVector,
    label: String,
    detail: String = "",
    bg: Color = sage,
    fg: Color = pine,
    expanded: Boolean? = null,
    click: () -> Unit,
) {
    Row(
        Modifier.fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .clickable(onClick = click)
            .padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Emblem(icon, bg, fg, 38)
        Column(Modifier.weight(1f)) {
            Text(label, fontWeight = FontWeight.Medium, color = ink)
            if (detail.isNotEmpty()) Hint(detail)
        }
        val angle by
            animateFloatAsState(if (expanded == true) 180f else 0f, tween(190), label = "expand")
        Icon(
            if (expanded == null) Icons.Rounded.ChevronRight else Icons.Rounded.ExpandMore,
            null,
            modifier = Modifier.rotate(angle),
            tint = muted,
        )
    }
}

@Composable
fun Fold(
    icon: ImageVector,
    title: String,
    detail: String = "",
    startOpen: Boolean = false,
    content: @Composable ColumnScope.() -> Unit,
) {
    var open by rememberSaveable { mutableStateOf(startOpen) }
    Column(
        Modifier.fillMaxWidth()
            .clip(panelShape)
            .background(Color.White)
            .border(1.dp, line, panelShape)
            .padding(horizontal = 16.dp, vertical = 8.dp)
    ) {
        MenuRow(icon, title, detail, expanded = open) { open = !open }
        AnimatedVisibility(open) {
            Column(
                Modifier.fillMaxWidth().padding(top = 10.dp, bottom = 8.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
                content = content,
            )
        }
    }
}

@Composable
fun ChoicesBar(labels: List<String>, index: Int, choose: (Int) -> Unit) {
    if (labels.isEmpty()) return
    val tick = selectionTick()
    BoxWithConstraints(
        Modifier.fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(Color(0xffe9edeb))
            .padding(4.dp)
    ) {
        val width = maxWidth / labels.size
        val left by
            animateDpAsState(
                width * index.coerceIn(labels.indices),
                spring(.86f, 550f),
                label = "tab",
            )
        if (index in labels.indices)
            Box(
                Modifier.matchParentSize()
                    .offset(x = left)
                    .wrapContentWidth(Alignment.Start)
                    .width(width)
                    .shadow(1.dp, RoundedCornerShape(12.dp))
                    .background(Color.White)
            )
        Row(Modifier.fillMaxWidth().selectableGroup()) {
            labels.forEachIndexed { i, label ->
                val selected = i == index
                Box(
                    Modifier.weight(1f)
                        .clip(RoundedCornerShape(12.dp))
                        .selectable(selected, role = Role.Tab) {
                            if (!selected) {
                                tick()
                                choose(i)
                            }
                        }
                        .heightIn(min = 48.dp)
                        .padding(2.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        label,
                        color = if (selected) pine else muted,
                        fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal,
                        textAlign = TextAlign.Center,
                        fontSize = 14.sp,
                        lineHeight = 18.sp,
                    )
                }
            }
        }
    }
}

@Composable
fun EmptyLine(icon: ImageVector, title: String, detail: String = "") {
    Row(
        Modifier.fillMaxWidth().padding(vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Emblem(icon, Color(0xffe8f0ed), muted)
        Column(Modifier.weight(1f)) {
            Text(title, fontWeight = FontWeight.Medium, color = ink)
            if (detail.isNotBlank()) Hint(detail)
        }
    }
}
