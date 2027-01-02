package com.anban.testing

import com.anban.common.ApiError
import com.anban.model.*
import com.anban.network.*
import com.anban.network.Op.*
import java.time.*
import java.util.UUID
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.flow
import kotlinx.serialization.json.*

/** In-memory scenarios. This module is only linked into the demo flavor. */
class Demo(private val ticks: () -> Long = { System.nanoTime() / 1_000_000 }) : Gateway {
    private var user = empty
    private var profile = empty
    private var careConfigured = false
    private val interests =
        listOf(
                Triple("音乐艺术", "photography", "摄影"),
                Triple("音乐艺术", "music", "音乐"),
                Triple("音乐艺术", "drawing", "绘画"),
                Triple("运动健身", "running", "跑步"),
                Triple("运动健身", "basketball", "篮球"),
                Triple("运动健身", "cycling", "骑行"),
                Triple("户外自然", "hiking", "徒步"),
                Triple("户外自然", "camping", "露营"),
                Triple("户外自然", "travel", "旅行"),
                Triple("阅读学习", "reading", "阅读"),
                Triple("阅读学习", "writing", "写作"),
                Triple("阅读学习", "languages", "外语"),
                Triple("生活休闲", "cooking", "美食"),
                Triple("生活休闲", "movies", "电影"),
                Triple("生活休闲", "games", "游戏"),
                Triple("科技探索", "programming", "编程"),
                Triple("科技探索", "robotics", "机器人"),
                Triple("科技探索", "digital", "数码"),
                Triple("社交实践", "volunteering", "志愿服务"),
                Triple("社交实践", "clubs", "社团活动"),
            )
            .map { (category, id, name) -> obj("id" to id, "name" to name, "category" to category) }
    private val goals =
        listOf(
                "regular_sleep" to "规律作息",
                "daily_activity" to "增加日常活动",
                "explore_interests" to "探索兴趣",
                "reading_habit" to "培养阅读习惯",
                "relaxation" to "学会放松",
                "campus_life" to "丰富校园生活",
            )
            .map { (id, name) -> obj("id" to id, "name" to name) }
    private var settings =
        obj("feedback_use" to false, "preview" to "summary", "push_enabled" to false)
    private var care =
        obj("enabled" to false, "daily_limit" to 2, "min_gap_min" to 90, "types" to listOf("break"))
    private val lists = mutableMapOf<Op, MutableList<Obj>>()

    private fun list(op: Op) = lists.getOrPut(op) { mutableListOf() }

    private val messages = mutableMapOf<String, MutableList<Obj>>()
    private val events = mutableMapOf<String, List<Event>>()
    private val rooms = mutableMapOf<String, String>()
    private val results = mutableMapOf<String, Obj>()
    private val cancelled = mutableSetOf<String>()
    private val purposes = mutableMapOf<String, String>()
    private val images = mutableMapOf<String, String>()
    private val replies = mutableMapOf<String, JsonElement>()
    private val used = mutableSetOf<String>()
    private var runningSince = 0L
    private val elapsedMs = mutableMapOf<String, Long>()
    private val completedDays = mutableSetOf<LocalDate>()
    private val feedbackCandidates = mutableMapOf<String, String>()
    private var revision = 1

    private fun id() = UUID.randomUUID().toString()

    private fun now() = OffsetDateTime.now()

    private fun record(data: Obj) = data.with("id" to id(), "version" to 1)

    private fun template() =
        obj(
            "title" to "寻找三种光影",
            "duration_minutes" to 5,
            "instructions" to "在窗边观察桌面、书页和树影，挑一个喜欢的角度拍下来。",
            "category_id" to "photo",
            "direction" to "familiar",
            "rationale" to "只用五分钟，在教室里就能完成。",
        )

    private val samples =
        listOf(
            template(),
            sample("relax", "听一听周围的声音", 2, "放下手里的东西，找一个舒服的坐姿。听听远处和近处各有什么声音。"),
            sample("walk", "走一小圈", 5, "选一条熟悉的路，慢慢走到走廊尽头再回来，留意沿途的颜色。"),
            sample("music", "听完一首歌", 4, "在收藏里选一首歌，戴上耳机。这一遍只留意你喜欢的那件乐器。"),
            sample("plan", "整理今天的安排", 3, "列出今天还想做的三件事，圈出最重要的一件，写下它的第一步。"),
            sample("sketch", "画一件桌上的小物", 5, "挑一件手边的小物件，试着一笔画完它的轮廓，不用擦掉重来。"),
        )
    private var sampleIndex = 0

