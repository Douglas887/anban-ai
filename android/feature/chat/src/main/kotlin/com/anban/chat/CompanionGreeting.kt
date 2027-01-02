package com.anban.chat

import androidx.compose.animation.core.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.*
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.*
import com.anban.designsystem.*
import java.time.LocalTime
import kotlin.math.*

@Composable
internal fun CompanionGreeting(height: Dp, presses: Int, text: String) {
    var hour by remember { mutableIntStateOf(LocalTime.now().hour) }
    androidx.lifecycle.compose.LifecycleResumeEffect(Unit) {
        hour = LocalTime.now().hour
        onPauseOrDispose {}
    }
    val greeting =
        when (hour) {
            in 5..10 -> "早上好"
            in 11..13 -> "中午好"
            in 14..17 -> "下午好"
            else -> "晚上好"
        }
    val arrival = remember { Animatable(0f) }
    val hop = remember { Animatable(0f) }
    val chosen =
        prompts.firstNotNullOfOrNull { group -> group.firstOrNull { it.first == text }?.first }
    LaunchedEffect(Unit) { arrival.animateTo(1f, tween(540, easing = FastOutSlowInEasing)) }
    LaunchedEffect(presses, chosen) {
        if (presses != 0 || chosen != null) {
            hop.animateTo(1f, tween(150, easing = LinearOutSlowInEasing))
            hop.animateTo(0f, spring(.53f, 460f))
        }
    }
    if (height == 0.dp) return
    BoxWithConstraints(Modifier.fillMaxWidth().height(height)) {
        val width = maxWidth + 40.dp
        val small = height < 198.dp || width < 355.dp
        val mascot = minOf(width * .22f, height * .39f, 100.dp)
        val left = width * .76f - 20.dp - mascot / 2
        val base = height * .765f
        // The illustration bleeds through the same 20 dp gutters used by the composer.
        Canvas(
            Modifier.align(Alignment.Center).wrapContentWidth(unbounded = true).size(width, height)
        ) {
            val sx = size.width / 400f
            val sy = size.height / 255f
            clipRect {
                scale(sx, sy, pivot = Offset.Zero) { meadow(hour >= 18 || hour < 5, sx / sy) }
            }
        }
        Column(
            Modifier.align(Alignment.TopStart)
                .padding(top = height * (if (small) .075f else .155f), start = 4.dp)
                .graphicsLayer {
                    alpha = arrival.value
                    translationY = 12.dp.toPx() * (1f - arrival.value)
                }
        ) {
            val factor = LocalDensity.current.fontScale.coerceIn(1f, 1.6f)
            Text(
                greeting + "呀",
                fontSize = ((if (small) 26 else 32) / factor).sp,
                lineHeight = ((if (small) 34 else 42) / factor).sp,
                fontWeight = FontWeight.Bold,
                color = ink,
            )
            Spacer(Modifier.height(if (small) 3.dp else 7.dp))
            Text(
                "今天想聊点什么？",
                fontSize = ((if (small) 16 else 19) / factor).sp,
                lineHeight = (25 / factor).sp,
                color = Color(0xFF365D54),
            )
        }
        Canvas(
            Modifier.offset(x = left + mascot * .12f, y = base - 3.dp)
                .size(mascot * .76f, mascot * .115f)
        ) {
            scale(1f - hop.value * .23f) { drawOval(Color(0x24005343)) }
        }
        CompanionMark(
            Modifier.offset(x = left, y = base - mascot).size(mascot).graphicsLayer {
                val sizeFactor = .84f + .16f * arrival.value
                scaleX = sizeFactor
                scaleY = sizeFactor
                alpha = arrival.value
                translationY = (1f - arrival.value) * 14.dp.toPx() - hop.value * 10.dp.toPx()
            }
        )
    }
}

