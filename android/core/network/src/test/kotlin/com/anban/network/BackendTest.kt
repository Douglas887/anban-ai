package com.anban.network

import com.anban.common.ApiError
import com.anban.datastore.Credentials
import com.anban.model.*
import com.anban.network.Op.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.toList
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
            server.enqueue(MockResponse().setResponseCode(200))
            val target = obj(
                "mode" to "local", "method" to "POST", "file_id" to "abc",
                "upload_url" to "http://localhost:${server.port}/api/v1/files/upload?file_id=abc&upload_token=t",
                "headers" to obj("Content-Type" to "application/octet-stream")
            )
            val bytes = byteArrayOf(0, 1, 2, -1)
            api.upload(target, bytes, "image/png")
            val sent = server.takeRequest()
            assertEquals("/api/v1/files/upload?file_id=abc&upload_token=t", sent.path)
            assertNull(sent.getHeader("Authorization"))
            assertEquals("application/octet-stream", sent.getHeader("Content-Type"))
            assertArrayEquals(bytes, sent.body.readByteArray())
            for (bad in listOf(target.with("upload_url" to "https://invalid.example/upload"),
                               target.with("file_id" to "other"), target.with("method" to "GET"))) {
                assertTrue(runCatching { api.upload(bad, bytes, "image/png") }.exceptionOrNull() is IllegalArgumentException)
            }
            assertEquals(1, server.requestCount)
        }
        Unit
    }

    private fun reply(body: Obj) =
        MockResponse()
            .setHeader("Content-Type", "application/json")
            .setBody(obj("code" to 0, "data" to body).toString())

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
