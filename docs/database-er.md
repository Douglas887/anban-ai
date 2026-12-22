# 数据库实体关系图 · 设计稿

[数据字典](database-dictionary.md)列出字段和约束。[总体设计](database-design.md)解释状态转换、删除和并发规则。顶部分别标明当前物理关系，后续分域图保留原候选设计。

API01–10基础71张表，API12第十一迁移追加三张工具支撑表，当前共74张物理表；精确键和字段见[Prisma模型](../backend/prisma/schema.prisma)。以下新增图表示当前结构，后续分域图保留66张业务候选关系。八张额外支撑表用于恢复、一致性及受控预览；均只在随机隔离库验证。生产关怀触发源、推送渠道、真实华为、识别器、生产AI与COS仍未接入。

当前API12物理关系如下。grant按task/attempt唯一，call按grant/外部call_id唯一；preview.call_id引用调用记录UUID，一个调用最多一份预览，action_id可空且唯一。message_actions.preview_id是服务端双向核对的引用，不另设循环数据库外键。

```mermaid
erDiagram
    users ||--o{ ai_tool_grants : user_id
    ai_generation_tasks ||--o{ ai_tool_grants : task_id
    ai_tool_grants ||--o{ ai_tool_calls : grant_id
    ai_tool_grants ||--o{ ai_tool_previews : grant_id
    ai_tool_calls ||--o| ai_tool_previews : call_id
    users ||--o{ ai_tool_previews : user_id
    message_actions o|--o| ai_tool_previews : action_id
```

```mermaid
erDiagram
    users ||--o{ external_authorizations : user_id
    external_authorizations ||--o| authorization_credentials : authorization_id
    external_authorizations ||--o{ authorization_cleanup_tasks : authorization_id
    external_authorizations ||--o{ health_sync_batches : authorization_id
    health_sync_batches ||--o{ health_sync_tasks : batch_id
    health_sync_tasks ||--o{ health_sync_logs : task_id
```

当前D04物理关系如下。current_correction_id与record_id是按指标白名单、本人来源、授权代次及版本复核的受控引用，不冒充跨表数据库外键；订正保留独立代次，原明细归档后仍能清理。

```mermaid
erDiagram
    external_authorizations ||--o{ health_data_sources : authorization_id
    health_data_sources ||--o{ sleep_records : source_id
    health_data_sources ||--o{ heart_rate_records : source_id
    health_data_sources ||--o{ step_records : source_id
    health_data_sources ||--o{ activity_records : source_id
    health_data_sources ||--o{ health_record_corrections : source_id
    users ||--o{ health_record_corrections : user_id
    users ||--o{ health_daily_summaries : user_id
    users ||--o{ health_baselines : user_id
    users ||--o{ manual_health_records : user_id
```

当前D05物理关系如下。课程软删除，原时段归档后保留例外；parent_event_id是服务端核验同用户的历史引用，未声明自引用外键。会话ID绑定由服务端重验，不复制令牌。

```mermaid
erDiagram
    users ||--o{ semesters : user_id
    semesters ||--o{ class_time_slots : semester_id
    semesters ||--o{ courses : semester_id
    courses ||--o{ course_schedules : course_id
    class_time_slots ||--o{ course_schedules : first_slot_id
    class_time_slots ||--o{ course_schedules : last_slot_id
    course_schedules ||--o{ schedule_exceptions : schedule_id
    users ||--o{ personal_events : user_id
    personal_events ||--o{ personal_event_exceptions : event_id
    semesters ||--o{ timetable_import_tasks : semester_id
    timetable_import_tasks ||--o{ timetable_import_files : task_id
    files ||--o{ timetable_import_files : file_id
    users ||--o{ schedule_change_logs : user_id
```

当前D06物理关系如下。messages与任务的输入/回答循环外键在建表后追加；selected_parent_id是服务端核验同提问的唯一选择占位，不冒充另一个用户授权。

