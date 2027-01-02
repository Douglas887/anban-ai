package com.anban.app

import android.app.Application
import android.os.Bundle
import androidx.activity.*
import androidx.activity.compose.setContent
import androidx.compose.animation.core.*
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.compose.*
import androidx.room.Room
import com.anban.data.*
import com.anban.database.Recovery
import com.anban.datastore.LocalStore
import com.anban.designsystem.*
import com.anban.model.*
import com.anban.network.*
import com.anban.network.Op.*
import dagger.hilt.android.*
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

@HiltAndroidApp class Anban : Application()

@Singleton
class Container @Inject constructor(app: Application) {
    internal val version = app.version()
    val updates = app.directUpdates(version.code)
    internal val market = if (!demo && !BuildConfig.DEBUG && updates == null) MarketUpdates(app) else null
    private val local = LocalStore(app)
    private val db =
        if (demo) Room.inMemoryDatabaseBuilder(app, Recovery::class.java).build()
        else Room.databaseBuilder(app, Recovery::class.java, "recovery.db").build()
    val repository = Repository(source(local), db.tasks(), local, app)
}

@HiltViewModel
class AppModel @Inject constructor(val container: Container) : ClientModel(container.repository)

@AndroidEntryPoint
class MainActivity : ComponentActivity() {
    private val vm by viewModels<AppModel>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            AnbanTheme {
                val container = vm.container
                Root(vm, container)
                container.updates?.let { UpdateHost(it, container.version, this) }
            }
        }
    }
}

private val tabs = listOf("chat", "explore", "schedule", "health", "profile")
private val labels = listOf("陪伴", "探索", "日程", "状态", "我的")
private val icons =
    listOf(
        Icons.Outlined.ChatBubbleOutline,
        Icons.Outlined.Explore,
        Icons.Outlined.CalendarMonth,
        Icons.Outlined.MonitorHeart,
        Icons.Outlined.PersonOutline,
    )

