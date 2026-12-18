package com.anban.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*

typealias Obj = JsonObject

val empty = JsonObject(emptyMap())

fun Obj.str(key: String) = (get(key) as? JsonPrimitive)?.contentOrNull.orEmpty()

fun Obj.num(key: String) = str(key).toIntOrNull() ?: 0

fun Obj.flag(key: String) = str(key) == "true"

fun Obj.child(key: String) = get(key) as? Obj ?: empty

fun JsonElement.rows() =
    ((this as? Obj)?.get("items") as? JsonArray ?: this as? JsonArray)
        ?.filterIsInstance<Obj>()
        .orEmpty()

fun Obj.list(key: String) = get(key)?.rows().orEmpty()

fun JsonElement.obj() = this as? Obj ?: error("返回数据格式错误")

fun value(v: Any?): JsonElement =
    when (v) {
        null -> JsonNull
        is JsonElement -> v
        is Number -> JsonPrimitive(v)
        is Boolean -> JsonPrimitive(v)
        is Iterable<*> -> JsonArray(v.map(::value))
        else -> JsonPrimitive(v.toString())
    }

fun obj(vararg pairs: Pair<String, Any?>) = Obj(pairs.associate { it.first to value(it.second) })

fun Obj.with(vararg pairs: Pair<String, Any?>) = Obj(this + obj(*pairs))

val Obj.id
    get() = str("id")

@Serializable
data class Session(
    val access_token: String,
    val refresh_token: String,
    val user: Obj,
    val onboarding: Obj,
    val access_expires_at: String,
    val refresh_expires_at: String,
    val absolute_expires_at: String,
)

data class Event(val sequence: Long, val type: String, val data: Obj)

data class Answer(
    val seq: Long = 0,
    val blocks: List<Obj> = emptyList(),
    val status: String = "running",
    val tool: String = "",
) {
    fun apply(event: Event): Answer {
        if (event.sequence <= seq || status != "running") return this
        val data = event.data
        val next = copy(seq = event.sequence)
        return when (event.type) {
            "delta",
            "block" -> {
                val key = data.str("block_id").also { require(it.isNotBlank()) }
                val index = blocks.indexOfFirst { it.str("block_id") == key }
                val old = blocks.getOrNull(index)?.child("data")?.str("text").orEmpty()
                val block =
                    if (event.type == "block") data
                    else
                        obj(
                            "block_id" to key,
                            "type" to "text",
                            "data" to obj("text" to old + data.str("text")),
                        )
                next.copy(
                    blocks =
                        blocks.toMutableList().apply {
                            if (index < 0) add(block) else set(index, block)
                        }
                )
            }
            "tool_start" -> next.copy(tool = data.str("tool_name"))
            "tool_end" -> next.copy(tool = "")
            "error",
            "done",
            "cancelled" -> next.copy(status = event.type, tool = "")
            else -> next
        }
    }
}