```mermaid
erDiagram
    users ||--o{ conversations : user_id
    users ||--o| conversations : main_owner_id
    conversations ||--o{ messages : conversation_id
    messages o|--o{ messages : parent_message_id
    conversations ||--o{ ai_generation_tasks : conversation_id
    messages ||--o{ ai_generation_tasks : input_message_id
    ai_generation_tasks o|--o| messages : generation_task_id
    ai_generation_tasks ||--o{ generation_events : task_id
    messages ||--o{ message_attachments : message_id
    files ||--o{ message_attachments : file_id
    messages ||--o{ message_actions : message_id
    conversations ||--o{ conversation_summaries : conversation_id
    files ||--o{ file_references : file_id
```

## 跨域总览

API08的行动关系如下。running_owner_id为可空唯一运行占位，服务端同时核对其等于行动本人；完成图片通过通用引用关联，不把多态owner_id画成物理外键。健康辅助表保留，但当前不读取或自动写入真实穿戴关联。

```mermaid
erDiagram
    activity_categories ||--o{ activity_templates : category_id
    activity_categories ||--o{ activity_recommendations : category_id
    activity_templates o|--o{ activity_recommendations : template_id
    users ||--o{ activity_recommendations : user_id
    messages o|--o{ activity_recommendations : message_id
    activity_recommendations ||--o| user_activities : recommendation_id
    users ||--o{ user_activities : user_id
    users o|--o| user_activities : running_owner_id
    personal_events o|--o| user_activities : planned_event_id
    user_activities ||--o{ activity_status_logs : activity_id
    user_activities ||--o| activity_checkins : activity_id
    user_activities ||--o{ activity_health_links : activity_id
    health_data_sources ||--o{ activity_health_links : source_id
    users ||--o{ activity_favorites : user_id
    activity_recommendations ||--o{ activity_favorites : recommendation_id
    users ||--o{ user_achievements : user_id
    achievements ||--o{ user_achievements : achievement_id
```

API07的记忆关联如下；生成快照通过用户记忆版本与有效期守卫，不依赖模型自行声明权限。候选提议与确认记忆分别保存，变更历史不复制正文。

```mermaid
erDiagram
    users ||--o{ user_memories : user_id
    users ||--o{ memory_candidates : user_id
    messages o|--o{ memory_candidates : source_message_id
    user_memories o|--o{ memory_candidates : target_id
    user_memories o|--o{ memory_candidates : confirmed_memory_id
    user_memories ||--o{ memory_change_logs : memory_id
    memory_candidates o|--o{ memory_change_logs : candidate_id
```

箭头表示数据流或依赖。分域 ER 图只展开本域主键、外键和直接关联。连线标注子表字段，另一端的单线或分叉表示最多一行或多行，圆圈表示允许缺失。跨域表在所属章节展开。多态文件引用的业务目标由服务端校验，不绘制成物理外键。

API09当前物理关系如下。反馈按推荐唯一，行动关联可空；候选来源为聊天或反馈二选一，由服务端核验归属、版本和双重授权。可空追问消息关联保留，但本轮不自动创建消息。

```mermaid
erDiagram
    users ||--o{ user_feedback : user_id
    activity_recommendations ||--o| user_feedback : recommendation_id
    user_activities o|--o{ user_feedback : activity_id
    user_feedback ||--o{ feedback_tag_relations : feedback_id
    feedback_tags ||--o{ feedback_tag_relations : tag_id
    user_feedback ||--o| feedback_analysis : feedback_id
    messages o|--o{ feedback_analysis : followup_message_id
    user_feedback o|--o{ memory_candidates : feedback_id
```

第十迁移的D10物理关系如下。通知按本人/事件唯一，关怀通知按任务唯一；推送绑定同时关联登录设备与会话，投递尝试记录绑定代次。任务的可信来源、生成任务care_refs是服务端复核的引用，不绘制成不存在的跨表外键。

