package com.anban.network

import com.anban.common.ApiError
import com.anban.model.*
import com.anban.network.Op.*
import java.io.IOException
import java.time.Instant
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.*
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** Huawei codes, callback state and credentials are handled exclusively by the business server. */
class HuaweiSync(private val api: Gateway) {
    suspend fun status() = api.call(CallSpec(getHuaweiStatus)).obj()

    suspend fun authorizationUrl(): String {
        val result = api.call(CallSpec(postHuaweiAuthorize)).obj()
        if (!Instant.parse(result.str("expires_at")).isAfter(Instant.now())) throw ApiError(12004)
        val url = result.str("authorize_url").toHttpUrlOrNull() ?: throw ApiError(12003)
        if (
            !url.isHttps ||
                url.host != "oauth-login.cloud.huawei.com" ||
                url.port != 443 ||
                url.encodedPath != "/oauth2/v3/authorize" ||
                url.username.isNotEmpty() ||
                url.password.isNotEmpty() ||
                url.fragment != null ||
                url.queryParameter("state").isNullOrBlank()
        )
            throw ApiError(12003)
        return url.toString()
    }

    suspend fun latest(): Obj? =
        try {
            api.call(CallSpec(getHealthSyncStatus)).obj()
        } catch (e: ApiError) {
            if (e.code == 90006) null else throw e
        }

    suspend fun start(metrics: List<String> = emptyList(), startup: Boolean = false): Obj {
        var body = obj("trigger" to if (startup) "startup" else "manual")
        if (metrics.isNotEmpty()) body = body.with("metrics" to metrics.distinct())
        return submit(CallSpec(postHealthSync, body = body))
    }

    suspend fun disconnect(deleteHistory: Boolean): Obj =
        submit(
            CallSpec(
                deleteHuaweiAuthorization,
                query = mapOf("history" to if (deleteHistory) "delete" else "keep"),
            )
        )

    // A lost HTTP response must not create another task.
    private suspend fun submit(request: CallSpec): Obj {
        try {
            return api.call(request).obj()
        } catch (e: ApiError) {
            if (e.code != 90003) throw e
            delay((e.waitSeconds ?: 1L) * 1000)
        } catch (e: IOException) {
            delay(600)
        }
        return api.call(request).obj()
    }

    suspend fun cleanup(id: String) = api.call(CallSpec(getHuaweiCleanupJob, id)).obj()

    /** API03 sends full snapshots. Recover from GET, never by submitting another POST. */
    fun follow(initial: Obj): Flow<Obj> =
        flow {
                val id = initial.id
                require(id.isNotEmpty())
                var current = initial
                var cursor = 0L
                var attempts = 0
                emit(current)
                while (current.pendingSync()) {
                    try {
                        api.stream(CallSpec(getHealthSyncIdStream, id), cursor).collect { event ->
                            if (event.type == "error")
                                throw ApiError(event.data.num("code"), event.data.str("request_id"))
                            if (event.sequence > cursor && event.type in setOf("progress", "done")) {
                                if (event.data.id != id) throw IOException("Unexpected sync task")
                                cursor = event.sequence
                                current = event.data
                                emit(current)
                            }
                        }
                    } catch (e: ApiError) {
                        if (e.code !in setOf(15003, 12002, 90008)) throw e
                    } catch (_: IOException) {
                        // A final progress event can precede a dropped done frame.
                    }
                    if (!current.pendingSync()) return@flow
                    if (attempts >= 3) throw IOException("Sync stream interrupted")
                    delay(500L shl attempts++)
                    current = api.call(CallSpec(getHealthSyncId, id)).obj()
                    if (current.id != id) throw IOException("Unexpected sync task")
                    emit(current)
                }
            }
            .distinctUntilChanged()
}

fun Obj.pendingSync() = str("status") in setOf("queued", "running")

fun Obj.retryableMetrics() =
    list("metrics")
        .filter { it.str("status") == "failed" && it.num("error_code") == 12002 }
        .map { it.str("metric") }
