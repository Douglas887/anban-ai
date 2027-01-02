package com.anban.network

import com.anban.common.ApiError
import com.anban.datastore.Credentials
import com.anban.model.*
import com.anban.network.Op.*
import java.io.IOException
import java.time.OffsetDateTime
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.sse.*
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory
import retrofit2.http.*

private interface Rest {
    @GET
    suspend fun get(
        @Url url: HttpUrl,
        @HeaderMap headers: Map<String, String>,
    ): retrofit2.Response<Obj>

    @POST
    suspend fun post(
        @Url url: HttpUrl,
        @HeaderMap headers: Map<String, String>,
        @Body body: RequestBody,
    ): retrofit2.Response<Obj>

    @PUT
    suspend fun put(
        @Url url: HttpUrl,
        @HeaderMap headers: Map<String, String>,
        @Body body: RequestBody,
    ): retrofit2.Response<Obj>

    @PATCH
    suspend fun patch(
        @Url url: HttpUrl,
        @HeaderMap headers: Map<String, String>,
        @Body body: RequestBody,
    ): retrofit2.Response<Obj>

    @DELETE
    suspend fun delete(
        @Url url: HttpUrl,
        @HeaderMap headers: Map<String, String>,
    ): retrofit2.Response<Obj>
}

private val json = Json { ignoreUnknownKeys = true }
private val media = "application/json".toMediaType()

private fun failure(response: Response, body: ResponseBody?): ApiError {
    val error = runCatching { json.parseToJsonElement(body!!.string()).obj() }.getOrNull()
    return ApiError(
        error?.num("code") ?: response.code,
        error?.str("request_id").orEmpty(),
        response.header("Retry-After")?.toLongOrNull(),
    )
}

class Backend(private val origin: String, private val store: Credentials) : Gateway {
    private val reads = OkHttpClient.Builder().followRedirects(false).build()
    // Never give a mutation an idle socket left by GET, SSE or a previous write. In
    // particular, login and refresh cannot be replayed if only the response was lost.
    private val client =
        reads
            .newBuilder()
            .connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS))
            .retryOnConnectionFailure(false)
            .build()
    // Permit fallback between DNS addresses only before a body is sent. Marking the
    // body one-shot prevents OkHttp from replaying a possibly committed mutation.
    private val writes = client.newBuilder().retryOnConnectionFailure(true).build()
    private val events =
        EventSources.createFactory(reads.newBuilder().readTimeout(90, TimeUnit.SECONDS).build())
    private val base by lazy {
        require(origin.isNotEmpty()) { "请配置联调服务地址" }
        origin.toHttpUrl().also { require(it.isHttps || it.host == "localhost") }
    }
    private val rest by lazy {
        Retrofit.Builder()
            .baseUrl(base)
            .callFactory { request ->
                val body = request.body
                when {
                    request.method == "GET" -> reads.newCall(request)
                    body == null -> client.newCall(request)
                    else -> {
                        val once =
                            object : RequestBody() {
                                override fun isOneShot() = true

                                override fun contentType() = body.contentType()

                                override fun contentLength() = body.contentLength()

                                override fun writeTo(sink: okio.BufferedSink) = body.writeTo(sink)
                            }
                        writes.newCall(request.newBuilder().method(request.method, once).build())
                    }
                }
            }
            .addConverterFactory(json.asConverterFactory(media))
            .build()
            .create(Rest::class.java)
    }
    private val lock = Mutex()
    @Volatile private var session: Session? = null

    private suspend fun save(s: Session?) =
        withContext(Dispatchers.IO) {
            store.write(s?.let { json.encodeToString(it) })
            session = s
        }

    override suspend fun clear() = lock.withLock { save(null) }

    override suspend fun restore(): Obj? =
        lock.withLock {
            val stored = withContext(Dispatchers.IO) { store.read() } ?: return null
            session = json.decodeFromString<Session>(stored)
            json.parseToJsonElement(stored).obj()
        }

    private fun url(spec: CallSpec): HttpUrl {
        val path = spec.op.path
        require(!path.contains("{id}") || spec.id.isNotBlank() && spec.id !in setOf(".", ".."))
        val builder = base.newBuilder()
        path.split('/').forEach { builder.addPathSegment(if (it == "{id}") spec.id else it) }
        spec.query.forEach { (k, v) -> builder.addQueryParameter(k, v) }
        return builder.build()
    }

    private suspend fun request(spec: CallSpec, token: String?): JsonElement {
        val headers = buildMap {
            token?.let { put("Authorization", "Bearer $it") }
            spec.key?.let { put("Idempotency-Key", it) }
        }
        val url = url(spec)
        val body = spec.body?.toString()?.toRequestBody(media) ?: ByteArray(0).toRequestBody()
        val response =
            when (spec.op.method) {
                "POST" -> rest.post(url, headers, body)
                "DELETE" -> rest.delete(url, headers)
                "PATCH" -> rest.patch(url, headers, body)
                "PUT" -> rest.put(url, headers, body)
                else -> rest.get(url, headers)
            }
        if (!response.isSuccessful) throw failure(response.raw(), response.errorBody())
        val envelope = response.body() ?: throw IOException()
        if (envelope.str("code") != "0")
            throw ApiError(envelope.num("code"), envelope.str("request_id"))
        return envelope.getValue("data")
    }

    private suspend fun refresh(old: Session): Session =
        lock.withLock {
            val current = session ?: throw ApiError(10002)
            if (current.access_token != old.access_token) {
                if (current.user.str("public_id") != old.user.str("public_id"))
                    throw ApiError(10002)
                return current
            }
            val result =
                request(
                    CallSpec(postAuthRefresh, body = obj("refresh_token" to current.refresh_token)),
                    null,
                )
            json.decodeFromJsonElement<Session>(result).also { save(it) }
        }

    override suspend fun call(spec: CallSpec): JsonElement {
        if (spec.op in setOf(postAuthRegister, postAuthLogin))
            return lock.withLock {
                val result = request(spec, null)
                save(json.decodeFromJsonElement<Session>(result))
                result
            }
        val old = session ?: throw ApiError(10002)
        val result =
            try {
                request(spec, old.access_token)
            } catch (e: ApiError) {
                if (e.code != 10001) throw e
                request(spec, refresh(old).access_token)
            }
        if (spec.op == patchUsersMeOnboarding)
            lock.withLock {
                session
                    ?.takeIf { it.user == old.user }
                    ?.let { save(it.copy(onboarding = result.obj())) }
            }
        return result
    }

    override fun stream(spec: CallSpec, after: Long): Flow<Event> = flow {
        val old = session ?: throw ApiError(10002)
        try {
            emitAll(subscribe(spec, after, old))
        } catch (e: ApiError) {
            if (e.code != 10001) throw e
            emitAll(subscribe(spec, after, refresh(old)))
        }
    }

    private fun subscribe(spec: CallSpec, after: Long, auth: Session) =
        callbackFlow<Event> {
            val req =
                Request.Builder()
                    .url(url(spec))
                    .header("Authorization", "Bearer ${auth.access_token}")
                    .header("Accept", "text/event-stream")
                    .header("Last-Event-ID", after.toString())
                    .build()
            val source =
                events.newEventSource(
                    req,
                    object : EventSourceListener() {
                        override fun onEvent(
                            eventSource: EventSource,
                            id: String?,
                            type: String?,
                            data: String,
                        ) {
                            try {
                                val event =
                                    Event(
                                        requireNotNull(id).toLong(),
                                        requireNotNull(type),
                                        json.parseToJsonElement(data).obj(),
                                    )
                                if (!trySend(event).isSuccess) close(IOException("stream backlog"))
                                if (type in setOf("error", "done", "cancelled")) close()
                            } catch (e: Exception) {
                                close(e)
                            }
                        }

                        override fun onClosed(eventSource: EventSource) {
                            close(IOException("stream ended"))
                        }

                        override fun onFailure(
                            eventSource: EventSource,
                            t: Throwable?,
                            response: Response?,
                        ) {
                            close(
                                if (response != null && !response.isSuccessful)
                                    failure(response, response.body)
                                else t ?: IOException()
                            )
                        }
                    },
                )
            awaitClose { source.cancel() }
        }

    override suspend fun upload(target: Obj, bytes: ByteArray, mime: String) =
        withContext(Dispatchers.IO) {
            val request = uploadRequest(base, target, bytes, mime)
            client.newCall(request).execute().use { response ->
                if (!response.isSuccessful) throw failure(response, response.body)
                if (target.str("mode") == "local") {
                    val reply = json.parseToJsonElement(response.body!!.string()).obj()
                    if (reply.str("code") != "0")
                        throw ApiError(reply.num("code"), reply.str("request_id"))
                    check(reply.child("data").str("file_id") == target.str("file_id"))
                }
            }
            Unit
        }
}