// A 400 x 255 artboard. Shapes are static, only the companion and its shadow move.
private fun DrawScope.meadow(evening: Boolean, ratio: Float) {
    val board = Size(400f, 255f)
    drawRect(
        Brush.verticalGradient(
            listOf(companionSky, Color(0xFFEAF8F1), Color(0xFFFFF4CE)),
            endY = 175f,
        ),
        size = board,
    )
    fun hill(color: Long, start: Float, trace: Path.() -> Unit) {
        drawPath(
            Path().apply {
                moveTo(0f, start)
                trace()
                lineTo(400f, 256f)
                lineTo(0f, 256f)
                close()
            },
            Color(color),
        )
    }
    fun star(x: Float, y: Float, r: Float, color: Color) {
        drawPath(
            Path().apply {
                moveTo(x, y - r)
                quadraticTo(x, y, x + r * .76f, y)
                quadraticTo(x, y, x, y + r)
                quadraticTo(x, y, x - r * .76f, y)
                quadraticTo(x, y, x, y - r)
            },
            color,
        )
    }
    fun cloud(x: Float, y: Float, span: Float) {
        translate(x, y) {
            scale(span / 80f, span / 80f, Offset.Zero) {
                drawPath(
                    Path().apply {
                        moveTo(0f, 0f)
                        cubicTo(1f, -5f, 13f, -7f, 22f, -6f)
                        cubicTo(28f, -25f, 52f, -24f, 55f, -10f)
                        cubicTo(63f, -14f, 70f, -8f, 71f, -6f)
                        quadraticTo(79f, -5f, 82f, 0f)
                        close()
                    },
                    Color.White.copy(.84f),
                )
            }
        }
    }
    val sun = Offset(307f, 66f)
    drawCircle(
        Brush.radialGradient(listOf(Color(0xA4FFE4A0), Color(0x00FFF3CC)), sun, 64f),
        64f,
        sun,
    )
    scale(min(1f, 1f / ratio), min(1f, ratio), sun) {
        drawCircle(Color(0xFFFFCA68), 23f, sun)
        if (evening) {
            drawCircle(Color(0xFFEFF8E7), 20.5f, sun + Offset(8f, -7f))
            star(316f, 65f, 6f, Color(0xFFF4AA43))
        }
    }
    cloud(202f, 93f, 55f)
    cloud(329f, 103f, 91f)
    cloud(239f, 44f, 31f)
    star(354f, 36f, 6f, Color(0xFFFFC36B))
    star(235f, 118f, 6f, Color.White)
    star(261f, 69f, 4f, Color(0xFF79C7AD))
    star(369f, 60f, 3f, Color(0xFF7BC6AC))
    hill(0xFFCAE8D6, 143f) {
        cubicTo(55f, 129f, 108f, 166f, 165f, 151f)
        cubicTo(208f, 139f, 241f, 104f, 298f, 132f)
        cubicTo(336f, 151f, 368f, 113f, 400f, 117f)
    }
    hill(0xFFA5D9C4, 127f) {
        cubicTo(56f, 130f, 106f, 185f, 190f, 165f)
        cubicTo(290f, 141f, 321f, 122f, 400f, 152f)
    }
    hill(0xFF78BDA4, 163f) {
        cubicTo(78f, 122f, 159f, 211f, 254f, 173f)
        cubicTo(299f, 151f, 358f, 161f, 400f, 135f)
    }
    fun tree(x: Float, baseline: Float, h: Float, c: Long) {
        val radius = h * .17f
        drawPath(
            Path().apply {
                moveTo(x, baseline - h)
                cubicTo(
                    x - radius * .6f,
                    baseline - h,
                    x - radius * 1.4f,
                    baseline - h * .43f,
                    x - radius * .89f,
                    baseline - h * .27f,
                )
                cubicTo(
                    x - radius * .4f,
                    baseline - h * .09f,
                    x + radius * .92f,
                    baseline - h * .13f,
                    x + radius,
                    baseline - h * .39f,
                )
                cubicTo(
                    x + radius * 1.14f,
                    baseline - h * .53f,
                    x + radius * .55f,
                    baseline - h,
                    x,
                    baseline - h,
                )
            },
            Color(c),
        )
        drawLine(
            Color(0xAA327B68),
            Offset(x, baseline),
            Offset(x, baseline - h * .59f),
            1.3f,
            StrokeCap.Round,
        )
        drawLine(
            Color(0xAA327B68),
            Offset(x, baseline - h * .35f),
            Offset(x - radius * .53f, baseline - h * .46f),
            1.2f,
            StrokeCap.Round,
        )
    }
    tree(359f, 176f, 56f, 0xFF48977B)
    tree(378f, 179f, 80f, 0xFF277B67)
    tree(395f, 182f, 46f, 0xFF5EA783)
    tree(28f, 191f, 52f, 0xFF418E70)
    tree(48f, 191f, 36f, 0xFF5EA77F)
    hill(0xFFB7DE94, 195f) {
        cubicTo(87f, 172f, 151f, 218f, 230f, 184f)
        cubicTo(282f, 164f, 322f, 178f, 400f, 161f)
    }
    hill(0xFF85C99F, 200f) {
        cubicTo(99f, 173f, 102f, 231f, 209f, 205f)
        cubicTo(297f, 176f, 313f, 210f, 400f, 172f)
    }
    hill(0xFF59AA88, 174f) {
        cubicTo(73f, 179f, 169f, 225f, 237f, 217f)
        cubicTo(323f, 208f, 367f, 181f, 400f, 198f)
    }
    fun flower(x: Float, y: Float, h: Float) {
        val bud = Offset(x - h * .2f, y - h)
        drawLine(Color(0xFF317D63), Offset(x, y), bud, 1.3f, StrokeCap.Round)
        repeat(5) { i ->
            val a = i * 2 * Math.PI / 5
            drawCircle(
                Color(0xFFFFFEEC),
                h * .13f,
                bud + Offset(cos(a).toFloat(), sin(a).toFloat()) * h * .175f,
            )
        }
        drawCircle(Color(0xFFFFBE4D), h * .129f, bud)
    }
    for (i in 0 until 23) {
        val x = (i * 137.5f + 12f) % 400f
        val y = 188f + sin(x * .008f) * 26f + (i * 7 % 13)
        val root = Offset(x, y)
        drawLine(Color(0x9CDEF7C1), root, root + Offset(2f, -3.5f), 1.5f, StrokeCap.Round)
        if (i % 3 != 0)
            drawLine(Color(0xADDEF7C1), root, root + Offset(-2f, -2f), 1.4f, StrokeCap.Round)
    }
    flower(59f, 207f, 15f)
    flower(80f, 214f, 22f)
    flower(104f, 214f, 12f)
    flower(229f, 211f, 12f)
    flower(342f, 211f, 14f)
    flower(359f, 208f, 21f)
    flower(376f, 211f, 12f)
    hill(0xFF318D71, 191f) {
        cubicTo(65f, 202f, 125f, 240f, 218f, 233f)
        cubicTo(312f, 222f, 335f, 228f, 400f, 197f)
    }
    hill(0xFFF8F9F7, 207f) { cubicTo(101f, 242f, 253f, 266f, 400f, 211f) }
}
