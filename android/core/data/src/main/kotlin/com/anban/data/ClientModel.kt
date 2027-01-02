package com.anban.data

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.anban.common.ApiError
import com.anban.database.Pending
import com.anban.model.*
import com.anban.network.*
import com.anban.network.Op.*
import java.io.IOException
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

data class ActionPlan(val title: String, val minutes: Int)

data class ScreenState(
    val ready: Boolean = false,
    val user: Obj = empty,
    val guide: Boolean = false,
    val revision: Int = 0,
    val busy: Boolean = false,
    val notice: String = "",
    val task: Pending? = null,
    val queued: List<Pending> = emptyList(),
    val answer: Answer = Answer(),
    val interrupted: Boolean = false,
    val lastAnswerAt: Long? = null,
    val action: Obj = empty,
    val actionUpdatedAt: Long = 0L,
    val plan: ActionPlan? = null,
    val favorites: Map<String, Obj> = emptyMap(),
    val handled: Map<String, String> = emptyMap(),
    val feedback: Obj = empty,
)

open class ClientModel(val repo: Repository) : ViewModel() {
    private val mutable = MutableStateFlow(ScreenState())
    val state = mutable.asStateFlow()
    private var stream: Job? = null
    private var startupSync: Job? = null
    // Keep only the field names and request key for an uncertain write, never the preview contents.
    private val pendingDecisions = mutableMapOf<String, CallSpec>()

    private fun change(f: (ScreenState) -> ScreenState) = mutable.update(f)

    fun refresh() = change { it.copy(revision = it.revision + 1) }

    fun notice(text: String) = change { it.copy(notice = text) }

    fun guided() = change { it.copy(guide = false) }

    fun action(data: Obj, plan: ActionPlan? = null) = change {
        it.copy(
            action = data,
            actionUpdatedAt = android.os.SystemClock.elapsedRealtime(),
            plan = plan ?: it.plan?.takeIf { _ -> it.action.id == data.id },
        )
    }

    fun handled(id: String, label: String) = change {
        it.copy(handled = it.handled + (id to label))
    }

    fun decidePreview(key: String, next: CallSpec) {
        if (key in state.value.handled) return
        run {
            val request =
                pendingDecisions[key]?.takeIf {
                    it.op == next.op && it.id == next.id && it.body == next.body
                } ?: next
            pendingDecisions[key] = request
            try {
                api.call(request)
                val label = if (request.op == postMessageActionsIdConfirm) "已确认" else "已拒绝"
                handled(key, label)
                notice(label)
                pendingDecisions.remove(key)
            } catch (e: ApiError) {
                if (e.code !in setOf(15001, 15005, 14001, 14002, 16001, 90004, 90005, 90006))
                    throw e
                pendingDecisions.remove(key)
                handled(key, "预览已失效，请重新发起")
                notice("内容或权限已变化，请重新获取预览")
            }
        }
    }

    fun favorite(id: String, activity: Obj?) = change {
        it.copy(
            favorites = if (activity == null) it.favorites - id else it.favorites + (id to activity)
        )
    }

    fun feedback(data: Obj) = change { it.copy(feedback = data) }

    init {
        run {
            val saved = api.restore()
            if (saved != null) {
                val user = get(getAuthMe).obj()
                activate(saved.with("user" to user))
            }
        }
    }

    suspend fun activate(session: Obj) {
        val user = session.child("user")
        val pending =
            repo.tasks.find(user.str("public_id")).filter {
                it.kind == "chat" || it.kind.startsWith("chat:")
            }
        change {
            it.copy(user = user, guide = session.child("onboarding").str("status") == "pending")
        }
        change { it.copy(queued = pending.drop(1)) }
        pending.firstOrNull()?.let { watch(it) }
        startupSync?.cancel()
        startupSync =
            viewModelScope.launch {
                val huawei = HuaweiSync(repo.api)
                try {
                    if (huawei.status().str("status") == "active") {
                        huawei.start(startup = true)
                        refresh()
                    }
                } catch (e: ApiError) {
                    if (e.code in setOf(10001, 10002, 10004)) failed(e)
                    else if (e.code == 12003) notice("已授权，健康数据同步暂未开放")
                    else if (e.code == 12005) refresh() else notice(e.message.orEmpty())
                } catch (_: IOException) {
                    notice("暂时无法检查同步，请在状态页刷新")
                }
            }
    }

    suspend fun reset() =
        withContext(NonCancellable) {
            stream?.cancel()
            startupSync?.cancel()
            repo.api.clear()
            repo.tasks.clear()
            pendingDecisions.clear()
            mutable.value = ScreenState(ready = true)
        }

    fun run(block: suspend Repository.() -> Unit) {
        if (state.value.busy) return
        change { it.copy(busy = true, notice = "") }
        viewModelScope.launch {
            try {
                repo.block()
                refresh()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                failed(e)
            } finally {
                change { it.copy(busy = false, ready = true) }
            }
        }
    }

    suspend fun failed(e: Exception) {
        val code = (e as? ApiError)?.code
        if (code in setOf(10002, 10004, 10001)) reset()
        if (code in setOf(90004, 15001, 14001, 16001)) refresh()
        notice(
            when (e) {
                is UploadPermitExpired -> "上传许可已过期，请重新选择图片"
                is ApiError ->
                    e.message.orEmpty() + if (e.requestId.isBlank()) "" else " · ${e.requestId}"
                is IOException -> "连接中断，请检查网络后重试"
                else -> "请核对输入或服务配置后重试"
            }
        )
    }

    suspend fun generate(conversation: String, generation: Obj, interrupt: Boolean = false) {
        val task =
            Pending(
                state.value.user.str("public_id"),
                "chat:" + generation.id,
                conversation,
                generation.id,
            )
        repo.tasks.register(task, interrupt)
        if (interrupt) {
            stream?.cancel()
            change { it.copy(queued = it.queued.filterNot { q -> q.resource == conversation }) }
        }
        if (interrupt || state.value.task == null) watch(task)
        else if (state.value.task != task && task !in state.value.queued)
            change { it.copy(queued = it.queued + task) }
    }

    private fun advance(task: Pending, completed: Boolean = false) {
        if (state.value.task != task) return
        val next = state.value.queued.firstOrNull()
        change {
            it.copy(
                task = null,
                queued = it.queued.drop(1),
                lastAnswerAt =
                    if (completed) android.os.SystemClock.elapsedRealtime() else it.lastAnswerAt,
                revision = it.revision + 1,
                interrupted = false,
            )
        }
        if (next != null) watch(next)
    }

    fun watch(task: Pending) {
        stream?.cancel()
        change { it.copy(task = task, answer = Answer(), interrupted = false) }
        stream =
            viewModelScope.launch {
                try {
                    repo.follow(task) { a -> change { it.copy(answer = a) } }
                    if (state.value.answer.status == "error") notice("回答已中断，可以重新生成")
                    advance(task, completed = state.value.answer.status == "done")
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    if ((e as? ApiError)?.code in setOf(90005, 90006, 15005)) {
                        repo.tasks.finish(task.owner, task.task)
                        advance(task)
                    } else change { it.copy(interrupted = true) }
                    failed(e)
                }
            }
    }
}
