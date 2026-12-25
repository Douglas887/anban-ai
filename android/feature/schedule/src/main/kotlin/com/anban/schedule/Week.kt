package com.anban.schedule

import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.style.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anban.designsystem.*
import java.time.LocalDate

internal fun chooseDay(
    context: android.content.Context,
    d: LocalDate,
    select: (LocalDate) -> Unit,
) {
    android.app
        .DatePickerDialog(
            context,
            { _, y, m, day -> select(LocalDate.of(y, m + 1, day)) },
            d.year,
            d.monthValue - 1,
            d.dayOfMonth,
        )
        .show()
}

@Composable
internal fun Week(selected: LocalDate, change: (LocalDate) -> Unit) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val today = LocalDate.now()
    val tick = selectionTick()
    Panel {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconButton({ change(selected.minusWeeks(1)) }) {
                Icon(Icons.Rounded.ChevronLeft, "上一周")
            }
            Text(
                "${selected.year} 年 ${selected.monthValue} 月",
                Modifier.weight(1f)
                    .clickable { chooseDay(context, selected, change) }
                    .heightIn(min = 44.dp)
                    .padding(vertical = 10.dp),
                fontWeight = FontWeight.Bold,
                textAlign = TextAlign.Center,
            )
            IconButton({ change(selected.plusWeeks(1)) }) {
                Icon(Icons.Rounded.ChevronRight, "下一周")
            }
        }
        Row(
            Modifier.fillMaxWidth().pointerInput(selected) {
                var delta = 0f
                detectHorizontalDragGestures(
                    onDragStart = { delta = 0f },
                    onDragEnd = {
                        if (kotlin.math.abs(delta) > 48.dp.toPx()) {
                            tick()
                            change(if (delta < 0) selected.plusWeeks(1) else selected.minusWeeks(1))
                        }
                    },
                ) { _, dx ->
                    delta += dx
                }
            }
        ) {
            val monday = selected.minusDays(selected.dayOfWeek.value - 1L)
            "一二三四五六日"
                .forEachIndexed { i, c ->
                    val day = monday.plusDays(i.toLong())
                    val chosen = selected == day
                    val tint by
                        animateColorAsState(if (chosen) pine else Color.Transparent, label = "day")
                    val fg by
                        animateColorAsState(if (chosen) Color.White else ink, label = "day label")
                    Column(
                        Modifier.weight(1f)
                            .clip(RoundedCornerShape(20.dp))
                            .background(tint)
                            .selectable(chosen, role = Role.RadioButton) {
                                if (!chosen) {
                                    tick()
                                    change(day)
                                }
                            }
                            .padding(vertical = 10.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(c.toString(), fontSize = 12.sp, color = fg)
                        Text(day.dayOfMonth.toString(), color = fg, fontWeight = FontWeight.Bold)
                        Box(
                            Modifier.size(5.dp)
                                .background(
                                    if (day == today) Color(0xffffb354) else Color.Transparent,
                                    CircleShape,
                                )
                        )
                    }
                }
        }
    }
}
