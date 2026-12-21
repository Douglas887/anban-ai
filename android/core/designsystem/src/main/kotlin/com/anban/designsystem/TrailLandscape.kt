package com.anban.designsystem

import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.*

// Keep the trail anchored at the lower right when the caption wraps.
@Composable
internal fun TrailLandscape(modifier: Modifier, showFlag: Boolean) {
    Canvas(modifier) {
        val unit = minOf(size.width * .47f / 160f, size.height / 140f)
        withTransform({
            translate(size.width - 160 * unit, size.height - 140 * unit)
            scale(unit, unit, Offset.Zero)
        }) {
            fun shape(rgb: Long, path: Path.() -> Unit) = drawPath(Path().apply(path), Color(rgb))
            if (showFlag) {
                val sun = Offset(112f, 44f)
                drawCircle(Color(0xFFFFE7AE), 26f, sun)
                drawCircle(Color(0xFFFFC55F), 20f, sun)
                drawLine(Color.White, Offset(119f, 39f), Offset(153f, 39f), 3f, StrokeCap.Round)
                drawLine(Color.White, Offset(138f, 45f), Offset(146f, 45f), 2f, StrokeCap.Round)
            } else {
                for ((x, y) in listOf(129f to 19f, 140f to 35f, 46f to 58f)) {
                    shape(0xFFFFB53A) {
                        moveTo(x, y - 7)
                        quadraticTo(x + 1, y, x + 6, y)
                        quadraticTo(x + 1, y, x, y + 7)
                        quadraticTo(x - 1, y, x - 6, y)
                        quadraticTo(x - 1, y, x, y - 7)
                    }
                }
            }
            for ((x, y) in listOf(42f to 38f, 58f to 26f)) {
                drawPath(
                    Path().apply {
                        moveTo(x, y)
                        quadraticTo(x + 4, y, x + 6, y + 4)
                        quadraticTo(x + 8, y - 1, x + 13, y - 2)
                    },
                    Color(0xFF548E80),
                    style = Stroke(1.6f, cap = StrokeCap.Round),
                )
            }
            shape(0xFFA7D9CA) {
                moveTo(0f, 141f)
                cubicTo(20f, 120f, 36f, 86f, 57f, 65f)
                quadraticTo(63f, 59f, 70f, 66f)
                lineTo(90f, 80f)
                lineTo(148f, 48f)
                lineTo(161f, 58f)
                lineTo(161f, 141f)
                close()
            }
            shape(0xFF79C3A6) {
                moveTo(0f, 141f)
                cubicTo(37f, 108f, 80f, 56f, 109f, 61f)
                quadraticTo(127f, 64f, 162f, 95f)
                lineTo(162f, 141f)
                close()
            }
            if (showFlag) {
                drawLine(ink, Offset(105f, 61f), Offset(105f, 35f), 1.7f, StrokeCap.Round)
                shape(0xFFE9643A) {
                    moveTo(106f, 35f)
                    lineTo(124f, 41f)
                    lineTo(106f, 47f)
                    close()
                }
            }
            shape(0xFF32977E) {
                moveTo(0f, 141f)
                cubicTo(65f, 119f, 72f, 81f, 162f, 72f)
                lineTo(162f, 141f)
                close()
            }
            shape(0xFF146957) {
                moveTo(37f, 141f)
                quadraticTo(123f, 120f, 162f, 96f)
                lineTo(162f, 141f)
                close()
            }
            shape(0xFFFFF1CA) {
                moveTo(106f, 62f)
                cubicTo(61f, 83f, 152f, 75f, 97f, 99f)
                cubicTo(48f, 120f, 143f, 113f, 96f, 141f)
                lineTo(60f, 141f)
                cubicTo(132f, 118f, 21f, 120f, 95f, 95f)
                cubicTo(144f, 79f, 59f, 81f, 106f, 62f)
            }
            fun tree(x: Float, y: Float, h: Float, color: Long) {
                drawLine(Color(color), Offset(x, y), Offset(x, y - h), 1.6f)
                for (i in 0..2) {
                    val top = y - h + i * h * .2f
                    val width = (.13f + .036f * i) * h
                    shape(color) {
                        moveTo(x, top)
                        lineTo(x - width, top + h * .47f)
                        lineTo(x + width, top + h * .47f)
                        close()
                    }
                }
            }
            tree(65f, 97f, 22f, 0xFF29856A)
            tree(50f, 108f, 34f, 0xFF176C59)
            tree(132f, 118f, 35f, 0xFF155E51)
            tree(149f, 123f, 58f, 0xFF104F44)
            for ((x, y) in
                listOf(49f to 130f, 54f to 125f, 122f to 130f, 129f to 126f, 139f to 132f)) {
                drawCircle(Color(0xFFFFD780), 1.6f, Offset(x, y))
            }
        }
    }
}
