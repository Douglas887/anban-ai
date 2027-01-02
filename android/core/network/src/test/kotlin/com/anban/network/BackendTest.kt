package com.anban.network

import com.anban.common.ApiError
import com.anban.datastore.Credentials
import com.anban.model.*
import com.anban.network.Op.*
import java.time.Instant
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.toList
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.mockwebserver.*
import org.junit.Assert.*
import org.junit.Test

class BackendTest {
    private fun session(token: String) =
        obj(
            "access_token" to token,
            "refresh_token" to "secret",
            "user" to obj("public_id" to "A"),
            "onboarding" to empty,
            "access_expires_at" to "",
            "refresh_expires_at" to "",
            "absolute_expires_at" to "",
        )

    private val store =
        object : Credentials {
            var saved: String? = session("old").toString()

            override fun read() = saved

            override fun write(value: String?) {
                saved = value
            }
        }

    @Test
    fun signedLocalUploadUsesOnlyRawBytesAndRejectsUntrustedTargets() = runBlocking {
        MockWebServer().use { server ->
            server.start()
            val api = Backend("http://localhost:${server.port}/", store)
            api.restore()
            server.enqueue(reply(obj("file_id" to "abc")))
            val target =
                obj(
                    "mode" to "local",
                    "method" to "POST",
                    "file_id" to "abc",
                    "expires_at" to Instant.now().plusSeconds(120).toString(),
                    "upload_url" to
                        "http://localhost:${server.port}/api/v1/files/upload?file_id=abc&upload_token=t",
                    "headers" to obj("Content-Type" to "application/octet-stream"),
                )
            val bytes = byteArrayOf(0, 1, 2, -1)
            api.upload(target, bytes, "image/png")
            val sent = server.takeRequest()
            assertEquals("/api/v1/files/upload?file_id=abc&upload_token=t", sent.path)
            assertNull(sent.getHeader("Authorization"))
            assertEquals("application/octet-stream", sent.getHeader("Content-Type"))
            assertArrayEquals(bytes, sent.body.readByteArray())
            for (bad in
                listOf(
                    target.with("upload_url" to "https://invalid.example/upload"),
                    target.with("file_id" to "other"),
                    target.with("method" to "GET"),
                )) {
                assertTrue(
                    runCatching { api.upload(bad, bytes, "image/png") }.exceptionOrNull()
                        is IllegalArgumentException
                )
            }
            assertEquals(1, server.requestCount)
        }
        Unit
    }

    private fun reply(body: Obj) =
        MockResponse()
            .setHeader("Content-Type", "application/json")
            .setBody(obj("code" to 0, "data" to body).toString())

    private val uploadPath = "/api/v1/files/upload?file_id=f1&upload_token=a%2Bb%3D"

    // Optionally exercise the same forwarder used by the local HTTPS bridge, over
    // loopback HTTP. No dev certificate or external service is needed for this test.
    private suspend fun withIdleEndpoint(server: MockWebServer, block: suspend (Int) -> Unit) {
        if (System.getenv("ANBAN_IDLE_PROXY") != "1") return block(server.port)
        server.start(java.net.InetAddress.getByName("127.0.0.1"), 0)
        val script =
            """
            const {forward} = require(process.argv[1])
            const proxy = require('node:http').createServer(forward(Number(process.argv[2])))
            proxy.listen(0, '127.0.0.1', () => console.log(proxy.address().port))
            process.stdin.resume().on('end', () => proxy.close())
        """
                .trimIndent()
        val file = java.io.File("../../tools/loopback-proxy.cjs").canonicalPath
        val process =
            ProcessBuilder("node", "-e", script, file, server.port.toString())
                .redirectError(ProcessBuilder.Redirect.INHERIT)
                .start()
        try {
            val port = process.inputStream.bufferedReader().readLine().toInt()
            block(port)
        } finally {
            process.destroy()
        }
    }

