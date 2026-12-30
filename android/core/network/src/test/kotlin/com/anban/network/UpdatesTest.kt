package com.anban.network

import java.io.IOException
import kotlinx.coroutines.runBlocking
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class UpdatesTest {
    @get:Rule val tmp = TemporaryFolder()
    private val host = "https://updates.example.org"
    private val url = "$host/releases/android/3/anban-3.apk"
    private val release =
        """{"version_code":3,"version_name":"1.1.1","notes":["修复登录"],"size_bytes":3,"sha256":"${"ab".repeat(32)}","download_url":"$url","published_at":"2026-12-30T09:00:00+08:00"}"""

    private fun result(status: String = "optional", min: Long? = 2, apk: String? = release) =
        """{"code":0,"message":"success","request_id":"test","data":{"status":"$status","min_supported_code":$min,"release":$apk}}"""

    private fun client(
        status: Int = 200,
        body: String = result(),
        inspect: (Request) -> Unit = {},
    ) =
        Updates(
            host.toHttpUrl(),
            OkHttpClient.Builder()
                .addInterceptor {
                    inspect(it.request())
                    Response.Builder()
                        .request(it.request())
                        .protocol(Protocol.HTTP_1_1)
                        .code(status)
                        .message("test")
                        .header("Retry-After", "42")
                        .header("Location", "https://other.example.org")
                        .body(
                            object : ResponseBody() {
                                override fun contentLength() = -1L

                                override fun contentType(): MediaType? = null

                                private val data = okio.Buffer().writeUtf8(body)

                                override fun source() = data
                            }
                        )
                        .build()
                }
                .build(),
        )

    @Test
    fun anonymousAndBoundedPolicy() = runBlocking {
        val service = client { req ->
            assertEquals("GET", req.method)
            assertEquals(
                "$host/api/v1/app/version?platform=android&channel=direct&version_code=2",
                req.url.toString(),
            )
            assertEquals(setOf("Cache-Control"), req.headers.names())
        }
        assertEquals(UpdateStatus.Optional, service.check(2).status)
        assertEquals(UpdateStatus.Required, service.parse(result("required"), 1).status)
        listOf(3L, 4L).forEach {
            assertEquals(UpdateStatus.Current, service.parse(result("current", 2, null), it).status)
        }
        assertEquals(UpdateStatus.Disabled, service.parse(result("disabled", null, null), 1).status)
    }

    @Test
    fun malformedResponsesNeverClaimCurrentOrForceDowngrade() {
        val service = client()
        listOf(
                "<html>blocked</html>",
                result("current", 3, null),
                result("required", 2),
                result("optional", 4),
                result("disabled", null),
                result("optional", 2, null),
                result().replace("1.1.1", ""),
                result().replace("ab".repeat(32), "bad"),
                result().replace("version_code\":3", "version_code\":2"),
            )
            .forEach { assertTrue(runCatching { service.parse(it, 2) }.isFailure) }
    }

    @Test
    fun rejectsNonCanonicalTargetsAndRedirects() = runBlocking {
        val service = client()
        listOf(
                url.replace("https:", "http:"),
                url.replace("updates.", "other."),
                url.replace(".org/", ".org:4433/"),
                "$url?token=bad",
                "$url#fragment",
                url.replace("/android", "/other/../android"),
                url.replace("3.apk", "4.apk"),
                url.replace("https://", "https://user@"),
            )
            .forEach {
                assertTrue(runCatching { service.parse(result().replace(url, it), 2) }.isFailure)
            }
        val r = service.parse(result(), 2).release!!
        for (status in listOf(302, 500)) {
            assertTrue(
                runCatching { client(status).download(r, tmp.newFile()) {} }.exceptionOrNull()
                    is IOException
            )
        }
        val error = runCatching { client(429).check(2) }.exceptionOrNull()
        assertEquals(42L, (error as RateLimited).seconds)
    }

    @Test
    fun limitsActualStreamEvenWithoutContentLength() = runBlocking {
        val r = client().parse(result(), 2).release!!
        for (body in listOf("ab", "abcd", "abc")) {
            val out = tmp.newFile()
            val result = runCatching {
                client(200, body) {
                        assertEquals(url, it.url.toString())
                        assertNull(it.header("Authorization"))
                        assertNull(it.header("Cookie"))
                    }
                    .download(r, out) {}
            }
            if (body == "abc") {
                result.getOrThrow()
                assertEquals(body, out.readText())
            } else assertTrue(result.exceptionOrNull() is InvalidPackage)
            assertTrue(out.length() <= 3)
        }
    }
}
