package com.anban.designsystem

import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anban.data.ClientModel
import com.anban.model.*
import com.anban.network.Op.getGrowthOverview

// Local visual milestones derived from Growth. Server-issued badges remain in action history.
private data class Milestone(
    val goal: Int,
    val name: String,
    val icon: ImageVector,
    val color: Color,
)

private val milestones =
    listOf(
        Milestone(1, "初出发", Icons.Rounded.Eco, Color(0xFF168269)),
        Milestone(3, "寻路者", Icons.Rounded.Explore, Color(0xFF2678A0)),
        Milestone(5, "追光者", Icons.Rounded.WbSunny, Color(0xFFBC6915)),
        Milestone(10, "林间客", Icons.Rounded.Forest, Color(0xFF356A52)),
        Milestone(20, "观星者", Icons.Rounded.AutoAwesome, Color(0xFF7260AC)),
        Milestone(30, "登峰者", Icons.Rounded.Landscape, Color(0xFFB9503B)),
    )

@Composable
fun ExplorationProgress(vm: ClientModel, celebrating: Boolean = false) {
    Load(vm, getGrowthOverview) { data ->
        val count = data.obj().num("completed")
        val earned = milestones.firstOrNull { celebrating && it.goal == count }
        val next = milestones.firstOrNull { it.goal > count }
        val goal = earned ?: next
        val title =
            when {
                !celebrating -> "探索足迹"
                count == 0 -> "本次探索已完成"
                earned != null -> "点亮「${earned.name}」"
                else -> "探索完成  +1"
            }
        val caption =
            when {
                next == null -> "已集齐全部 6 枚足迹"
                celebrating && count == 0 -> "等待更新累计次数"
                earned != null -> "已完成第 $count 次探索"
                count == 0 -> "完成 1 次点亮「${next.name}」"
                else -> "还差 ${next.goal - count} 次点亮「${next.name}」"
            }
        var open by rememberSaveable { mutableStateOf(false) }
        val tick = selectionTick()
        val fill = if (goal == null) 1f else count.toFloat() / goal.goal
        val progress =
            remember(count) {
                Animatable(
                    if (celebrating && goal != null && count > 0) (count - 1f) / goal.goal else 0f
                )
            }
        LaunchedEffect(progress, fill) { progress.animateTo(fill, tween(740, 100)) }
        Box(
            Modifier.fillMaxWidth()
                .clip(panelShape)
                .background(Brush.horizontalGradient(listOf(Color(0xFFE2F5EA), Color(0xFFD4F1EF))))
                .clickable(role = Role.Button, onClickLabel = "查看足迹图鉴") {
                    tick()
                    open = true
                }
        ) {
            TrailLandscape(Modifier.matchParentSize(), showFlag = earned == null)
            Column(
                Modifier.fillMaxWidth(.58f).padding(start = 18.dp, top = 15.dp, bottom = 15.dp),
                verticalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        if (celebrating) Icons.Rounded.Stars else Icons.Rounded.Route,
                        null,
                        Modifier.size(18.dp),
                        tint = pine,
                    )
                    Spacer(Modifier.width(5.dp))
                    Text(
                        title,
                        fontSize = 15.sp,
                        lineHeight = 21.sp,
                        color = pine,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    Icon(Icons.Rounded.ChevronRight, null, Modifier.size(18.dp), tint = pine)
                }
                Row(verticalAlignment = Alignment.Bottom) {
                    Text(
                        count.toString(),
                        Modifier.alignByBaseline(),
                        fontSize = 34.sp,
                        lineHeight = 40.sp,
                        color = ink,
                        fontWeight = FontWeight.Bold,
                    )
                    Text(
                        if (goal == null) " 次" else "  /  ${goal.goal} 次",
                        Modifier.alignByBaseline(),
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Medium,
                        color = Color(0xFF416B60),
                    )
                }
                LinearProgressIndicator(
                    progress = { progress.value },
                    modifier = Modifier.fillMaxWidth(.94f).height(7.dp).clip(CircleShape),
                    color = pine,
                    trackColor = Color(0xFFC0DFD3),
                    gapSize = 0.dp,
                    drawStopIndicator = {},
                )
                Text(
                    caption,
                    Modifier.padding(top = 3.dp),
                    color = Color(0xFF315D53),
                    fontSize = 13.sp,
                    lineHeight = 19.sp,
                )
            }
            if (earned != null) {
                val scale = remember(earned) { Animatable(0f) }
                LaunchedEffect(scale) { scale.animateTo(1f, spring(.56f, 160f)) }
                Box(
                    Modifier.align(Alignment.CenterEnd).fillMaxWidth(.37f),
                    contentAlignment = Alignment.Center,
                ) {
                    Medal(earned, true, Modifier.scale(scale.value))
                }
            }
        }
        if (open) CollectionSheet(count, data.obj().num("active_days")) { open = false }
    }
}

@Composable
private fun Medal(item: Milestone, lit: Boolean, modifier: Modifier = Modifier) {
    val color = if (lit) item.color else Color(0xFF859892)
    Box(
        modifier
            .size(68.dp)
            .background(if (lit) Color.White else Color(0xFFF0F4F2), CircleShape)
            .border(2.dp, color.copy(alpha = if (lit) .45f else .12f), CircleShape)
            .padding(6.dp)
            .background(if (lit) color else Color(0xFFE3EBE7), CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Icon(item.icon, null, Modifier.size(31.dp), tint = if (lit) Color.White else color)
        if (lit)
            Icon(
                Icons.Rounded.CheckCircle,
                null,
                Modifier.align(Alignment.BottomEnd)
                    .offset(5.dp, 5.dp)
                    .size(20.dp)
                    .background(Color.White, CircleShape),
                tint = color,
            )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun CollectionSheet(count: Int, days: Int, close: () -> Unit) {
    val lit = milestones.count { count >= it.goal }
    ModalBottomSheet(
        onDismissRequest = close,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = Color.White,
    ) {
        Column(
            Modifier.fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(start = 20.dp, end = 20.dp, bottom = 24.dp)
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Title("足迹图鉴")
                Spacer(Modifier.weight(1f))
                Text("已点亮 $lit / ${milestones.size}", color = pine, fontWeight = FontWeight.Bold)
            }
            Hint("累计完成 $count 次  ·  活跃 $days 天")
            milestones.chunked(3).forEach { group ->
                Row(Modifier.padding(top = 24.dp)) {
                    group.forEach { item ->
                        val unlocked = count >= item.goal
                        Column(
                            Modifier.weight(1f),
                            horizontalAlignment = Alignment.CenterHorizontally,
                        ) {
                            Medal(item, unlocked)
                            Spacer(Modifier.height(8.dp))
                            Text(
                                item.name,
                                color = if (unlocked) ink else muted,
                                fontWeight = FontWeight.Bold,
                            )
                            Text(
                                if (unlocked) "${item.goal} 次 · 已点亮" else "完成 ${item.goal} 次",
                                color = if (unlocked) item.color else muted,
                                fontSize = 12.sp,
                            )
                        }
                    }
                }
            }
            Spacer(Modifier.height(24.dp))
            Hint("每次确认完成行动都会留下足迹。无需连续打卡，按自己的节奏来。")
            Spacer(Modifier.height(16.dp))
            Primary("收起图鉴", click = close)
        }
    }
}
