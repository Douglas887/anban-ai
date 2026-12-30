package com.anban.data

import com.anban.network.*
import java.io.File
import java.io.IOException
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AppUpdatesTest {
    @get:Rule val tmp = TemporaryFolder()
    private val store =
        object : UpdateStore {
            override var history = UpdateHistory()
        }
    private val release =
        Release(
            3,
            "1.1.1",
            listOf("测试"),
            3,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            "",
            "",
        )
    private val optional = Policy(UpdateStatus.Optional, 2, release)
    private val required = Policy(UpdateStatus.Required, 3, release)
    private val disabled = Policy(UpdateStatus.Disabled, null, null)
    private var next: () -> Policy = { optional }
    private var checks = 0
    private var downloads = 0
    private var wait: CompletableDeferred<Unit>? = null
    private var bytes = "abc"
    private var reject = false
    private var now = 1_800_000_000_000L
    private val service =
        object : UpdateService {
            override suspend fun check(installed: Long): Policy {
                checks++
                yield()
                return next()
            }

            override suspend fun download(release: Release, part: File, progress: (Long) -> Unit) {
                downloads++
                part.writeText(bytes)
                progress(2)
                wait?.await()
            }
        }

    private fun CoroutineScope.create(code: Long = 2) =
        AppUpdates(
            this,
            code,
            service,
            store,
            tmp.root,
            { _, _ -> if (reject) throw PackageRejected("签名不匹配") },
            { now },
        )

    private suspend fun AppUpdates.settled(): UpdateState =
        withTimeout(4000) {
            state.first {
                !it.checking && it.step != UpdateStep.Download && it.step != UpdateStep.Verify
            }
        }

    @Test
    fun consentCoalescingCooldownAndSnooze() = runBlocking {
        val app = create()
        app.checkNow()
        assertEquals(0, checks)
        app.consent(true)
        app.checkNow()
        assertEquals(release, app.settled().release)
        assertEquals(1, checks)
        app.later()
        assertNull(create().settled().release)
        assertEquals(1, checks)
        store.history = store.history.copy(lastSuccess = 0)
        assertNull(create().settled().release)
        app.checkNow()
        assertEquals(release, app.settled().release)
        app.later()
        next = { optional.copy(release = release.copy(code = 4)) }
        now += 86_400_000
        assertEquals(4L, create().settled().release!!.code)
    }

    @Test
    fun requiredCannotBeDismissedButOfflineRestartDoesNotLock() = runBlocking {
        next = { required }
        val app = create()
        app.consent(true)
        assertTrue(app.settled().required)
        app.later()
        next = { throw IOException() }
        app.onForeground()
        assertTrue(app.settled().required)
        assertFalse(create().settled().required)
        next = { disabled }
        app.checkNow()
        assertEquals("暂未开放更新", app.settled().message)
        assertNull(app.state.value.release)
    }

    @Test
    fun automaticFailureBackoffAndRetryAfter() = runBlocking {
        next = { throw RateLimited(42) }
        val app = create()
        app.consent(true)
        assertEquals("", app.settled().message)
        app.checkNow()
        assertEquals(1, checks)
        now += 43_000L
        assertNull(create().settled().release)
        assertEquals(1, checks)
        next = { optional }
        app.checkNow()
        assertEquals(release, app.settled().release)
    }

    @Test
    fun cancelDeletesPartialAndDoesNotDropRequired() = runBlocking {
        val app = create()
        next = { required }
        app.consent(true)
        app.settled()
        wait = CompletableDeferred()
        app.download(true)
        assertEquals(UpdateStep.Mobile, app.state.value.step)
        assertEquals(0, downloads)
        app.download(true)
        app.download(true)
        withTimeout(4000) { app.state.first { it.progress > 0 } }
        app.cancel()
        assertTrue(app.settled().required)
        assertEquals(1, downloads)
        assertTrue(tmp.root.listFiles()!!.isEmpty())
    }

    @Test
    fun changedDigestOrPausedPolicyDiscardsPackage() = runBlocking {
        val app = create()
        app.consent(true)
        app.settled()
        next = { optional.copy(release = release.copy(sha256 = "00".repeat(32))) }
        app.download(false)
        assertEquals(UpdateStep.Offer, app.settled().step)
        assertNull(app.installationFile())
        assertTrue(tmp.root.listFiles()!!.isEmpty())
        next = { optional }
        app.checkNow()
        app.settled()
        next = { disabled }
        app.download(false)
        assertNull(app.settled().release)
        assertTrue(tmp.root.listFiles()!!.isEmpty())
    }

    @Test
    fun badHashOrArchiveNeverReachesInstallation() = runBlocking {
        val app = create()
        app.consent(true)
        app.settled()
        for (invalid in listOf("bad", "abc")) {
            bytes = invalid
            reject = invalid == "abc"
            app.download(false)
            assertEquals(UpdateStep.Offer, app.settled().step)
            assertTrue(tmp.root.listFiles()!!.isEmpty())
        }
        assertEquals(1, checks)
    }

    @Test
    fun restartKeepsOnlyCompletePackageAndVerifiesAgain() = runBlocking {
        val app = create()
        app.consent(true)
        app.settled()
        app.download(false)
        assertEquals(UpdateStep.Install, app.settled().step)
        app.requestPermission()
        val partial = File(tmp.root, "4.apk.part").apply { writeText("abc") }
        val restarted = create()
        assertEquals(UpdateStep.Ready, restarted.settled().step)
        assertFalse(partial.exists())
        assertNull(restarted.installationFile())
        File(tmp.root, "3.apk").writeText("bad")
        restarted.install()
        assertEquals(UpdateStep.Offer, restarted.settled().step)
        assertTrue(tmp.root.listFiles()!!.isEmpty())
        assertEquals(1, downloads)
    }

    @Test
    fun permissionDeniedRechecksWithoutLaunchingSettingsAgain() = runBlocking {
        val app = create()
        app.consent(true)
        app.settled()
        app.download(false)
        assertEquals(UpdateStep.Install, app.settled().step)
        app.requestPermission()
        app.permissionResult(false)
        assertEquals(UpdateStep.Ready, app.settled().step)
        assertEquals(3, checks)
        assertNull(app.installationFile())
    }

    @Test
    fun rechecksAfterDownloadAndPermissionAndConfirmsInstalledVersionOnly() = runBlocking {
        val app = create()
        app.consent(true)
        app.settled()
        next = { throw IOException() }
        app.download(false)
        assertEquals(UpdateStep.Ready, app.settled().step)
        next = { optional }
        app.install()
        assertEquals(UpdateStep.Install, app.settled().step)
        assertEquals("abc", app.installationFile()!!.readText())
        app.requestPermission()
        app.permissionResult(true)
        assertEquals(UpdateStep.Install, app.settled().step)
        assertEquals(4, checks)
        assertEquals(1, downloads)
        assertEquals(3L, store.history.pending)
        assertEquals("已更新至当前版本", create(3).settled().message)
        assertEquals(0L, store.history.pending)
    }
}