```mermaid
erDiagram
    users ||--o{ care_tasks : user_id
    care_rules ||--o{ care_tasks : rule_id
    care_tasks ||--o{ care_decision_logs : task_id
    users ||--o{ notifications : user_id
    care_tasks o|--o| notifications : care_task_id
    messages o|--o{ notifications : message_id
    user_devices ||--o{ push_devices : device_id
    user_sessions ||--o{ push_devices : session_id
    notifications ||--o{ notification_deliveries : notification_id
    push_devices ||--o{ notification_deliveries : push_device_id
```

```mermaid
flowchart TD
    D01[账号与认证] --> D02[资料与偏好]
    D01 --> D03[授权与同步]
    D03 --> D04[穿戴记录与基线]
    D01 --> D05[课表与日程]
    D02 --> D06[对话与文件]
    D04 --> D06
    D05 --> D06
    D06 <--> D07[长期记忆]
    D06 --> D08[探索与行动]
    D04 --> D08
    D08 --> D09[反馈]
    D09 --> D07
    D02 --> D10[关怀与通知]
    D05 --> D10
    D10 --> D06
```

## D01 账号与认证

```mermaid
erDiagram
    users {
        bigint id PK
    }
    roles {
        bigint id PK
    }
    user_roles {
        bigint id PK
        bigint user_id FK
        bigint role_id FK
    }
    user_devices {
        bigint id PK
        bigint user_id FK
    }
    user_sessions {
        bigint id PK
        bigint user_id FK
        bigint device_id FK
    }
    login_logs {
        bigint id PK
        bigint user_id FK
        bigint device_id FK
    }
    idempotency_records {
        bigint id PK
        bigint user_id FK
    }
    users ||..o{ user_roles : user_id
    roles ||..o{ user_roles : role_id
    users ||..o{ user_devices : user_id
    users ||..o{ user_sessions : user_id
    user_devices ||..o{ user_sessions : device_id
    users |o..o{ login_logs : user_id
    user_devices |o..o{ login_logs : device_id
    users ||..o{ idempotency_records : user_id
```

## D02 个人资料与偏好

```mermaid
erDiagram
    user_profiles {
        bigint id PK
        bigint user_id FK
        bigint avatar_id FK
    }
    interest_categories {
        bigint id PK
    }
    interests {
        bigint id PK
        bigint category_id FK
    }
    user_interests {
        bigint id PK
        bigint user_id FK
        bigint interest_id FK
    }
    goals {
        bigint id PK
    }
    user_goals {
        bigint id PK
        bigint user_id FK
        bigint goal_id FK
    }
    user_settings {
        bigint id PK
        bigint user_id FK
    }
    users ||..o| user_profiles : user_id
    files |o..o{ user_profiles : avatar_id
    interest_categories ||..o{ interests : category_id
    users ||..o{ user_interests : user_id
    interests |o..o{ user_interests : interest_id
    users ||..o{ user_goals : user_id
    goals |o..o{ user_goals : goal_id
    users ||..o| user_settings : user_id
```

## D03 第三方授权与同步

```mermaid
erDiagram
    external_authorizations {
        bigint id PK
        bigint user_id FK
    }
    authorization_credentials {
        bigint id PK
        bigint authorization_id FK
    }
    health_sync_tasks {
        bigint id PK
        bigint authorization_id FK
    }
    health_sync_logs {
        bigint id PK
        bigint task_id FK
    }
    users ||..o{ external_authorizations : user_id
    external_authorizations ||..o| authorization_credentials : authorization_id
    external_authorizations ||..o{ health_sync_tasks : authorization_id
    health_sync_tasks ||..o{ health_sync_logs : task_id
```

## D04 穿戴记录与个人基线