    @Test
    fun idleReadsNeverSupplySocketsToLoginOrWrites() = runBlocking {
        // Opt into the full P0-01 timing matrix without slowing ordinary CI.
        val full = System.getenv("ANBAN_IDLE_MATRIX") == "1"
        val waits = if (full) listOf(2000L, 6000L, 10000L, 30000L) else listOf(10L)
        val operations =
            listOf(
                CallSpec(
                    postAuthLogin,
                    body = obj("username" to "student01", "password" to "test"),
                ),
                CallSpec(postActivitiesRecommendations, body = obj("available_minutes" to 5)),
                CallSpec(patchUsersMeProfile, body = obj("nickname" to "小安")),
                CallSpec(postMessageActionsIdConfirm, "preview", obj("version" to 1)),
            )
        operations
            .map { operation ->
                async {
                    MockWebServer().use { server ->
                        withIdleEndpoint(server) { port ->
                            val api = Backend("http://localhost:$port", store)
                            api.restore()
                            repeat(if (full) 3 else 1) {
                                for (wait in waits) {
                                    server.enqueue(
                                        reply(empty).setHeader("Keep-Alive", "timeout=5")
                                    )
                                    api.call(CallSpec(getUsersMeSettings))
                                    server.takeRequest()
                                    delay(wait)
                                    server.enqueue(
                                        reply(
                                            if (operation.op == postAuthLogin) session("old")
                                            else empty
                                        )
                                    )
                                    val next = CallSpec(operation.op, operation.id, operation.body)
                                    api.call(next)
                                    val write = server.takeRequest()
                                    assertEquals(0, write.sequenceNumber)
                                    assertEquals(next.op.method, write.method)
                                    assertEquals(next.key, write.getHeader("Idempotency-Key"))
                                }
                            }
                            assertEquals(waits.size * (if (full) 3 else 1) * 2, server.requestCount)
                        }
                    }
                }
            }
            .awaitAll()
        Unit
    }

    @Test
    fun lostResponseIsNotAutomaticallyReplayedAndExplicitRetryUsesSameKey() = runBlocking {
        MockWebServer().use { server ->
            val api = Backend("http://localhost:${server.port}", store)
            api.restore()
            val pending = PendingWrite()
            fun next() =
                CallSpec(postActivitiesRecommendations, body = obj("available_minutes" to 5))
            server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
            server.enqueue(reply(obj("id" to "replayed")))
            assertTrue(
                runCatching { pending.submit(api, next()) }.exceptionOrNull() is java.io.IOException
            )
            assertEquals(1, server.requestCount)
            assertEquals("replayed", pending.submit(api, next()).obj().id)
            val first = server.takeRequest().getHeader("Idempotency-Key")
            assertNotNull(first)
            assertEquals(first, server.takeRequest().getHeader("Idempotency-Key"))
            server.enqueue(reply(empty))
            pending.submit(api, next())
            assertNotEquals(first, server.takeRequest().getHeader("Idempotency-Key"))
        }
    }

    @Test
    fun lostProfileResponseIsReadBackBeforeResubmission() = runBlocking {
        MockWebServer().use { server ->
            val api = Backend("http://localhost:${server.port}", store)
            api.restore()
            val pending = PendingWrite()
            val fields = obj("nickname" to "小安")
            fun patch() = CallSpec(patchUsersMeProfile, body = fields)
            server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
            server.enqueue(reply(fields))
            assertTrue(runCatching { pending.submit(api, patch()) }.isFailure)
            assertEquals(fields, pending.submit(api, patch()))
            assertEquals("PATCH", server.takeRequest().method)
            assertEquals("GET", server.takeRequest().method)
            assertEquals(2, server.requestCount)
        }
    }

    private fun target() =
        obj(
            "mode" to "local",
            "upload_url" to uploadPath,
            "file_id" to "f1",
            "method" to "POST",
            "expires_at" to Instant.now().plusSeconds(120).toString(),
            "headers" to obj("Content-Type" to "application/octet-stream", "X-Permit" to "test"),
        )

