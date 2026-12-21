package com.anban.network

import com.anban.model.*
import java.util.UUID
import kotlinx.coroutines.flow.Flow
import kotlinx.serialization.json.JsonElement

data class CallSpec(
    val op: Op,
    val id: String = "",
    val body: Obj? = null,
    val query: Map<String, String> = emptyMap(),
    val key: String? = if (op.keyed) UUID.randomUUID().toString() else null,
)

interface Gateway {
    suspend fun call(spec: CallSpec): JsonElement

    fun stream(spec: CallSpec, after: Long): Flow<Event>

    suspend fun upload(target: Obj, bytes: ByteArray, mime: String)

    suspend fun restore(): Obj?

    suspend fun clear()
}
