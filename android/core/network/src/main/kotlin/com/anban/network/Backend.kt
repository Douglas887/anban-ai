package com.anban.network

import com.anban.common.ApiError
import com.anban.datastore.Credentials
import com.anban.model.*
import com.anban.network.Op.*
import java.io.IOException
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
    private val client =
        OkHttpClient.Builder().followRedirects(false).retryOnConnectionFailure(false).build()
    // A long SSE subscription can outlive idle pooled connections. Only GET may reconnect
    // transparently. Mutations keep their explicit idempotency and replay rules.
    private val reads = client.newBuilder().retryOnConnectionFailure(true).build()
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
                (if (request.method == "GET") reads else client).newCall(request)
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
            val file = bytes.toRequestBody(mime.toMediaType())
            val request = Request.Builder()
            if (target.str("mode") == "local") {
                val dst = target.str("upload_url").toHttpUrl()
                val endpoint = url(CallSpec(postFilesUpload))
                require(dst.scheme == endpoint.scheme && dst.host == endpoint.host && dst.port == endpoint.port)
                require(dst.encodedPath == endpoint.encodedPath && dst.fragment == null)
                require(dst.username.isEmpty() && dst.password.isEmpty())
                require(target.str("method") == "POST" && target.str("file_id").isNotBlank())
                require(dst.queryParameterValues("file_id") == listOf(target.str("file_id")))
                require(!dst.queryParameterValues("upload_token").singleOrNull().isNullOrBlank())
                require(dst.querySize == 2)
                val contentType = target.child("headers").str("Content-Type")
                require(contentType == "application/octet-stream")
                request.url(dst).post(bytes.toRequestBody(contentType.toMediaType()))
            } else {
                val dst = target.str("upload_url").toHttpUrl()
                require(dst.isHttps && target.str("mode") == "cos")
                request.url(dst).method(target.str("method"), file)
                target.child("headers").forEach { (key, v) ->
                    request.header(key, v.jsonPrimitive.content)
                }
            }
            client.newCall(request.build()).execute().use {
                if (!it.isSuccessful) throw failure(it, it.body)
            }
        }
}