```mermaid
erDiagram
    health_data_sources {
        bigint id PK
        bigint authorization_id FK
    }
    sleep_records {
        bigint id PK
        bigint source_id FK
    }
    heart_rate_records {
        bigint id PK
        bigint source_id FK
    }
    step_records {
        bigint id PK
        bigint source_id FK
    }
    activity_records {
        bigint id PK
        bigint source_id FK
    }
    health_daily_summaries {
        bigint id PK
        bigint user_id FK
    }
    health_baselines {
        bigint id PK
        bigint user_id FK
    }
    health_record_corrections {
        bigint id PK
        bigint user_id FK
        bigint source_id FK
    }
    manual_health_records {
        bigint id PK
        bigint user_id FK
    }
    external_authorizations ||..o{ health_data_sources : authorization_id
    health_data_sources ||..o{ sleep_records : source_id
    health_data_sources ||..o{ heart_rate_records : source_id
    health_data_sources ||..o{ step_records : source_id
    health_data_sources ||..o{ activity_records : source_id
    users ||..o{ health_daily_summaries : user_id
    users ||..o{ health_baselines : user_id
    users ||..o{ health_record_corrections : user_id
    health_data_sources ||..o{ health_record_corrections : source_id
    users ||..o{ manual_health_records : user_id
```

## D05 课表与个人日程

```mermaid
erDiagram
    semesters {
        bigint id PK
        bigint user_id FK
    }
    class_time_slots {
        bigint id PK
        bigint semester_id FK
    }
    courses {
        bigint id PK
        bigint semester_id FK
    }
    course_schedules {
        bigint id PK
        bigint course_id FK
        bigint first_slot_id FK
        bigint last_slot_id FK
    }
    schedule_exceptions {
        bigint id PK
        bigint schedule_id FK
    }
    personal_events {
        bigint id PK
        bigint user_id FK
    }
    timetable_import_tasks {
        bigint id PK
        bigint semester_id FK
    }
    personal_event_exceptions {
        bigint id PK
        bigint event_id FK
    }
    users ||..o{ semesters : user_id
    semesters ||..o{ class_time_slots : semester_id
    semesters ||..o{ courses : semester_id
    courses ||..o{ course_schedules : course_id
    class_time_slots ||..o{ course_schedules : first_slot_id
    class_time_slots ||..o{ course_schedules : last_slot_id
    course_schedules ||..o{ schedule_exceptions : schedule_id
    users ||..o{ personal_events : user_id
    semesters ||..o{ timetable_import_tasks : semester_id
    personal_events ||..o{ personal_event_exceptions : event_id
```

## D06 对话与公共文件

```mermaid
erDiagram
    conversations {
        bigint id PK
        bigint user_id FK
        bigint main_owner_id FK
    }
    messages {
        bigint id PK
        bigint conversation_id FK
        bigint parent_message_id FK
        bigint generation_task_id FK
    }
    message_attachments {
        bigint id PK
        bigint message_id FK
        bigint file_id FK
    }
    message_actions {
        bigint id PK
        bigint message_id FK
    }
    conversation_summaries {
        bigint id PK
        bigint conversation_id FK
    }
    ai_generation_tasks {
        bigint id PK
        bigint conversation_id FK
        bigint input_message_id FK
    }
    files {
        bigint id PK
        bigint user_id FK
    }
    file_references {
        bigint id PK
        bigint file_id FK
    }
    users ||..o{ conversations : user_id
    users |o..o| conversations : main_owner_id
    conversations ||..o{ messages : conversation_id
    messages |o..o{ messages : parent_message_id
    ai_generation_tasks |o..o| messages : generation_task_id
    messages ||..o{ message_attachments : message_id
    files ||..o{ message_attachments : file_id
    messages ||..o{ message_actions : message_id
    conversations ||..o{ conversation_summaries : conversation_id
    conversations ||..o{ ai_generation_tasks : conversation_id
    messages ||..o{ ai_generation_tasks : input_message_id
    users ||..o{ files : user_id
    files ||..o{ file_references : file_id
```

## D07 候选记忆与长期记忆

```mermaid
erDiagram
    memory_candidates {
        bigint id PK
        bigint user_id FK
        bigint message_id FK
        bigint feedback_id FK
        bigint target_id FK
    }
    user_memories {
        bigint id PK
        bigint user_id FK
    }
    memory_change_logs {
        bigint id PK
        bigint memory_id FK
        bigint candidate_id FK
    }
    users ||..o{ memory_candidates : user_id
    messages |o..o{ memory_candidates : message_id
    user_feedback |o..o{ memory_candidates : feedback_id
    user_memories |o..o{ memory_candidates : target_id
    users ||..o{ user_memories : user_id
    user_memories ||..o{ memory_change_logs : memory_id
    memory_candidates |o..o{ memory_change_logs : candidate_id
```

