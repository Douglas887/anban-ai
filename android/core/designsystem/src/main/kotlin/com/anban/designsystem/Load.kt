package com.anban.designsystem

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.anban.data.*
import com.anban.designsystem.*
import com.anban.model.*
import com.anban.network.*
import com.anban.network.Op.*
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

@Composable
fun Load(
    vm: ClientModel,
    op: Op,
    id: String = "",
    query: Map<String, String> = emptyMap(),
    refreshKey: Int = 0,
    content: @Composable (JsonElement) -> Unit,
) {
    val state by vm.state.collectAsStateWithLifecycle()
    var result by remember(op, id, query) { mutableStateOf<JsonElement?>(null) }
    var error by remember(op, id, query) { mutableStateOf("") }
    LaunchedEffect(state.revision, op, id, query, refreshKey) {
        error = ""
        try {
            result = vm.repo.get(op, id, query)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (e is com.anban.common.ApiError && e.code in setOf(10001, 10002, 10004)) vm.failed(e)
            error = if (e is com.anban.common.ApiError) e.message.orEmpty() else "加载失败"
            result = null
        }
    }
    if (error.isNotBlank()) Link("$error · 重试") { vm.refresh() }
    else
        result?.let { current ->
            val page = current as? Obj
            val next =
                when {
                    page == null -> null
                    page.flag("has_more") && page.str("next_cursor").isNotEmpty() ->
                        "cursor" to page.str("next_cursor")
                    page.num("page") in 1 until page.num("total_pages") ->
                        "page" to (page.num("page") + 1).toString()
                    else -> null
                }
            val scope = rememberCoroutineScope()
            var loading by remember { mutableStateOf(false) }
            @Composable
            fun More() {
                if (next != null)
                    Link(if (loading) "正在加载…" else "加载更多", !loading) {
                        loading = true
                        scope.launch {
                            try {
                                val additional = vm.repo.get(op, id, query + next).obj()
                                if (result === current)
                                    result =
                                        additional.with(
                                            "items" to
                                                (current.rows() + additional.rows()).distinctBy {
                                                    it.id.ifBlank { it.toString() }
                                                }
                                        )
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                vm.failed(e)
                            } finally {
                                loading = false
                            }
                        }
                    }
            }
            if (op == Op.getConversationsIdMessages) More()
            content(current)
            if (op != Op.getConversationsIdMessages) More()
        } ?: LinearProgressIndicator()
}

@Composable
fun Picture(
    vm: ClientModel,
    file: String,
    modifier: Modifier = Modifier.fillMaxWidth().heightIn(max = 230.dp),
) {
    Load(vm, getFilesIdAccess, file) { result ->
        val image =
            remember(result) {
                val url = result.obj().str("url")
                if (url.startsWith("data:image/"))
                    android.util.Base64.decode(url.substringAfter(','), 2)
                else url.takeIf { it.startsWith("https://") }
            }
        coil.compose.AsyncImage(image, "图片", modifier)
    }
}

@Composable
fun Attachments(vm: ClientModel, ids: List<String>, remove: (String) -> Unit) {
    if (ids.isNotEmpty())
        Row(
            Modifier.horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            ids.forEachIndexed { i, id ->
                key(id) {
                    Column {
                        Picture(vm, id, Modifier.size(64.dp))
                        Link("移除第 ${i+1} 张") { remove(id) }
                    }
                }
            }
        }
}
