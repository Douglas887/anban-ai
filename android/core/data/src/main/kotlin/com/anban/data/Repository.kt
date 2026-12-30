package com.anban.data

import android.content.Context
import android.net.Uri
import com.anban.common.ApiError
import com.anban.database.*
import com.anban.datastore.LocalStore
import com.anban.model.*
import com.anban.network.*
import com.anban.network.Op.*
import java.io.ByteArrayOutputStream
import java.io.IOException
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.serialization.json.*

class Repository(
    val api: Gateway,
    val tasks: Tasks,
    val local: LocalStore,
    private val context: Context,
) {
    suspend fun get(op: Op, id: String = "", query: Map<String, String> = emptyMap()) =
        api.call(CallSpec(op, id, query = query))

    // The two profile selection endpoints return a list, unlike object-valued writes.
    suspend fun saveTags(interest: Boolean, ids: Collection<String>, custom: Collection<String>) {
        api.call(
            CallSpec(
                if (interest) putUsersMeInterests else putUsersMeGoals,
                body = obj("preset_ids" to ids, "custom" to custom),
            )
        )
    }

    suspend fun send(
        op: Op,
        id: String = "",
        body: Obj? = null,
        query: Map<String, String> = emptyMap(),
    ): Obj = api.call(CallSpec(op, id, body, query)).obj()

    suspend fun photos(
        uris: List<Uri>,
        purpose: String,
        existing: List<String> = emptyList(),
    ): List<String> =
        withContext(Dispatchers.IO) {
            val config =
                get(getFilesConfig).rows().firstOrNull { it.str("purpose") == purpose }
                    ?: throw ApiError(15004)
            val selected = uris.distinct()
            if (
                selected.isEmpty() ||
                    existing.size + selected.size > minOf(10, config.num("max_files"))
            )
                throw ApiError(15002)
            val resolver = context.contentResolver
            var remaining = 40 * 1024 * 1024
            for (id in existing) remaining -= get(getFilesId, id).obj().num("size_bytes")
            val uploaded = mutableListOf<String>()
            try {
                for (uri in selected) {
                    val mime = resolver.getType(uri) ?: throw ApiError(15004)
                    if (config["mime_types"]?.jsonArray?.contains(JsonPrimitive(mime)) != true)
                        throw ApiError(15004)
                    val bytes =
                        (resolver.openInputStream(uri) ?: throw ApiError(15004)).use { input ->
                            val out = ByteArrayOutputStream()
                            val chunk = ByteArray(8192)
                            while (true) {
                                val n = input.read(chunk)
                                if (n < 0) break
                                if (out.size() + n > minOf(remaining, config.num("max_bytes")))
                                    throw ApiError(15002)
                                out.write(chunk, 0, n)
                            }
                            out.toByteArray()
                        }
                    remaining -= bytes.size
                    uploaded.add(api.uploadImage(purpose, bytes, mime))
                }
                existing + uploaded
            } catch (error: Exception) {
                for (id in uploaded) {
                    currentCoroutineContext().ensureActive()
                    runCatching { send(deleteFilesId, id) }
                }
                throw error
            }
        }

    suspend fun follow(task: Pending, show: (Answer) -> Unit) {
        var answer = Answer()
        var attempts = 0
        while (answer.status == "running") {
            try {
                api.stream(CallSpec(getGenerationsIdStream, task.task), answer.seq).collect {
                    answer = answer.apply(it)
                    show(answer)
                }
                if (answer.status == "running") throw IOException()
            } catch (e: Exception) {
                if (e !is IOException && (e as? ApiError)?.code != 15003) throw e
                val current = get(getGenerationsId, task.task).obj()
                when (current.str("state")) {
                    "completed" -> {
                        val result = current.child("result")
                        answer =
                            answer.copy(
                                status = "done",
                                blocks =
                                    result.list("blocks").ifEmpty {
                                        listOf(
                                            obj(
                                                "type" to "text",
                                                "data" to obj("text" to result.str("text")),
                                            )
                                        )
                                    },
                            )
                    }
                    "cancelled",
                    "failed" -> answer = answer.copy(status = "error")
                    else -> {
                        if (++attempts > 3) throw IOException()
                        delay(attempts * 800L)
                    }
                }
                show(answer)
            }
        }
        tasks.finish(task.owner, task.task)
    }
}
