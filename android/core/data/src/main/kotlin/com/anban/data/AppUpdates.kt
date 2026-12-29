package com.anban.data

import com.anban.network.*
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.security.MessageDigest
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

enum class UpdateStep {
    Offer,
    Mobile,
    Download,
    Verify,
    Ready,
    Permission,
    Install,
}

data class UpdateState(
    val release: Release? = null,
    val required: Boolean = false,
    val checking: Boolean = false,
    val step: UpdateStep = UpdateStep.Offer,
    val progress: Int = 0,
    val message: String = "",
)

// Never restore a blocking state from disk. A previous requirement triggers a fresh query only.
data class UpdateHistory(
    val consent: Boolean = false,
    val lastSuccess: Long = 0,
    val autoAfter: Long = 0,
    val retryAfter: Long = 0,
    val snoozedCode: Long = 0,
    val snoozeUntil: Long = 0,
    val recheck: Boolean = false,
    val pending: Long = 0,
    val pendingDigest: String = "",
)

interface UpdateStore {
    var history: UpdateHistory
}

private const val DAY = 86_400_000L
private const val CHECK_FAILED = "暂时无法检查更新，请稍后重试"

class PackageRejected(val reason: String) : Exception()

// Commands are serialized on the app's main scope. Disk and archive work runs on IO.
class AppUpdates(
    private val scope: CoroutineScope,
    private val installed: Long,
    private val api: UpdateService,
    private val store: UpdateStore,
    private val dir: File,
    private val inspect: (File, Long) -> Unit,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val ui = MutableStateFlow(UpdateState())
    val state = ui.asStateFlow()
    private var history by store::history
    val consent
        get() = history.consent

    private var transfer: Job? = null
    private var manual = false
    private var foregroundCheck = false
    private var cached: Release? = null

    private fun file(r: Release) = File(dir, "${r.code}.apk")

    private val pendingAtStart = history.pending.takeIf { it > installed }
    private val cleanup =
        scope.launch(Dispatchers.IO) {
            // Changing the install-source permission can kill the app. Keep only a complete APK.
            dir.listFiles()?.filterNot { it.name == "$pendingAtStart.apk" }?.forEach { it.delete() }
        }

    init {
        val pending = history.pending
        if (pending in 1..installed) {
            history = history.copy(pending = 0, pendingDigest = "", recheck = false)
            ui.value = UpdateState(message = "已更新至当前版本")
        }
        if (consent) checkPolicy(force = history.recheck || pending > installed)
    }

    fun consent(accepted: Boolean) {
        history = history.copy(consent = accepted)
        if (accepted) checkPolicy()
    }

    fun checkNow() = checkPolicy(user = true, force = true)

    fun onForeground() {
        if (!ui.value.required) return
        if (transfer?.isActive == true) foregroundCheck = true else checkPolicy(force = true)
    }

    private fun checkPolicy(
        user: Boolean = false,
        force: Boolean = false,
        install: Boolean = false,
    ) {
        if (!consent || (user && transfer?.isActive == true)) return
        if (ui.value.checking) {
            manual = manual || user
            return
        }
        val time = now()
        if (time < history.retryAfter) {
            if (user || install || ui.value.required)
                ui.update { it.copy(message = "检查过于频繁，请稍后重试") }
            return
        }
        if (
            !force &&
                (time < history.autoAfter ||
                    (history.lastSuccess > 0 && time - history.lastSuccess in 0 until DAY))
        )
            return
        manual = user
        ui.update { it.copy(checking = true, message = "") }
        scope.launch {
            try {
                val policy = api.check(installed)
                if (!consent) {
                    ui.value = UpdateState()
                    return@launch
                }
                val required = policy.status == UpdateStatus.Required
                val target = policy.release
                val resume =
                    target != null &&
                        history.pending == target.code &&
                        history.pendingDigest == target.sha256
                val recovering = cached == null && history.pending > installed
                if (recovering) {
                    cleanup.join()
                    val candidate = File(dir, "${history.pending}.apk")
                    val keep =
                        withContext(Dispatchers.IO) {
                            if (resume && candidate.isFile && candidate.length() == target?.bytes)
                                true
                            else {
                                candidate.delete()
                                false
                            }
                        }
                    // Only Ready. A user action must still verify digest, APK and fresh policy.
                    if (keep) cached = target
                }
                val ready = cached
                val same =
                    ready != null &&
                        target != null &&
                        ready.code == target.code &&
                        ready.sha256 == target.sha256 &&
                        ready.bytes == target.bytes
                if (!same && ready != null) {
                    withContext(Dispatchers.IO) { file(ready).delete() }
                    cached = null
                }
                history =
                    history.copy(
                        lastSuccess = now(),
                        autoAfter = 0,
                        retryAfter = 0,
                        recheck = required,
                        pending = if (resume) history.pending else 0,
                        pendingDigest = if (resume) history.pendingDigest else "",
                    )
                val show =
                    target != null &&
                        (required ||
                            manual ||
                            install ||
                            resume ||
                            ui.value.release != null ||
                            history.snoozedCode != target.code ||
                            now() >= history.snoozeUntil)
                val message =
                    when {
                        target == null && (manual || install || ui.value.required) ->
                            if (policy.status == UpdateStatus.Disabled) "暂未开放更新" else "当前已是最新版本"
                        install && !same -> "版本已变更，请重新确认"
                        same && ui.value.step == UpdateStep.Permission -> "尚未允许安装，可稍后重试"
                        recovering && same -> "已保留安装包，继续时会重新校验"
                        resume && !same -> "上次安装未完成，请重新下载"
                        else -> ""
                    }
                ui.value =
                    UpdateState(
                        release = target.takeIf { show },
                        required = required,
                        step =
                            when {
                                same && install -> UpdateStep.Install
                                same -> UpdateStep.Ready
                                else -> UpdateStep.Offer
                            },
                        message = message,
                    )
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val retry = (e as? RateLimited)?.seconds ?: 0
                val deadline = now() + retry.coerceAtMost((Long.MAX_VALUE - now()) / 1000) * 1000
                history = history.copy(autoAfter = now() + 900_000L, retryAfter = deadline)
                ui.update {
                    it.copy(
                        checking = false,
                        message = if (manual || install || it.required) CHECK_FAILED else "",
                    )
                }
            }
        }
    }

    fun clearMessage() = ui.update { it.copy(message = "") }

    fun later() {
        val s = ui.value
        val release = s.release ?: return
        if (s.required || s.checking || transfer?.isActive == true) return
        history =
            history.copy(
                snoozedCode = release.code,
                snoozeUntil = now() + DAY,
                pending = 0,
                pendingDigest = "",
            )
        ui.value = UpdateState()
    }

    fun download(metered: Boolean) {
        val s = ui.value
        val r = s.release ?: return
        if (
            s.checking ||
                transfer?.isActive == true ||
                s.step !in listOf(UpdateStep.Offer, UpdateStep.Mobile)
        )
            return
        if (metered && s.step != UpdateStep.Mobile) {
            ui.value = s.copy(step = UpdateStep.Mobile, message = "")
            return
        }
        history = history.copy(pending = r.code, pendingDigest = r.sha256)
        ui.value = s.copy(step = UpdateStep.Download, message = "", progress = 0)
        startTransfer(r, true)
    }

    fun install() {
        val r = cached ?: return
        if (
            ui.value.checking ||
                transfer?.isActive == true ||
                ui.value.step !in listOf(UpdateStep.Ready, UpdateStep.Permission)
        )
            return
        history = history.copy(pending = r.code, pendingDigest = r.sha256)
        ui.update { it.copy(step = UpdateStep.Verify, message = "") }
        startTransfer(r, false)
    }

    private fun startTransfer(r: Release, fresh: Boolean) {
        transfer =
            scope.launch(start = CoroutineStart.UNDISPATCHED) {
                val part = File(dir, "${r.code}.apk.part")
                val apk = file(r)
                try {
                    cleanup.join()
                    withContext(Dispatchers.IO) {
                        if (fresh) {
                            dir.mkdirs()
                            if (dir.usableSpace < r.bytes) throw PackageRejected("存储空间不足，请清理后重试")
                            api.download(r, part) { bytes ->
                                ui.update { it.copy(progress = (100.0 * bytes / r.bytes).toInt()) }
                            }
                            ui.update { it.copy(step = UpdateStep.Verify) }
                        }
                        val source = if (fresh) part else apk
                        verifyDigest(source, r)
                        inspect(source, r.code)
                        ensureActive()
                        if (fresh) Files.move(part.toPath(), apk.toPath(), ATOMIC_MOVE)
                    }
                    cached = r
                    ui.update { it.copy(step = UpdateStep.Ready) }
                    checkPolicy(force = true, install = true)
                } catch (e: Exception) {
                    withContext(NonCancellable) {
                        withContext(Dispatchers.IO) {
                            part.delete()
                            apk.delete()
                        }
                    }
                    cached = null
                    history = history.copy(pending = 0, pendingDigest = "")
                    val message =
                        when (e) {
                            is CancellationException -> "下载已取消"
                            is InvalidPackage -> "安装包校验失败，请重新下载"
                            is PackageRejected -> e.reason
                            else -> "下载或校验失败，请重试"
                        }
                    ui.update {
                        if (e is CancellationException && !it.required) UpdateState()
                        else it.copy(step = UpdateStep.Offer, message = message)
                    }
                    if (e is CancellationException) throw e
                } finally {
                    if (foregroundCheck && !ui.value.checking) checkPolicy(force = true)
                    foregroundCheck = false
                }
            }
    }

    fun cancel() {
        when (ui.value.step) {
            UpdateStep.Download,
            UpdateStep.Verify -> transfer?.cancel()
            UpdateStep.Mobile -> ui.update { it.copy(step = UpdateStep.Offer) }
            else -> later()
        }
    }

    fun requestPermission() = ui.update { it.copy(step = UpdateStep.Permission) }

    fun permissionResult(allowed: Boolean) {
        if (ui.value.step != UpdateStep.Permission) return
        if (allowed) install() else checkPolicy(user = true, force = true)
    }

    fun ready(message: String) = ui.update { it.copy(step = UpdateStep.Ready, message = message) }

    fun installationFile(): File? =
        cached?.takeIf { ui.value.step == UpdateStep.Install && !ui.value.checking }?.let(::file)
}

private suspend fun verifyDigest(file: File, r: Release) {
    if (!file.isFile || file.length() != r.bytes) throw InvalidPackage()
    val digest = MessageDigest.getInstance("SHA-256")
    file.inputStream().buffered().use { input ->
        val buffer = ByteArray(64 * 1024)
        while (true) {
            currentCoroutineContext().ensureActive()
            val n = input.read(buffer)
            if (n < 0) break
            digest.update(buffer, 0, n)
        }
    }
    if (digest.digest().joinToString("") { "%02x".format(it) } != r.sha256) throw InvalidPackage()
}
