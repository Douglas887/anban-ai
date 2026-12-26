package com.anban.chat

import com.anban.model.*
import com.anban.network.CallSpec
import com.anban.network.Op.*
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.serialization.json.*

internal enum class Shortcut(val wire: String, val label: String, val route: String) {
    Timetable("view_timetable", "查看课表", "timetable"),
    Health("view_health", "查看健康状态", "health"),
    Profile("edit_profile", "编辑个人资料", "edit-profile"),
    Memory("view_memory", "管理记忆", "memory"),
    Explore("explore", "探索活动", "explore"),
    Schedule("schedule", "查看日程", "schedule"),
}

internal fun shortcuts(data: Obj) =
    (data["actions"] as? JsonArray)
        .orEmpty()
        .mapNotNull { item ->
            Shortcut.entries.find { it.wire == (item as? JsonPrimitive)?.contentOrNull }
        }
        .distinct()

private val quiet = setOf("quiet_start", "quiet_end")
private val profileFields =
    mapOf(
        "profile.nickname" to "昵称",
        "profile.grade" to "年级",
        "profile.bio" to "简介",
        "profile.avatar_file_id" to "头像文件",
        "profile.wake_time" to "起床时间",
        "profile.sleep_time" to "睡觉时间",
        "interests" to "兴趣",
        "goals" to "成长目标",
    )
private val careFields =
    mapOf(
        "enabled" to "接收关怀",
        "types" to "关怀类型",
        "daily_limit" to "每日上限",
        "min_gap_min" to "最短间隔（分钟）",
        "quiet_start" to "免打扰开始",
        "quiet_end" to "免打扰结束",
        "paused_until" to "暂停至",
    )

internal enum class Operation(val wire: String, val title: String, val kind: String) {
    Profile("preview_profile_update", "调整个人资料", "profile_card"),
    Care("preview_care_settings", "调整关怀设置", "profile_card"),
    Memory("preview_memory_update", "保存记忆", "memory_card"),
    Create("preview_create_event", "新增日程", "schedule_card"),
    Update("preview_update_event", "修改日程", "schedule_card"),
    Delete("preview_delete_event", "删除日程", "schedule_card"),
    Schedule("preview_activity_schedule", "将活动加入日程", "schedule_card"),
}

internal data class Preview(
    val operation: Operation,
    val id: String,
    val version: Int,
    val changes: Obj,
    val conflicts: List<Obj>,
    val expires: Instant,
) {
    val partial
        get() = operation.kind == "profile_card"

    val key
        get() = "preview:$id:$version"

    val blocked
        get() =
            conflicts.isNotEmpty() &&
                changes.child("allow_conflict")["after"] != JsonPrimitive(true)

    fun toggle(selection: Set<String>, field: String, on: Boolean): Set<String> {
        val group = if (field in quiet) quiet else setOf(field)
        return if (on) selection + group else selection - group
    }

    fun request(confirm: Boolean, selection: Set<String>, now: Instant): CallSpec? {
        if (!now.isBefore(expires)) return null
        val body = obj("version" to version)
        if (!confirm) return CallSpec(postMessageActionsIdReject, id, body)
        if (blocked) return null
        if (!partial) return CallSpec(postMessageActionsIdConfirm, id, body)
        if (
            selection.isEmpty() ||
                !changes.keys.containsAll(selection) ||
                selection.intersect(quiet).size == 1
        )
            return null
        return CallSpec(
            postMessageActionsIdConfirm,
            id,
            body.with("selected_fields" to selection.sorted()),
        )
    }
}

internal fun Obj.isSelectedAnswer() =
    str("sender") == "assistant" &&
        str("status") == "completed" &&
        this["is_selected"] == JsonPrimitive(true)

internal fun previewOf(block: Obj): Preview? {
    val data = block.child("data")
    val op =
        Operation.entries.find { it.wire == data.str("operation") && it.kind == block.str("type") }
            ?: return null
    val id = block.str("action_id")
    val version = block.num("action_version")
    if (
        id.isBlank() ||
            version <= 0 ||
            data.str("preview_id").isBlank() ||
            block["action_version"] != JsonPrimitive(version) ||
            block["action_id"] != JsonPrimitive(id) ||
            block.str("block_id").isBlank()
    )
        return null
    val fields = data.child("fields")
    val meta = fields.child("_preview")
    val expires = parseTime(meta.str("expires_at")) ?: return null
    val conflicts = meta["conflicts"] as? JsonArray ?: return null
    if (
        conflicts.any {
            it !is Obj || parseTime(it.str("start")) == null || parseTime(it.str("end")) == null
        }
    )
        return null
    val changes = Obj(fields - "_preview")
    if (changes.isEmpty() || changes.keys.intersect(quiet).size == 1) return null
    val allowed =
        when (op) {
            Operation.Profile -> profileFields.keys
            Operation.Care -> careFields.keys
            Operation.Memory -> setOf("proposal")
            else -> setOf("event", "range", "allow_conflict")
        }
    if (!allowed.containsAll(changes.keys)) return null
    if (op.kind == "schedule_card" && "event" !in changes) return null
    if ((op == Operation.Delete || op == Operation.Update) != ("range" in changes)) return null
    if (
        changes.any { (k, v) ->
            v !is Obj ||
                if (k == "range")
                    v.str("scope") !in setOf("single", "future", "all") ||
                        v.str("occurrence_date").isBlank()
                else "before" !in v || "after" !in v
        }
    )
        return null
    return Preview(op, id, version, changes, conflicts.rows(), expires)
}

private val labels =
    profileFields +
        careFields +
        mapOf(
            "proposal" to "记忆内容",
            "event" to "日程",
            "range" to "变更范围",
            "scope" to "适用范围",
            "occurrence_date" to "所选日期",
            "allow_conflict" to "允许时间重叠",
            "title" to "标题",
            "location" to "地点",
            "start" to "开始",
            "end" to "结束",
            "timezone" to "时区",
            "mute_care" to "暂停关怀",
            "reminder_minutes" to "提前提醒（分钟）",
            "repeat" to "重复",
            "frequency" to "频率",
            "content" to "内容",
            "valid_until" to "有效期至",
            "category" to "分类",
            "name" to "名称",
        )

internal fun fieldLabel(key: String) = labels[key] ?: key

private fun parseTime(text: String) =
    runCatching { OffsetDateTime.parse(text).toInstant() }.getOrNull()

internal fun Instant.displayTime(): String =
    atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss"))

internal fun describe(value: JsonElement?, key: String = ""): String =
    when (value) {
        null,
        JsonNull -> "无"
        is JsonArray -> value.joinToString("、") { describe(it) }.ifBlank { "无" }
        is Obj ->
            value.entries.joinToString("\n") { (k, v) -> fieldLabel(k) + "  " + describe(v, k) }
        is JsonPrimitive ->
            when {
                !value.isString && value.booleanOrNull != null -> if (value.boolean) "是" else "否"
                key == "scope" ->
                    when (value.content) {
                        "single" -> "仅本次"
                        "future" -> "本次及以后"
                        else -> "全部"
                    }
                key in setOf("start", "end", "paused_until", "valid_until") ->
                    parseTime(value.content)?.displayTime() ?: value.content
                else -> value.content.ifBlank { "无" }
            }
    }