@Composable
private fun Root(vm: ClientModel, container: Container) {
    val context = LocalContext.current
    val state by vm.state.collectAsStateWithLifecycle()
    key(state.user.str("public_id")) {
        val nav = rememberNavController()
        val workspace = remember { com.anban.chat.ChatWorkspace() }
        val focus = androidx.compose.ui.platform.LocalFocusManager.current
        val tick = selectionTick()
        val keyboardVisible =
            WindowInsets.ime.getBottom(androidx.compose.ui.platform.LocalDensity.current) > 0
        val entry by nav.currentBackStackEntryAsState()
        val route = entry?.destination?.route
        val inside = state.user.isNotEmpty() && !state.guide
        if (state.ready && inside && route in tabs) {
            container.market?.let { MarketReminder(it) }
        }
        val go: (String) -> Unit = { dest ->
            focus.clearFocus()
            if (dest != route)
                nav.navigate(dest) {
                    if (dest == "memory" && route == "feedback")
                        popUpTo("feedback") { inclusive = true }
                    if (dest in tabs) {
                        popUpTo(homeTab) { saveState = route in tabs }
                        restoreState = dest != homeTab
                    }
                    launchSingleTop = true
                }
        }
        val snackbar = remember { SnackbarHostState() }
        LaunchedEffect(state.notice) {
            if (state.notice.isNotBlank()) {
                snackbar.showSnackbar(state.notice)
                vm.notice("")
            }
        }
        val inChat = inside && route == "chat"
        Scaffold(
            snackbarHost = { SnackbarHost(snackbar) },
            topBar = {
                Column(Modifier.fillMaxWidth().background(if (inChat) com.anban.chat.companionSky else paper)) {
                    if (inside || state.guide || !configured)
                        Row(
                            Modifier.statusBarsPadding()
                                .fillMaxWidth()
                                .heightIn(min = 58.dp)
                                .padding(horizontal = 20.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            if (inside && route != null && route !in tabs)
                                IconButton({ nav.popBackStack() }) {
                                    Icon(Icons.AutoMirrored.Filled.ArrowBack, "返回")
                                }
                            Brand(demo)
                            if (homeTab == "health" && route in tabs) Hint("  本机联调")
                            Spacer(Modifier.weight(1f))
                            if (inChat) com.anban.chat.ChatActions(workspace) { go(it) }
                            if (inside && route != "notification")
                                IconButton(
                                    { go("notification") },
                                    modifier =
                                        if (inChat) Modifier.size(48.dp)
                                        else Modifier.size(46.dp)
                                            .background(Color.White, CircleShape)
                                            .border(1.dp, line, CircleShape),
                                ) {
                                    Icon(Icons.Outlined.NotificationsNone, "消息中心", tint = ink)
                                }
                        }
                    Box(Modifier.fillMaxWidth().height(3.dp)) {
                        if (state.busy) LinearProgressIndicator(Modifier.fillMaxSize())
                    }
                }
            },
            bottomBar = {
                if (inside && route in tabs && !keyboardVisible)
                    Column {
                        val status = state.action.str("status")
                        if (status == "paused" || status == "running") {
                            Row(
                                Modifier.fillMaxWidth()
                                    .background(sage)
                                    .clickable(enabled = !state.busy) { go("action") }
                                    .padding(horizontal = 20.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Icon(Icons.Outlined.Timer, null, tint = pine)
                                Text(
                                    if (status == "running") "行动计时中" else "行动已暂停",
                                    Modifier.weight(1f),
                                )
                                Text("返回计时", color = pine)
                                Icon(Icons.Filled.ChevronRight, null, tint = pine)
                            }
                        }
                        NavigationBar(containerColor = Color.White, tonalElevation = 0.dp) {
                            tabs.forEachIndexed { i, target ->
                                NavigationBarItem(
                                    route == target,
                                    {
                                        if (route != target) {
                                            tick()
                                            go(target)
                                        }
                                    },
                                    icon = { Icon(icons[i], null, Modifier.size(24.dp)) },
                                    colors =
                                        NavigationBarItemDefaults.colors(
                                            selectedIconColor = pine,
                                            selectedTextColor = pine,
                                            indicatorColor = sage,
                                            unselectedIconColor = muted,
                                            unselectedTextColor = muted,
                                        ),
                                    label = { Text(labels[i]) },
                                )
                            }
                        }
                    }
            },
        ) { padding ->
            Box(
                Modifier.padding(padding).consumeWindowInsets(padding).imePadding().fillMaxSize(),
                contentAlignment = Alignment.Center,
            ) {
                when {
                    !configured -> Page("服务尚未配置", "当前联调版缺少业务后端地址。") {}
                    !state.ready -> CircularProgressIndicator()
                    state.user.isEmpty() -> com.anban.auth.Auth(
                        vm, demo, container.updates,
                        openMarket = container.market?.let { market -> { market.open(context) } },
                    )
                    state.guide -> com.anban.onboarding.Guide(vm)
                    else ->
                        NavHost(
                            nav,
                            startDestination = homeTab,
                            enterTransition = {
                                fadeIn(tween(210)) + slideInVertically(tween(225)) { it / 44 }
                            },
                            exitTransition = { fadeOut(tween(135)) },
                        ) {
                            composable("chat") { com.anban.chat.Chat(vm, go, workspace) }
                            composable("explore") { com.anban.explore.Explore(vm, go) }
                            composable("action") { com.anban.action.Action(vm, go) }
                            composable("feedback") { com.anban.feedback.Feedback(vm, go) }
                            composable("memory") { com.anban.memory.Memory(vm, go) }
                            composable("profile") { com.anban.profile.Profile(vm, go) }
                            composable("about") { About(container.version, container.updates, container.market) }
                            composable("health") { com.anban.health.Health(vm) }
                            composable("schedule") { com.anban.schedule.Schedule(vm) }
                            composable("timetable") {
                                com.anban.schedule.Schedule(vm, showTimetable = true)
                            }
                            composable("edit-profile") {
                                com.anban.profile.Profile(vm, go, editBasics = true)
                            }
                            composable("notification") {
                                com.anban.notification.Notices(vm, go, demo) { room, message ->
                                    workspace.openMessage(room, message)
                                    go("chat")
                                }
                            }
                        }
                }
            }
        }
    }
}