    @Test
    fun uploadUsesOnlySignedRequestBetweenAuthenticatedPrepareAndComplete() = runBlocking {
        MockWebServer().use { server ->
            val api = Backend("http://localhost:${server.port}/", store)
            api.restore()
            val bytes = byteArrayOf(0, 1, 13, 10, -1)
            val file = obj("id" to "f1", "status" to "ready", "purpose" to "chat")
            listOf(target(), obj("file_id" to "f1"), file, file).forEach {
                server.enqueue(reply(it))
            }
            assertEquals("f1", api.uploadImage("chat", bytes, "image/png"))
            val (prepare, upload, complete, read) = List(4) { server.takeRequest() }
            assertEquals("/api/v1/files/prepare", prepare.path)
            assertEquals("POST", upload.method)
            assertEquals(uploadPath, upload.path)
            assertEquals("application/octet-stream", upload.getHeader("Content-Type"))
            assertEquals("test", upload.getHeader("X-Permit"))
            assertNull(upload.getHeader("Authorization"))
            assertNull(upload.getHeader("Idempotency-Key"))
            assertArrayEquals(bytes, upload.body.readByteArray())
            assertEquals("/api/v1/files/complete", complete.path)
            assertEquals(obj("file_id" to "f1").toString(), complete.body.readUtf8())
            assertEquals("/api/v1/files/f1", read.path)
            listOf(prepare, complete, read).forEach {
                assertEquals("Bearer old", it.getHeader("Authorization"))
            }
            assertNotNull(prepare.getHeader("Idempotency-Key"))
            assertNotEquals(
                prepare.getHeader("Idempotency-Key"),
                complete.getHeader("Idempotency-Key"),
            )
        }
    }

    @Test
    fun timetableUploadCompletesBeforeRecognitionReportsUnavailable() = runBlocking {
        MockWebServer().use { server ->
            val origin = "http://localhost:${server.port}"
            val api = Backend(origin, store)
            api.restore()
            val file = obj("id" to "f1", "status" to "ready", "purpose" to "timetable")
            server.enqueue(reply(target().with("upload_url" to origin + uploadPath)))
            server.enqueue(reply(obj("file_id" to "f1")))
            server.enqueue(reply(file))
            server.enqueue(reply(file))
            server.enqueue(MockResponse().setResponseCode(503).setBody("""{"code":20001}"""))

            val id = api.uploadImage("timetable", byteArrayOf(1, 2), "image/png")
            val body = obj("semester_id" to "term", "file_ids" to listOf(id))
            val error =
                runCatching { api.call(CallSpec(postTimetableRecognize, body = body)) }
                    .exceptionOrNull()
            assertEquals(20001, (error as ApiError).code)
            assertEquals(5, server.requestCount)
            val (prepare, upload, complete, read, recognize) = List(5) { server.takeRequest() }
            val metadata = Json.parseToJsonElement(prepare.body.readUtf8()).obj()
            assertEquals("timetable", metadata.str("purpose"))
            assertEquals(uploadPath, upload.path)
            assertEquals("/api/v1/files/complete", complete.path)
            assertEquals("/api/v1/files/f1", read.path)
            assertEquals("/api/v1/timetable/recognize", recognize.path)
            assertEquals(body.toString(), recognize.body.readUtf8())
            assertNotNull(recognize.getHeader("Idempotency-Key"))
        }
    }

    @Test
    fun uploadFailureOrMismatchedReceiptNeverCompletes() = runBlocking {
        MockWebServer().use { server ->
            val origin = "http://localhost:${server.port}"
            val api = Backend(origin, store)
            api.restore()
            for (error in
                listOf(
                    MockResponse().setResponseCode(413).setBody("""{"code":15002}"""),
                    reply(obj("file_id" to "wrong")),
                    MockResponse().setResponseCode(307).setHeader("Location", "/elsewhere"),
                )) {
                server.enqueue(reply(target().with("upload_url" to origin + uploadPath)))
                server.enqueue(error)
                val count = server.requestCount
                val failure =
                    runCatching { api.uploadImage("artwork", byteArrayOf(1), "image/jpeg") }
                        .exceptionOrNull()
                assertNotNull(failure)
                assertEquals(count + 2, server.requestCount)
            }
        }
    }