    private fun sample(category: String, title: String, minutes: Int, instructions: String) =
        obj(
            "category_id" to category,
            "title" to title,
            "duration_minutes" to minutes,
            "instructions" to instructions,
            "direction" to "familiar",
            "rationale" to "课间可以试试，随时可以停下来。",
        )

    private val suggestions = mutableMapOf<String, Obj>()
    private val decided = mutableSetOf<String>()

    private fun carePreview(): Obj {
        fun change(name: String, after: Any) = obj("before" to care[name], "after" to after)
        val fields =
            obj(
                "daily_limit" to change("daily_limit", 1),
                "quiet_start" to change("quiet_start", "22:00"),
                "quiet_end" to change("quiet_end", "07:00"),
                "_preview" to
                    obj(
                        "conflicts" to emptyList<Obj>(),
                        "expires_at" to now().plusMinutes(5).toString(),
                    ),
            )
        return obj(
            "type" to "profile_card",
            "block_id" to "care",
            "action_id" to id(),
            "action_version" to 1,
            "data" to
                obj(
                    "operation" to "preview_care_settings",
                    "preview_id" to id(),
                    "fields" to fields,
                ),
        )
    }

    private fun scheduleFields(): Obj {
        val zone = ZoneId.systemDefault()
        val day = LocalDate.now(zone).plusDays(1)
        val start = day.atTime(15, 0).atZone(zone).toInstant()
        val end = start.plusSeconds(3600)
        val event = obj("end" to end, "start" to start, "title" to "去图书馆复习", "timezone" to zone.id)
        val conflicts =
            eventsOn(day)
                .map { it.child("details") }
                .filter {
                    Instant.parse(it.str("start")) < end && Instant.parse(it.str("end")) > start
                }
                .map { obj("start" to it.str("start"), "end" to it.str("end")) }
        return obj(
            "event" to obj("before" to JsonNull, "after" to event),
            "allow_conflict" to obj("before" to false, "after" to false),
            "_preview" to
                obj("conflicts" to conflicts, "expires_at" to now().plusMinutes(5).toString()),
        )
    }

    private fun schedulePreview(): Obj {
        val fields = scheduleFields()
        return obj(
            "type" to "schedule_card",
            "block_id" to "schedule",
            "action_id" to id(),
            "action_version" to 1,
            "data" to
                obj("operation" to "preview_create_event", "preview_id" to id(), "fields" to fields),
        )
    }

    private fun decidePreview(s: CallSpec): Obj {
        val body = s.body ?: throw ApiError(15001)
        val block =
            messages.values
                .flatten()
                .filter { it.flag("is_selected") && it.str("status") == "completed" }
                .flatMap { it.list("blocks") }
                .firstOrNull { it.str("action_id") == s.id } ?: throw ApiError(15001)
        val fields = block.child("data").child("fields")
        if (
            s.id in decided ||
                body.num("version") != block.num("action_version") ||
                !now().isBefore(OffsetDateTime.parse(fields.child("_preview").str("expires_at")))
        )
            throw ApiError(15001)
        if (block.str("type") == "schedule_card") {
            if (s.op == postMessageActionsIdConfirm) {
                val current = scheduleFields()
                if (
                    fields.child("_preview").list("conflicts").isNotEmpty() ||
                        current.child("_preview").list("conflicts").isNotEmpty() ||
                        current.child("event") != fields.child("event")
                )
                    throw ApiError(15001)
                list(getPersonalEvents)
                    .add(0, record(obj("details" to fields.child("event").child("after"))))
            }
            decided.add(s.id)
            return obj("changed" to (s.op == postMessageActionsIdConfirm))
        }
        if ((fields.keys - "_preview").any { fields.child(it)["before"] != (care[it] ?: JsonNull) })
            throw ApiError(15001)
        if (s.op == postMessageActionsIdConfirm) {
            val keys =
                body["selected_fields"]?.jsonArray?.map { it.jsonPrimitive.content }.orEmpty()
            if (
                keys.isEmpty() ||
                    keys.any { it !in fields || it == "_preview" } ||
                    ("quiet_start" in keys) != ("quiet_end" in keys)
            )
                throw ApiError(90001)
            care = Obj(care + keys.associateWith { fields.child(it).getValue("after") })
            careConfigured = true
        }
        decided.add(s.id)
        return obj("changed" to true)
    }

