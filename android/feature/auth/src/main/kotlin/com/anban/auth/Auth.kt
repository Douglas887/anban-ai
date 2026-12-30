package com.anban.auth

import androidx.compose.animation.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.*
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.anban.data.*
import com.anban.designsystem.*
import com.anban.model.*
import com.anban.network.*
import com.anban.network.Op.*
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

@Composable
fun Auth(
    vm: ClientModel,
    demo: Boolean,
    updates: AppUpdates? = null,
    openMarket: (() -> Unit)? = null,
) {
    var register by remember { mutableStateOf(true) }
    var name by remember { mutableStateOf(if (demo) "student01" else "") }
    var password by remember { mutableStateOf(if (demo) "DemoOnly123" else "") }
    var accept by remember { mutableStateOf(false) }
    val uri = LocalUriHandler.current
    val valid = name.matches(Regex("[A-Za-z][A-Za-z0-9_]{3,31}"))
    val state by vm.state.collectAsStateWithLifecycle()
    val focus = LocalFocusManager.current
    Box(Modifier.fillMaxSize().background(Color.White), contentAlignment = Alignment.TopCenter) {
        Column(
            Modifier.widthIn(max = 520.dp)
                .fillMaxSize()
                .statusBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 26.dp, vertical = 16.dp)
        ) {
            Brand(demo)
            Column(
                Modifier.fillMaxWidth().padding(top = 38.dp, bottom = 24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                CompanionMark(Modifier.size(76.dp))
                Spacer(Modifier.height(3.dp))
                Crossfade(register, label = "auth title") { Title(if (it) "创建账号" else "欢迎回来") }
                Hint(
                    if (demo) "已填入演示账号，请勿使用真实信息。"
                    else if (register) "用账号和密码开始，其他信息可以稍后填写。" else "登录后，继续上次的对话。"
                )
            }
            Column(
                Modifier.fillMaxWidth().animateContentSize(),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Field("账号", name, ime = ImeAction.Next) { name = it }
                if (!valid) Hint("4–32 位，以英文字母开头，可用数字和下划线")
                Field("密码", password, true) { password = it }
                if (!demo && password.length !in 8..128) Hint("密码需为 8–128 个字符")
                if (register || updates != null)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Row(
                            Modifier.heightIn(min = 48.dp)
                                .toggleable(
                                    accept,
                                    role = Role.Checkbox,
                                    onValueChange = {
                                        accept = it
                                        updates?.consent(it)
                                    },
                                )
                                .padding(start = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Checkbox(accept, null)
                            Spacer(Modifier.width(10.dp))
                            Text("已阅读并同意", fontSize = 14.sp)
                        }
                        Link("隐私政策") { uri.openUri("https://douglas887.github.io/anban-ai/") }
                    }
                Primary(
                    if (state.busy) "请稍候…" else if (register) "注册并进入" else "登录",
                    !state.busy && (!register || accept) && valid && password.length in 8..128,
                ) {
                    focus.clearFocus()
                    vm.run {
                        val body =
                            obj(
                                "username" to name.lowercase(),
                                "password" to password,
                                "device_id" to local.device(),
                                "device_name" to android.os.Build.MODEL,
                            )
                        val session =
                            if (register)
                                send(
                                    postAuthRegister,
                                    body = body.with("agreement_accepted" to true),
                                )
                            else send(postAuthLogin, body = body)
                        vm.activate(session)
                    }
                }
                Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                    Link(if (register) "已有账号，去登录" else "注册新账号", !state.busy) {
                        focus.clearFocus()
                        register = !register
                    }
                }
                if (openMarket != null) {
                    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                        Link("去应用商店检查更新", !state.busy) { openMarket() }
                    }
                }
            }
        }
    }
}