    @Test
    fun staleFilePermitChecksSessionWithoutRetryingUpload() = runBlocking {
        MockWebServer().use { server ->
            val api = Backend("http://localhost:${server.port}", store)
            api.restore()
            fun expired() = MockResponse().setResponseCode(401).setBody("""{"code":10002}""")
            for (revoked in listOf(false, true)) {
                server.enqueue(reply(target()))
                server.enqueue(expired())
                server.enqueue(if (revoked) expired() else reply(obj("public_id" to "A")))
                val error =
                    runCatching { api.uploadImage("timetable", byteArrayOf(1), "image/png") }
                        .exceptionOrNull()
                if (revoked) assertEquals(10002, (error as ApiError).code)
                else assertTrue(error is UploadPermitExpired)
                assertEquals("/api/v1/files/prepare", server.takeRequest().path)
                assertEquals(uploadPath, server.takeRequest().path)
                assertEquals("/api/v1/auth/me", server.takeRequest().path)
            }
        }
    }

    @Test
    fun cosRetainsSignedPutHeadersAndInvalidPermitsAreBlocked() {
        val base = "https://api.example.org".toHttpUrl()
        val cos =
            target()
                .with(
                    "mode" to "cos",
                    "method" to "PUT",
                    "upload_url" to "https://files.example.org/object?signature=example",
                    "headers" to
                        obj(
                            "Authorization" to "q-sign-algorithm=example",
                            "content-type" to "image/png",
                        ),
                )
        fun request(t: Obj) = uploadRequest(base, t, byteArrayOf(1), "image/jpeg")
        val req = request(cos)
        assertEquals("PUT", req.method)
        assertEquals("image/png", req.body!!.contentType().toString())
        assertEquals("q-sign-algorithm=example", req.header("Authorization"))
        listOf(
                cos.with("upload_url" to "http://files.example.org/object"),
                target().with("upload_url" to "https://other.example.org$uploadPath"),
                target().with("upload_url" to "https://api.example.org:8443$uploadPath"),
                target().with("upload_url" to uploadPath.replace("/upload?", "/other?")),
                target().with("upload_url" to "$uploadPath&extra=1"),
                target().with("method" to "PUT"),
                target().with("headers" to obj("Content-Type" to "image/jpeg")),
                target().with("upload_url" to "/files/upload?file_id=f1"),
                target().with("file_id" to "wrong"),
                target().with("expires_at" to Instant.EPOCH.toString()),
                target().with("headers" to obj("Authorization" to "Bearer invalid")),
                target().with("method" to "DELETE"),
            )
            .forEach { assertTrue(runCatching { request(it) }.isFailure) }
    }

    @Test
    fun concurrentExpiredRequestsShareOneRotation() = runBlocking {
        MockWebServer().use { server ->
            server.dispatcher =
                object : Dispatcher() {
                    override fun dispatch(request: RecordedRequest): MockResponse =
                        when {
                            request.path!!.endsWith("/refresh") -> reply(session("fresh"))
                            request.getHeader("Authorization") == "Bearer fresh" ->
                                reply(obj("id" to "ok"))
                            else ->
                                MockResponse().setResponseCode(401).setBody("""{"code":10001}""")
                        }
                }
            val api = Backend("http://localhost:${server.port}/", store)
            api.restore()
            val calls = List(2) { CallSpec(postConversations, body = obj("title" to "topic")) }
            val results = calls.map { async { api.call(it).obj().id } }.awaitAll()
            assertEquals(listOf("ok", "ok"), results)
            val requests = List(server.requestCount) { server.takeRequest() }
            assertEquals(1, requests.count { it.path!!.endsWith("/refresh") })
            assertEquals(
                calls.map { it.key }.toSet(),
                requests.mapNotNull { it.getHeader("Idempotency-Key") }.toSet(),
            )
            assertNull(
                requests.single { it.path!!.endsWith("/refresh") }.getHeader("Authorization")
            )
        }
    }