## D08 兴趣探索与行动

```mermaid
erDiagram
    activity_categories {
        bigint id PK
    }
    activity_templates {
        bigint id PK
        bigint category_id FK
    }
    activity_recommendations {
        bigint id PK
        bigint user_id FK
        bigint template_id FK
        bigint message_id FK
        bigint category_id FK
    }
    user_activities {
        bigint id PK
        bigint recommendation_id FK
        bigint planned_event_id FK
    }
    activity_status_logs {
        bigint id PK
        bigint activity_id FK
    }
    activity_checkins {
        bigint id PK
        bigint activity_id FK
    }
    activity_health_links {
        bigint id PK
        bigint activity_id FK
        bigint source_id FK
    }
    achievements {
        bigint id PK
    }
    user_achievements {
        bigint id PK
        bigint user_id FK
        bigint achievement_id FK
    }
    activity_favorites {
        bigint id PK
        bigint user_id FK
        bigint recommendation_id FK
    }
    activity_categories ||..o{ activity_templates : category_id
    users ||..o{ activity_recommendations : user_id
    activity_templates |o..o{ activity_recommendations : template_id
    messages |o..o{ activity_recommendations : message_id
    activity_categories ||..o{ activity_recommendations : category_id
    activity_recommendations ||..o| user_activities : recommendation_id
    personal_events |o..o| user_activities : planned_event_id
    user_activities ||..o{ activity_status_logs : activity_id
    user_activities ||..o| activity_checkins : activity_id
    user_activities ||..o{ activity_health_links : activity_id
    health_data_sources ||..o{ activity_health_links : source_id
    users ||..o{ user_achievements : user_id
    achievements ||..o{ user_achievements : achievement_id
    users ||..o{ activity_favorites : user_id
    activity_recommendations ||..o{ activity_favorites : recommendation_id
```

## D09 行动反馈

```mermaid
erDiagram
    user_feedback {
        bigint id PK
        bigint recommendation_id FK
    }
    feedback_tags {
        bigint id PK
    }
    feedback_tag_relations {
        bigint id PK
        bigint feedback_id FK
        bigint tag_id FK
    }
    feedback_analysis {
        bigint id PK
        bigint feedback_id FK
        bigint followup_message_id FK
    }
    activity_recommendations ||..o| user_feedback : recommendation_id
    user_feedback ||..o{ feedback_tag_relations : feedback_id
    feedback_tags ||..o{ feedback_tag_relations : tag_id
    user_feedback ||..o| feedback_analysis : feedback_id
    messages |o..o{ feedback_analysis : followup_message_id
```

## D10 主动关怀与通知

```mermaid
erDiagram
    care_rules {
        bigint id PK
    }
    care_tasks {
        bigint id PK
        bigint user_id FK
        bigint rule_id FK
    }
    care_decision_logs {
        bigint id PK
        bigint task_id FK
    }
    notifications {
        bigint id PK
        bigint user_id FK
        bigint care_task_id FK
        bigint message_id FK
    }
    notification_deliveries {
        bigint id PK
        bigint notification_id FK
        bigint push_device_id FK
    }
    push_devices {
        bigint id PK
        bigint device_id FK
        bigint session_id FK
    }
    users ||..o{ care_tasks : user_id
    care_rules ||..o{ care_tasks : rule_id
    care_tasks ||..o{ care_decision_logs : task_id
    users ||..o{ notifications : user_id
    care_tasks |o..o| notifications : care_task_id
    messages |o..o{ notifications : message_id
    notifications ||..o{ notification_deliveries : notification_id
    push_devices ||..o{ notification_deliveries : push_device_id
    user_devices ||..o{ push_devices : device_id
    user_sessions ||..o{ push_devices : session_id
```
