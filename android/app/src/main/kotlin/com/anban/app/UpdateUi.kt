package com.anban.app

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.text.format.Formatter
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.anban.data.*
import com.anban.designsystem.*

@Composable
internal fun About(version: AppVersion, updates: AppUpdates?, market: MarketUpdates?) {
    val uri = LocalUriHandler.current
    Page("关于安伴") {
        Panel {
            Column(
                Modifier.fillMaxWidth().padding(vertical = 18.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                CompanionMark(Modifier.size(76.dp))
                Heading("安伴")
                Hint("当前版本 $version")
            }
            if (market != null) {
                MarketSettings(market)
            } else if (updates != null) {
                val state by updates.state.collectAsStateWithLifecycle()
                var agreed by remember { mutableStateOf(updates.consent) }
                if (!agreed) {
                    Hint("同意隐私政策后可检查更新。仅发送平台、分发渠道和版本号。")
                    Link("查看隐私政策") { uri.openUri("https://douglas887.github.io/anban-ai/") }
                }
                Primary(
                    if (!agreed) "同意并检查更新" else if (state.checking) "正在检查…" else "检查更新",
                    !state.checking,
                ) {
                    if (!agreed) {
                        agreed = true
                        updates.consent(true)
                    }
                    updates.checkNow()
                }
            } else Hint(if (demo) "演示版 · 使用模拟数据" else "请通过原安装渠道获取新版")
        }
        Panel {
            Heading("安伴开发团队")
            TeamMember("吴楚阳", "AI 算法与智能服务开发")
            TeamMember("张佐鑫", "Android 客户端开发")
            TeamMember("李冕锟", "后端开发")
        }
    }
}

@Composable
private fun TeamMember(name: String, role: String) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(name, style = MaterialTheme.typography.titleSmall)
        Box(Modifier.weight(1f)) { Hint(role) }
    }
}

@Composable
internal fun UpdateHost(updates: AppUpdates, version: AppVersion, activity: Activity) {
    val state by updates.state.collectAsStateWithLifecycle()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val active by lifecycle.currentStateFlow.collectAsState()
    var waitingForPermission by
        androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf(false) }
    var left by remember { mutableStateOf(state.required) }
    val permission =
        rememberLauncherForActivityResult(StartActivityForResult()) {
            waitingForPermission = false
            left = false
            updates.permissionResult(activity.packageManager.canRequestPackageInstalls())
        }
    LaunchedEffect(active, state.step, state.checking) {
        if (active != Lifecycle.State.RESUMED) {
            if (active == Lifecycle.State.CREATED) left = true
            return@LaunchedEffect
        }
        if (left) {
            left = false
            if (!waitingForPermission) {
                if (state.step == UpdateStep.Install) {
                    // The package became ready in the background. Revalidate before handing it off.
                    updates.ready("")
                    updates.install()
                    return@LaunchedEffect
                }
                updates.onForeground()
            }
        }
        if (state.step != UpdateStep.Install || state.checking) return@LaunchedEffect
        val apk = updates.installationFile() ?: return@LaunchedEffect
        if (!activity.packageManager.canRequestPackageInstalls()) {
            updates.requestPermission()
        } else {
            try {
                activity.startActivity(activity.installIntent(apk))
                updates.ready("若未完成安装，可重新安装")
            } catch (_: Exception) {
                updates.ready("无法打开安装器，请重试")
            }
        }
    }

    if (state.release == null && state.message.isNotEmpty()) {
        AlertDialog(
            onDismissRequest = updates::clearMessage,
            title = { Text("版本更新") },
            text = { Text(state.message) },
            confirmButton = { Link("知道了") { updates.clearMessage() } },
        )
    }
    if (state.release != null) {
        Dialog(
            onDismissRequest = { if (!state.required) updates.cancel() },
            properties =
                DialogProperties(
                    dismissOnBackPress = !state.required,
                    dismissOnClickOutside = false,
                ),
        ) {
            Surface(shape = MaterialTheme.shapes.extraLarge) {
                UpdateContent(
                    state,
                    version,
                    updates,
                    download = { updates.download(activity.metered()) },
                    settings = {
                        try {
                            waitingForPermission = true
                            permission.launch(
                                Intent(
                                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                    Uri.parse("package:${activity.packageName}"),
                                )
                            )
                        } catch (_: Exception) {
                            waitingForPermission = false
                            updates.ready("无法打开设置，请在系统设置中允许安伴安装应用")
                        }
                    },
                    exit = {
                        updates.cancel()
                        activity.finishAndRemoveTask()
                    },
                )
            }
        }
    }
}

@Composable
private fun UpdateContent(
    state: UpdateState,
    version: AppVersion,
    updates: AppUpdates,
    download: () -> Unit,
    settings: () -> Unit,
    exit: () -> Unit,
) {
    val release = state.release ?: return
    val bytes = Formatter.formatFileSize(LocalContext.current, release.bytes)
    Column(
        Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(22.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            CompanionMark(Modifier.size(44.dp))
            Column {
                Heading(if (state.required) "请更新后继续使用" else "发现新版本")
                Hint("当前版本 $version")
            }
        }
        Panel(sage) {
            Heading("安伴 ${release.name} (${release.code})")
            release.notes.forEach { Text("•  $it") }
            Hint("$bytes · 建议使用 Wi-Fi 下载")
        }
        if (state.message.isNotBlank()) Hint(state.message)
        val busy = state.step == UpdateStep.Download || state.step == UpdateStep.Verify
        if (state.checking) Hint("正在检查版本…")
        else
            when (state.step) {
                UpdateStep.Offer -> Primary("立即更新", click = download)
                UpdateStep.Mobile -> {
                    Text("当前网络可能消耗移动流量，确定下载 $bytes 吗？")
                    Primary("继续下载", click = download)
                    Link("取消下载") { updates.cancel() }
                }
                UpdateStep.Download,
                UpdateStep.Verify -> {
                    if (state.step == UpdateStep.Download) {
                        Text("正在下载  ${state.progress}%")
                        LinearProgressIndicator(
                            progress = { state.progress / 100f },
                            modifier = Modifier.fillMaxWidth(),
                        )
                    } else Hint("正在校验安装包…")
                    Link("取消下载") { updates.cancel() }
                }
                UpdateStep.Ready -> Primary("继续安装") { updates.install() }
                UpdateStep.Permission -> {
                    Text("需要允许安伴安装此来源的应用，才能打开系统安装器。最后一步仍由你确认。")
                    Primary("前往设置", click = settings)
                }
                UpdateStep.Install -> Hint("正在打开系统安装器…")
            }
        if (state.required) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Link("重新检查", !state.checking && !busy) { updates.checkNow() }
                Link("退出应用", click = exit)
            }
        } else if (!busy && state.step != UpdateStep.Mobile)
            Link("稍后再说", !state.checking) { updates.later() }
    }
}
