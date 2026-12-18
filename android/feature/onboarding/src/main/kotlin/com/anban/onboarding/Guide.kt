package com.anban.onboarding

import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.DirectionsWalk
import androidx.compose.material.icons.automirrored.outlined.MenuBook
import androidx.compose.material.icons.outlined.*
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.unit.dp
import com.anban.data.*
import com.anban.designsystem.*
import com.anban.model.*
import com.anban.network.*
import com.anban.network.Op.*
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

@Composable
fun Guide(vm: ClientModel) {
    val state by vm.state.collectAsState()
    var interests by remember { mutableStateOf("") }
    var goal by remember { mutableStateOf("") }
    fun finish(skip: Boolean) =
        vm.run {
            if (!skip) {
                if (interests.isNotBlank())
                    send(
                        putUsersMeInterests,
                        body =
                            obj(
                                "preset_ids" to emptyList<String>(),
                                "custom" to interests.split("、"),
                            ),
                    )
                if (goal.isNotBlank())
                    send(
                        putUsersMeGoals,
                        body = obj("preset_ids" to emptyList<String>(), "custom" to listOf(goal)),
                    )
            }
            send(
                patchUsersMeOnboarding,
                body = obj("status" to if (skip) "skipped" else "completed"),
            )
            vm.guided()
        }
    Page("想怎样度过课间？", "选几个你喜欢的，也可以直接开始聊天。") {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            listOf(
                    listOf("摄影" to Icons.Outlined.PhotoCamera, "音乐" to Icons.Outlined.Headphones),
                    listOf(
                        "阅读" to Icons.AutoMirrored.Outlined.MenuBook,
                        "散步" to Icons.AutoMirrored.Outlined.DirectionsWalk,
                    ),
                    listOf("绘画" to Icons.Outlined.Palette, "运动" to Icons.Outlined.SportsBasketball),
                )
                .forEach { pair ->
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        pair.forEach { (s, icon) ->
                            val current = interests.split("、").filter { it.isNotBlank() }
                            val chosen = s in current
                            val tint by
                                animateColorAsState(
                                    if (chosen) sage else Color.White,
                                    label = "interest",
                                )
                            Row(
                                Modifier.weight(1f)
                                    .clip(RoundedCornerShape(18.dp))
                                    .background(tint)
                                    .border(
                                        1.dp,
                                        if (chosen) pine else line,
                                        RoundedCornerShape(18.dp),
                                    )
                                    .clickable {
                                        interests =
                                            (if (chosen) current - s else current + s).joinToString(
                                                "、"
                                            )
                                    }
                                    .padding(15.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(9.dp),
                            ) {
                                Icon(icon, null, tint = pine)
                                Text(s)
                                if (chosen)
                                    Icon(
                                        Icons.Rounded.Check,
                                        null,
                                        tint = pine,
                                        modifier = Modifier.size(18.dp),
                                    )
                            }
                        }
                    }
                }
        }
        Panel {
            Field("兴趣，用顿号分隔", interests) { interests = it }
            Field("近期想做的事", goal) { goal = it }
            Primary("保存并开始", enabled = !state.busy) { finish(false) }
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                Link("跳过，直接对话", enabled = !state.busy) { finish(true) }
            }
        }
    }
}