// Keep the signed query intact. Uploads never use the authenticated REST request builder.
internal fun uploadRequest(base: HttpUrl, target: Obj, bytes: ByteArray, mime: String): Request {
    val local = target.str("mode") == "local"
    val method = target.str("method")
    val raw = target.str("upload_url")
    val id = target.str("file_id")
    require(raw.isNotBlank() && id.isNotBlank() && method in setOf("POST", "PUT"))
    val dst = if (local) requireNotNull(base.resolve(raw)) else raw.toHttpUrl()
    require(dst.username.isEmpty() && dst.password.isEmpty() && dst.fragment == null)
    if (local) {
        val endpoint = requireNotNull(base.resolve("/" + Op.postFilesUpload.path))
        require(dst.isHttps || dst.host == "localhost")
        require(
            dst.scheme == endpoint.scheme && dst.host == endpoint.host && dst.port == endpoint.port
        )
        require(dst.encodedPath == endpoint.encodedPath && method == Op.postFilesUpload.method)
        require(dst.querySize == 2)
        require(dst.queryParameterValues("file_id") == listOf(id))
        require(!dst.queryParameterValues("upload_token").singleOrNull().isNullOrBlank())
    } else require(target.str("mode") == "cos" && dst.isHttps)
    if (!OffsetDateTime.parse(target.str("expires_at")).isAfter(OffsetDateTime.now()))
        throw UploadPermitExpired()
    val headers =
        Headers.Builder()
            .apply {
                target.child("headers").forEach { (name, value) ->
                    val content = value.jsonPrimitive.content
                    require(
                        !name.equals("Authorization", true) ||
                            (!local && !content.startsWith("Bearer ", ignoreCase = true))
                    )
                    set(name, content)
                }
            }
            .build()
    // OkHttp uses the body's media type even when Content-Type was explicitly supplied.
    if (local) require(headers.values("Content-Type") == listOf("application/octet-stream"))
    val type = headers["Content-Type"] ?: mime
    return Request.Builder()
        .url(dst)
        .headers(headers)
        .method(method, bytes.toRequestBody(type.toMediaType()))
        .build()
}
