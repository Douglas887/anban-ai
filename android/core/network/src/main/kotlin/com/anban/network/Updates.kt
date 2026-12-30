package com.anban.network

import java.io.File
import java.io.IOException
import java.time.OffsetDateTime
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl

@Serializable
data class Release(
    @SerialName("version_code") val code: Long,
    @SerialName("version_name") val name: String,
    val notes: List<String>,
    @SerialName("size_bytes") val bytes: Long,
    val sha256: String,
    @SerialName("download_url") val url: String,
    @SerialName("published_at") val publishedAt: String,
)

@Serializable
enum class UpdateStatus {
    @SerialName("disabled") Disabled,
    @SerialName("current") Current,
    @SerialName("optional") Optional,
    @SerialName("required") Required,
}

@Serializable
data class Policy(
    val status: UpdateStatus,
    @SerialName("min_supported_code") val minimum: Long?,
    val release: Release?,
)

@Serializable
private data class Envelope(
    val code: Int,
    val message: String,
    @SerialName("request_id") val requestId: String,
    val data: Policy,
)

class RateLimited(val seconds: Long) : IOException()

class InvalidPackage : IOException()

interface UpdateService {
    suspend fun check(installed: Long): Policy

    suspend fun download(release: Release, part: File, progress: (Long) -> Unit)
}

// This client never inherits the signed-in session, cookies, authenticator or redirect policy.
class Updates internal constructor(private val origin: HttpUrl, transport: OkHttpClient) :
    UpdateService {
    constructor(url: String) : this(url.toHttpUrl(), OkHttpClient())

    init {
        require(
            origin.isHttps &&
                origin.encodedPath == "/" &&
                origin.query == null &&
                origin.fragment == null &&
                origin.username.isEmpty() &&
                origin.password.isEmpty()
        )
    }

    private val client =
        transport
            .newBuilder()
            // Both calls are anonymous GETs. Recover a stale pooled connection, never follow a
            // redirect.
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(true)
            .connectTimeout(5, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .build()
    private val checks = client.newBuilder().callTimeout(5, TimeUnit.SECONDS).build()
    private val json = Json { ignoreUnknownKeys = true }

    private fun verifiedUrl(r: Release): HttpUrl {
        val expected =
            origin
                .newBuilder()
                .addPathSegments("releases/android/${r.code}/anban-${r.code}.apk")
                .build()
        // Compare before URL normalization so traversal, credentials and encoded aliases fail.
        require(r.url == expected.toString())
        return expected
    }

    internal fun parse(body: String, installed: Long): Policy {
        val envelope = json.decodeFromString<Envelope>(body)
        require(envelope.code == 0 && envelope.requestId.isNotBlank())
        val p = envelope.data
        val min = p.minimum
        when (p.status) {
            UpdateStatus.Disabled -> require(min == null && p.release == null)
            UpdateStatus.Current -> require(min != null && min in 1..installed && p.release == null)
            UpdateStatus.Optional,
            UpdateStatus.Required -> {
                val r = requireNotNull(p.release)
                require(min != null && min in 1..r.code && r.code > installed)
                require((installed < min) == (p.status == UpdateStatus.Required))
                require(
                    r.bytes > 0 &&
                        r.name.isNotBlank() &&
                        r.notes.isNotEmpty() &&
                        r.notes.none { it.isBlank() } &&
                        r.sha256.matches(Regex("[a-f0-9]{64}"))
                )
                OffsetDateTime.parse(r.publishedAt)
                verifiedUrl(r)
            }
        }
        return p
    }

    override suspend fun check(installed: Long): Policy {
        require(installed > 0)
        val url =
            origin
                .newBuilder()
                .addPathSegments("api/v1/app/version")
                .addQueryParameter("platform", "android")
                .addQueryParameter("channel", "direct")
                .addQueryParameter("version_code", installed.toString())
                .build()
        val request = Request.Builder().url(url).header("Cache-Control", "no-store").build()
        return checks.newCall(request).read { response ->
            if (response.code == 429)
                throw RateLimited(
                    response.header("Retry-After")?.toLongOrNull()?.takeIf { it > 0 } ?: 900
                )
            if (response.code != 200) throw IOException()
            val source = checkNotNull(response.body).source()
            if (source.request(256 * 1024 + 1L)) throw IOException()
            parse(source.readUtf8(), installed)
        }
    }

    override suspend fun download(release: Release, part: File, progress: (Long) -> Unit) {
        val request =
            Request.Builder()
                .url(verifiedUrl(release))
                .header("Accept-Encoding", "identity")
                .build()
        client.newCall(request).read { response ->
            if (response.code != 200) throw IOException()
            val body = checkNotNull(response.body)
            if (body.contentLength() !in listOf(-1L, release.bytes)) throw InvalidPackage()
            part.outputStream().buffered().use { out ->
                val input = body.byteStream()
                val buffer = ByteArray(64 * 1024)
                var count = 0L
                while (true) {
                    val n = input.read(buffer)
                    if (n < 0) break
                    if (n > release.bytes - count) throw InvalidPackage()
                    out.write(buffer, 0, n)
                    count += n
                    progress(count)
                }
                if (count != release.bytes) throw InvalidPackage()
            }
        }
    }
}

// Resume only after the response and the output file are closed, even on cancellation.
private suspend fun <T> Call.read(block: (Response) -> T): T = coroutineScope {
    suspendCancellableCoroutine { continuation ->
        continuation.invokeOnCancellation { this@read.cancel() }
        launch(Dispatchers.IO) { continuation.resumeWith(runCatching { execute().use(block) }) }
    }
}