    private fun generation(room: String): Obj {
        val prompt =
            messages[room]?.lastOrNull { it.str("sender") == "user" }?.str("text").orEmpty()
        val activity =
            samples[
                when {
                    "拍照" in prompt || "摄影" in prompt -> 0
                    "放松" in prompt || "累" in prompt -> 1
                    "运动" in prompt || "散步" in prompt -> 2
                    "歌" in prompt || "音乐" in prompt -> 3
                    "安排" in prompt || "计划" in prompt -> 4
                    "画" in prompt -> 5
                    else -> 0
                }]
        val recId = id()
        suggestions[recId] = activity
        val task = id()
        val answer = id()
        val memory =
            list(getMemories).firstOrNull {
                it.str("valid_until").isEmpty() ||
                    OffsetDateTime.parse(it.str("valid_until")) > now()
            }
        val preview = "关怀设置" in prompt
        val schedule = prompt.trim() == "帮我安排明天15点去图书馆复习"
        val text =
            if (schedule) "预留一小时复习，确认后才会写入日程。"
            else if (preview) "可以减少每天的关怀次数，夜间暂停打扰。确认前不会修改设置。"
            else if (memory == null) "可以试试「${activity.str("title")}」，给自己留几分钟。"
            else "你确认过「${memory.str("content")}」。今天可以试试这件小事。"
        val timeline = mutableListOf<Event>()
        fun add(type: String, data: Obj) {
            timeline.add(Event(timeline.size + 1L, type, data))
        }
        add("start", obj("generation_id" to task))
        text.chunked(4).forEach { add("delta", obj("block_id" to "txt", "text" to it)) }
        if (schedule) add("block", schedulePreview())
        else if (preview) {
            add("block", carePreview())
            add(
                "block",
                obj(
                    "type" to "suggested_actions",
                    "block_id" to "shortcuts",
                    "data" to
                        obj("actions" to listOf("view_timetable", "view_health", "edit_profile")),
                ),
            )
        } else
            add(
                "block",
                obj(
                    "type" to "activity_card",
                    "block_id" to "card",
                    "recommendation_id" to recId,
                    "data" to activity,
                ),
            )
        add("done", obj("generation_id" to task, "message_id" to answer))
        events[task] = timeline
        rooms[task] = room
        return obj(
            "id" to task,
            "message_id" to messages[room]?.lastOrNull()?.id,
            "state" to "queued",
            "last_event_id" to 0,
        )
    }

    override fun stream(spec: CallSpec, after: Long) = flow {
        val timeline = events[spec.id] ?: throw ApiError(15003)
        for (e in timeline) {
            if (e.sequence <= after) continue
            delay(80)
            if (spec.id in cancelled) {
                emit(Event(e.sequence, "cancelled", obj("generation_id" to spec.id)))
                break
            }
            if (e.type == "done" && spec.id !in results) {
                val blocks = timeline.fold(Answer()) { a, b -> a.apply(b) }.blocks
                val msg =
                    obj(
                        "id" to e.data.str("message_id"),
                        "sender" to "assistant",
                        "is_selected" to true,
                        "status" to "completed",
                        "blocks" to blocks,
                        "version" to 1,
                    )
                results[spec.id] = msg
                messages.getOrPut(rooms.getValue(spec.id)) { mutableListOf() }.add(msg)
            }
            emit(e)
        }
    }

    override suspend fun restore(): Obj? = null