    @Test
    fun streamReplacesTemporaryTextAndDoesNotRepeatDeltas() = runBlocking {
        MockWebServer().use { server ->
            val api = Backend("http://localhost:${server.port}/", store)
            api.restore()
            server.enqueue(
                MockResponse()
                    .setHeader("Content-Type", "text/event-stream")
                    .setBody(
                        """id: 3
event: delta
data: {"block_id":"b","text":"hello"}

id: 3
event: delta
data: {"block_id":"b","text":"hello"}

id: 4
event: block
data: {"block_id":"b","type":"text","data":{"text":"final"}}

id: 5
event: done
data: {"generation_id":"gen","message_id":"msg"}

"""
                    )
            )
            val events = api.stream(CallSpec(getGenerationsIdStream, "gen"), 2).toList()
            val request = server.takeRequest()
            assertEquals("2", request.getHeader("Last-Event-ID"))
            assertEquals("/api/v1/generations/gen/stream", request.path)
            val a = events.fold(Answer()) { acc, e -> acc.apply(e) }
            assertEquals("final", a.blocks.single().child("data").str("text"))
            assertEquals(a, a.apply(Event(6, "cancelled", empty)))
        }
    }

    @Test
    fun syncRestoresSnapshotAfterStreamErrorWithoutResubmitting() = runBlocking {
        MockWebServer().use { server ->
            val backend = Backend("http://localhost:${server.port}/", store)
            backend.restore()
            val client = HuaweiSync(backend)
            val task = obj("id" to "batch", "status" to "queued", "phase" to "initial")
            val running = task.with("status" to "running")
            val complete =
                task.with(
                    "status" to "partial",
                    "metrics" to
                        listOf(
                            obj("metric" to "steps", "status" to "success"),
                            obj(
                                "metric" to "heart_rate",
                                "status" to "failed",
                                "error_code" to 12002,
                            ),
                            obj(
                                "metric" to "sleep_duration",
                                "status" to "skipped",
                                "error_code" to 12001,
                            ),
                        ),
                )
            fun stream(data: String) =
                MockResponse().setHeader("Content-Type", "text/event-stream").setBody(data)
            server.enqueue(reply(task).setResponseCode(202))
            server.enqueue(
                stream(
                    "id: 4\nevent: progress\ndata: $running\n\nid: 5\nevent: error\ndata: {\"code\":90008}\n\n"
                )
            )
            server.enqueue(reply(running))
            server.enqueue(stream("id: 6\nevent: done\ndata: $complete\n\n"))
            val states = withTimeout(5000) { client.follow(client.start()).toList() }
            assertEquals(listOf(task, running, complete), states)
            assertEquals(listOf("heart_rate"), states.last().retryableMetrics())
            val requests = List(server.requestCount) { server.takeRequest() }
            assertEquals(listOf("POST", "GET", "GET", "GET"), requests.map { it.method })
            assertEquals("/api/v1/health/sync/batch", requests[2].path)
            assertEquals("4", requests.last().getHeader("Last-Event-ID"))
        }
    }

    @Test
    fun cleanupRetryReusesKeyAndNeverChangesHistoryChoice() = runBlocking {
        MockWebServer().use { server ->
            val backend = Backend("http://localhost:${server.port}/", store)
            backend.restore()
            server.enqueue(MockResponse().setResponseCode(409).setBody("""{"code":90003}"""))
            server.enqueue(reply(obj("id" to "cleanup", "status" to "queued")).setResponseCode(202))
            assertEquals("cleanup", HuaweiSync(backend).disconnect(false).id)
            val requests = List(2) { server.takeRequest() }
            assertTrue(
                requests.all {
                    it.method == "DELETE" && it.path == "/api/v1/huawei/authorization?history=keep"
                }
            )
            val keys = requests.map { it.getHeader("Idempotency-Key") }
            assertNotNull(keys.first())
            assertEquals(keys.first(), keys.last())
        }
    }

    @Test
    fun revokedSessionIsNeverRefreshed() = runBlocking {
        MockWebServer().use { server ->
            val api = Backend("http://localhost:${server.port}/", store)
            api.restore()
            server.enqueue(MockResponse().setResponseCode(401).setBody("""{"code":10002}"""))
            val e = runCatching { api.call(CallSpec(getAuthMe)) }.exceptionOrNull()
            assertEquals(10002, (e as ApiError).code)
            assertEquals(1, server.requestCount)
        }
    }
}