    override suspend fun clear() {
        user = empty
        profile = empty
        careConfigured = false
        lists.clear()
        messages.clear()
        events.clear()
        rooms.clear()
        results.clear()
        replies.clear()
        images.clear()
        used.clear()
        suggestions.clear()
        decided.clear()
        sampleIndex = 0
        elapsedMs.clear()
        completedDays.clear()
        feedbackCandidates.clear()
        cancelled.clear()
        purposes.clear()
        settings = obj("feedback_use" to false, "preview" to "summary", "push_enabled" to false)
        care =
            obj(
                "enabled" to false,
                "daily_limit" to 2,
                "min_gap_min" to 90,
                "types" to listOf("break"),
            )
        revision = 1
    }

    override suspend fun upload(target: Obj, bytes: ByteArray, mime: String) {
        images[target.str("file_id")] =
            "data:$mime;base64," + android.util.Base64.encodeToString(bytes, 2)
    }

    override suspend fun call(spec: CallSpec): JsonElement {
        spec.key?.let {
            replies[it]?.let { r ->
                return r
            }
        }
        val result = dispatch(spec)
        spec.key?.let { replies[it] = result }
        return result
    }

    private fun eventsOn(day: LocalDate): List<Obj> =
        list(getPersonalEvents).mapNotNull { row ->
            val event = row.child("details")
            val zone =
                event.str("timezone").takeIf { it.isNotBlank() }?.let { ZoneId.of(it) }
                    ?: ZoneId.systemDefault()
            val first = OffsetDateTime.parse(event.str("start")).atZoneSameInstant(zone)
            val rule = event.child("repeat")
            val days =
                rule["weekdays"]?.jsonArray?.map { it.jsonPrimitive.int }
                    ?: listOf(first.dayOfWeek.value)
            if (
                day < first.toLocalDate() ||
                    (rule.isEmpty() && day != first.toLocalDate()) ||
                    (rule.str("frequency") == "weekly" && day.dayOfWeek.value !in days) ||
                    (rule.str("until").isNotEmpty() && day > LocalDate.parse(rule.str("until"))) ||
                    (row.str("cutoff").isNotEmpty() && day >= LocalDate.parse(row.str("cutoff")))
            )
                return@mapNotNull null
            val override = row.child("exceptions")[day.toString()]
            if (override == JsonNull) return@mapNotNull null
            val delta = day.toEpochDay() - first.toLocalDate().toEpochDay()
            val end = OffsetDateTime.parse(event.str("end")).atZoneSameInstant(zone)
            val current =
                override as? Obj
                    ?: event.with(
                        "start" to first.plusDays(delta).toInstant(),
                        "end" to end.plusDays(delta).toInstant(),
                    )
            row.with("details" to current, "occurrence_date" to day)
        }

    private fun dispatch(s: CallSpec): JsonElement {
        val b = s.body ?: empty
        val ack = obj("changed" to true)
        val ver = b.num("version")
        val history = list(getActionsHistory)
        fun row(op: Op) = list(op).find { it.id == s.id } ?: throw ApiError(90006)
        fun add(op: Op, data: Obj) = record(data).also { list(op).add(0, it) }
        fun remove(op: Op): Obj {
            list(op).remove(row(op))
            return ack
        }
        fun replace(op: Op, next: Obj): Obj {
            val prev = row(op)
            if (ver > 0 && ver != prev.num("version")) throw ApiError(90004)
            return next.with("version" to prev.num("version") + 1).also {
                list(op)[list(op).indexOf(prev)] = it
            }
        }
        fun duration(a: Obj, now: Long) =
            (elapsedMs[a.id] ?: 0L) +
                if (a.str("status") == "running") (now - runningSince).coerceAtLeast(0) else 0L
        fun progress(a: Obj) = a.with("elapsed_seconds" to duration(a, ticks()) / 1000)
        fun invalidateCandidate(id: String) {
            val candidate = feedbackCandidates.remove(id) ?: return
            list(getMemoriesCandidates).removeAll { it.id == candidate }
        }
        fun proposeFeedback(feedback: Obj): Obj {
            val input = feedback.child("entry")
            invalidateCandidate(feedback.id)
            if (
                input.flag("allow_personalization") &&
                    settings.flag("feedback_use") &&
                    input.str("text").isNotBlank()
            ) {
                val candidate =
                    add(
                        getMemoriesCandidates,
                        obj(
                            "proposed" to
                                obj("content" to input.str("text"), "category" to "interest")
                        ),
                    )
                feedbackCandidates[feedback.id] = candidate.id
            }
            return feedback
        }
        return when (s.op) {
            postAuthLogin,
            postAuthRegister -> {
                user = obj("username" to b.str("username"), "public_id" to "DEMO")
                list(getConversations).add(obj("id" to "main", "kind" to "main", "version" to 1))
                add(
                    getNotifications,
                    obj("category" to "system", "title" to "欢迎来到安伴", "body" to "试着问问课间能做些什么。"),
                )
                obj("user" to user, "onboarding" to obj("status" to "pending"))
            }
            getAuthMe -> user
            postAuthLogout,
            patchAuthPassword,
            patchUsersMeOnboarding -> ack
            getUsersMeProfile -> profile
            patchUsersMeProfile -> Obj(profile + b).also { profile = it }
            getUsersMeSettings -> settings
            patchUsersMeSettings ->
                Obj(settings + b).also {
                    settings = it
                    if (!settings.flag("feedback_use"))
                        feedbackCandidates.keys.toList().forEach { id -> invalidateCandidate(id) }
                }
            getCareSettings -> care
            postMessageActionsIdConfirm,
            postMessageActionsIdReject -> decidePreview(s)
            patchCareSettings ->
                Obj((care + b).filterValues { it != JsonNull }).also {
                    care = it
                    careConfigured = true
                }
            getGoals -> value(goals)
            getInterests -> value(interests)
            putUsersMeGoals,
            putUsersMeInterests -> {
                val items =
                    list(if (s.op == putUsersMeGoals) getUsersMeGoals else getUsersMeInterests)
                items.clear()
                val catalog = if (s.op == putUsersMeGoals) goals else interests
                val ids = b.getValue("preset_ids").jsonArray.map { it.jsonPrimitive.content }
                items.addAll(catalog.filter { it.id in ids })
                b.getValue("custom").jsonArray.forEach {
                    val name = it.jsonPrimitive.content.trim()
                    if (items.none { tag -> tag.str("name").equals(name, ignoreCase = true) })
                        items.add(record(obj("name" to name)))
                }
                value(items)
            }
            postConversations -> add(getConversations, b.with("kind" to "topic"))
            patchConversationsId -> replace(getConversations, Obj(row(getConversations) + b))
            deleteConversationsId -> {
                messages.remove(s.id)
                remove(getConversations)
            }
            deleteConversationsIdMessages -> {
                messages.remove(s.id)
                ack
            }
            getConversationsIdMessages -> value(messages[s.id].orEmpty().asReversed())
            postConversationsIdMessages -> {
                if (b.str("mode") == "interrupt")
                    cancelled.addAll(rooms.filterValues { it == s.id }.keys - results.keys)
                messages
                    .getOrPut(s.id) { mutableListOf() }
                    .add(record(b.with("sender" to "user", "status" to "completed")))
                generation(s.id)
            }
            patchMessagesId,
            deleteMessagesId,
            postMessagesIdRegenerate -> {
                val (room, items) = messages.entries.first { it.value.any { m -> m.id == s.id } }
                val index = items.indexOfFirst { it.id == s.id }
                if (s.op == deleteMessagesId) {
                    items.removeAt(index)
                    ack
                } else {
                    if (s.op == patchMessagesId) items[index] = Obj(items[index] + b)
                    for (i in index..items.lastIndex) if (items[i].str("sender") == "assistant")
                        items[i] = items[i].with("is_selected" to false)
                    generation(room)
                }
            }
            postMessagesIdSelect -> {
                val items = messages.values.first { it.any { m -> m.id == s.id } }
                val i = items.indexOfFirst { it.id == s.id }
                val start = items.subList(0, i).indexOfLast { it.str("sender") == "user" } + 1
                for (j in start..items.lastIndex) {
                    if (items[j].str("sender") == "user") break
                    items[j] = items[j].with("is_selected" to (j == i))
                }
                items[i]
            }
            postGenerationsIdCancel -> {
                cancelled.add(s.id)
                ack
            }
            getGenerationsId ->
                obj(
                    "state" to
                        if (s.id in results) "completed"
                        else if (s.id in cancelled) "cancelled" else "running",
                    "result" to results[s.id],
                )
            getActivitiesCategories -> value(listOf(obj("id" to "photo", "name" to "摄影")))
            postRecommendationsIdSchedule -> {
                if (!used.add(s.id)) throw ApiError(15001)
                val event =
                    add(
                        getPersonalEvents,
                        obj(
                            "details" to
                                b.with("title" to (suggestions[s.id] ?: template()).str("title"))
                        ),
                    )
                add(
                    getActionsHistory,
                    obj(
                        "status" to "accepted",
                        "recommendation_id" to s.id,
                        "elapsed_seconds" to 0,
                        "planned_event_id" to event.id,
                    ),
                )
            }
            getActionsUpcoming ->
                value(
                    history.filter {
                        it.containsKey("planned_event_id") && it.str("status") == "accepted"
                    }
                )
            getActivitiesTemplates ->
                value(
                    samples.map {
                        obj(
                            "id" to it.str("category_id"),
                            "title" to it.str("title"),
                            "category_id" to it.str("category_id"),
                            "duration_minutes" to it.num("duration_minutes"),
                            "instructions" to it.str("instructions"),
                        )
                    }
                )
            postActivitiesRecommendations -> {
                val available = b.num("available_minutes")
                if (samples.none { it.num("duration_minutes") <= available })
                    return value(emptyList<Obj>())
                val base =
                    samples.find { it.str("title") == b.str("description") } ?: samples[sampleIndex]
                sampleIndex = (samples.indexOf(base) + 1) % samples.size
                val activity =
                    if (available >= base.num("duration_minutes")) base
                    else
                        base.with("duration_minutes" to available, "rationale" to "按空闲时间缩短，试一小步就好。")
                val rec = record(obj("status" to "recommended", "activity" to activity))
                suggestions[rec.id] = activity
                value(listOf(rec))
            }
            postActivitiesFavorites -> {
                val id = b.str("recommendation_id")
                val activity = suggestions[id] ?: throw ApiError(90006)
                list(getActivitiesFavorites).find { it.str("recommendation_id") == id }
                    ?: add(
                        getActivitiesFavorites,
                        b.with("recommendation" to obj("id" to id, "activity" to activity)),
                    )
            }
            deleteActivitiesFavoritesId -> remove(getActivitiesFavorites)
            postRecommendationsIdSkip,
            postRecommendationsIdAccept -> {
                if (!used.add(s.id)) throw ApiError(15001)
                if (s.op == postRecommendationsIdSkip) ack
                else
                    add(
                        getActionsHistory,
                        obj(
                            "recommendation_id" to s.id,
                            "elapsed_seconds" to 0,
                            "status" to "accepted",
                        ),
                    )
            }
            getActionsCurrent ->
                progress(
                    history.firstOrNull { it.str("status") == "running" } ?: throw ApiError(90006)
                )
            getActionsIdProgress -> progress(row(getActionsHistory))
            postActionsIdStart,
            postActionsIdResume,
            postActionsIdPause,
            postActionsIdComplete,
            postActionsIdCancel -> {
                val old = row(getActionsHistory)
                val valid =
                    when (s.op) {
                        postActionsIdStart -> old.str("status") == "accepted"
                        postActionsIdResume -> old.str("status") == "paused"
                        postActionsIdPause -> old.str("status") == "running"
                        else -> old.str("status") in setOf("accepted", "running", "paused")
                    }
                if (!valid) throw ApiError(90004)
                if (s.op == postActionsIdComplete && !b.flag("confirmed")) throw ApiError(90001)
                val status =
                    when (s.op) {
                        postActionsIdPause -> "paused"
                        postActionsIdComplete -> "completed"
                        postActionsIdCancel -> "cancelled"
                        else -> "running"
                    }
                if (status == "running" && history.any { it.str("status") == "running" })
                    throw ApiError(17001)
                val now = ticks()
                val total = duration(old, now)
                val updated =
                    replace(
                        getActionsHistory,
                        old.with("status" to status, "elapsed_seconds" to total / 1000),
                    )
                elapsedMs[old.id] = total
                if (status == "running") runningSince = now
                if (status == "completed") completedDays.add(LocalDate.now())
                updated
            }
            getGrowthOverview -> {
                val completed = history.filter { it.str("status") == "completed" }
                obj(
                    "completed" to completed.size,
                    "duration_seconds" to completed.sumOf { it.num("elapsed_seconds") },
                    "active_days" to completedDays.size,
                    "categories" to
                        completed
                            .mapNotNull {
                                suggestions[it.str("recommendation_id")]?.str("category_id")
                            }
                            .distinct()
                            .size,
                    "badges" to list(getAchievements).size,
                )
            }
            postActionsIdFeedback,
            postRecommendationsIdFeedback ->
                proposeFeedback(add(getFeedbackHistory, obj("entry" to b)))
            deleteFeedbackId -> remove(getFeedbackHistory).also { invalidateCandidate(s.id) }
            postMemoriesCandidatesIdReject -> remove(getMemoriesCandidates)
            postMemoriesCandidatesIdConfirm,
            postMemories -> {
                val entry =
                    if (s.op == postMemories) b
                    else {
                        remove(getMemoriesCandidates)
                        b.child("entry")
                    }
                add(
                    getMemories,
                    entry.with(
                        "confirmed_at" to now(),
                        "source" to if (s.op == postMemories) "manual" else "feedback",
                    ),
                )
            }
            patchMemoriesId -> replace(getMemories, Obj(row(getMemories) + b.child("entry")))
            deleteMemoriesId -> remove(getMemories)
            getHuaweiStatus -> obj("status" to "none", "scopes" to emptyList<String>())
            postHuaweiAuthorize -> throw ApiError(12003)
            getHealthTrends -> obj("points" to emptyList<Obj>())
            getHealthOverview -> obj("values" to emptyList<Obj>())
            postHealthManualRecords -> add(getHealthManualRecords, obj("entry" to b))
            deleteHealthManualRecordsId -> remove(getHealthManualRecords)
            getNotificationsUnreadCount ->
                obj("total" to list(getNotifications).count { !it.containsKey("read_at") })
            getNotifications ->
                value(
                    list(getNotifications).filter {
                        s.query["category"] in listOf(null, it.str("category"))
                    }
                )
            getNotificationsId -> row(getNotifications)
            postNotificationsIdRead ->
                replace(getNotifications, row(getNotifications).with("read_at" to now()))
            postNotificationsReadAll -> {
                list(getNotifications).replaceAll {
                    if (
                        s.query["category"] in listOf(null, it.str("category")) &&
                            b.str("category") in listOf("", it.str("category"))
                    )
                        it.with("read_at" to now())
                    else it
                }
                ack
            }
            deleteNotificationsId -> remove(getNotifications)
            getFilesConfig ->
                value(
                    listOf("chat", "timetable", "artwork", "avatar").map {
                        obj(
                            "purpose" to it,
                            "max_files" to if (it == "avatar") 1 else 10,
                            "max_bytes" to 5000000,
                            "mime_types" to listOf("image/jpeg", "image/png", "image/webp"),
                        )
                    }
                )
            postFilesPrepare -> obj("file_id" to id().also { purposes[it] = b.str("purpose") })
            getFilesId ->
                obj(
                    "id" to s.id,
                    "status" to "ready",
                    "size_bytes" to (images[s.id]?.substringAfter(',')?.length ?: 0) * 3 / 4,
                    "purpose" to purposes[s.id],
                )
            deleteFilesId -> {
                images.remove(s.id)
                purposes.remove(s.id)
                ack
            }
            getMemoriesId -> row(getMemories)
            patchFeedbackId ->
                proposeFeedback(replace(getFeedbackHistory, Obj(row(getFeedbackHistory) + b)))
            getUsersMeOverview -> {
                val selected = list(getUsersMeInterests)
                val targets = list(getUsersMeGoals)
                var percent = 0
                if (profile.str("nickname").isNotBlank() || profile.str("grade").isNotBlank())
                    percent += 20
                if (selected.isNotEmpty()) percent += 25
                if (targets.isNotEmpty()) percent += 20
                if (profile.str("wake_time").isNotBlank() && profile.str("sleep_time").isNotBlank())
                    percent += 15
                if (careConfigured) percent += 20
                obj(
                    "profile" to profile,
                    "interests" to selected,
                    "goals" to targets,
                    "completeness" to obj("percent" to percent),
                )
            }
            postFilesComplete -> obj("status" to "ready", "id" to b.str("file_id"))
            getFilesIdAccess -> obj("url" to images[s.id])
            postSemesters -> add(getSemesters, obj("details" to b))
            getTimetable ->
                obj(
                    "courses" to list(getTimetable),
                    "version" to revision,
                    "exceptions" to list(postTimetableExceptions),
                )
            patchCoursesId -> {
                if (ver != revision) throw ApiError(14001)
                val updated =
                    row(getTimetable).with("course" to b.child("course"), "version" to ++revision)
                list(getTimetable).replaceAll { if (it.id == s.id) updated else it }
                updated
            }
            patchPersonalEventsId,
            deletePersonalEventsId -> {
                val current = row(getPersonalEvents)
                val deleting = s.op == deletePersonalEventsId
                val scope = if (deleting) s.query["scope"] else b.str("scope")
                val date =
                    if (deleting) s.query.getValue("occurrence_date") else b.str("occurrence_date")
                val event = b.child("event")
                when (scope) {
                    "single" ->
                        replace(
                            getPersonalEvents,
                            current.with(
                                "exceptions" to
                                    current
                                        .child("exceptions")
                                        .with(date to if (deleting) null else event)
                            ),
                        )
                    "future" -> {
                        replace(getPersonalEvents, current.with("cutoff" to date))
                        if (deleting) ack else add(getPersonalEvents, obj("details" to event))
                    }
                    else ->
                        if (deleting) remove(getPersonalEvents)
                        else {
                            val old = current.child("details")
                            replace(
                                getPersonalEvents,
                                current.with("details" to old.with("title" to event.str("title"))),
                            )
                        }
                }
            }
            getSchedulesCurrentScene -> obj("scene" to "free_time")
            postSchedulesSuggestions -> value(emptyList<Obj>())
            postCourses -> {
                if (ver != revision) throw ApiError(14001)
                revision++
                add(getTimetable, b)
            }
            deleteCoursesId -> {
                revision++
                remove(getTimetable)
            }
            postTimetableExceptions -> {
                revision++
                add(postTimetableExceptions, b)
            }
            postTimetableRecognize -> record(obj("version" to revision))
            getTimetableImportsId ->
                obj(
                    "id" to s.id,
                    "version" to revision,
                    "status" to "ready",
                    "courses" to
                        listOf(
                            obj(
                                "name" to "摄影基础",
                                "id" to "sample",
                                "times" to
                                    listOf(
                                        obj(
                                            "weekday" to 2,
                                            "first_slot" to 1,
                                            "last_slot" to 2,
                                            "weeks" to listOf(1, 2, 3),
                                        )
                                    ),
                            )
                        ),
                    "issues" to listOf(obj("field" to "示例课表", "reason" to "演示使用固定课程，请核对节次")),
                    "diff" to obj("absent" to list(getTimetable).map { it.id }),
                )
            postTimetableImport -> {
                if (ver != revision) throw ApiError(14001)
                if (b.str("mode") == "replace") {
                    val ids = b["remove_ids"]!!.jsonArray.map { it.jsonPrimitive.content }
                    list(getTimetable).removeAll { it.id in ids }
                }
                b.list("courses").forEach { add(getTimetable, it) }
                revision++
                ack
            }
            postSchedulesCheckConflicts -> {
                val start = OffsetDateTime.parse(b.str("start")).toInstant()
                val end = OffsetDateTime.parse(b.str("end")).toInstant()
                obj(
                    "conflicts" to
                        eventsOn(start.atZone(ZoneId.systemDefault()).toLocalDate()).filter {
                            val details = it.child("details")
                            OffsetDateTime.parse(details.str("start")).toInstant() < end &&
                                OffsetDateTime.parse(details.str("end")).toInstant() > start
                        }
                )
            }
            postPersonalEvents -> add(getPersonalEvents, obj("details" to b.child("event")))
            getPersonalEvents -> value(eventsOn(LocalDate.parse(s.query.getValue("start_date"))))
            else -> if (s.op.method == "GET") value(list(s.op)) else throw ApiError(90006)
        }
    }
}
