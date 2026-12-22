# MySQL 数据字典 · 设计稿

按 D01–D10 列出 66 张候选表。与[总体设计](database-design.md)及[关系图](database-er.md)配套阅读。以下保留业务建模建议，已实施部分的精确物理结构以[Prisma模型](../backend/prisma/schema.prisma)及增量迁移为准。D04 为应用侧候选字段，不代表华为已开放对应数据。

## 当前实施映射

API01–10基础共71张物理表。API03两张任务支撑表、API05两张引用/历史表、API06生成流事件，共五张支撑表不计入原66张业务候选。第十迁移补D10六表及来源/版本/租约字段，前九迁移不改；物理建表不表示所有候选字段与生产源已接通。生产关怀触发、推送渠道、真实华为、截图识别和生产模型尚未安装。实体沿用UUID，目录可用稳定字符串，roles整数，资料/设置以user_id为主键。

API12第十一迁移追加三张工具支撑表，Prisma实施模型合计74张，原66业务候选不变。范围、调用与预览记录仅随随机测试库迁移验证，项目实际库尚未部署；七种预览复用App确认，业务、卡片终态和幂等同事务；范围与验证见[实施计划](superpowers/plans/2026-12-21-api12-controlled-tools.md)。

| API12实施表/字段 | 约束与用途 |
| --- | --- |
| users.profile_version | 默认1的内部单调版本；本人资料、兴趣和目标写入同事务递增，防止旧预览在值改回后恢复有效；App响应不增加字段 |
| ai_tool_grants | UUID，task_id/user_id真实外键，task_id/attempt唯一；工具、指标、记忆ID与日期/明细范围不可原地扩大；记录授权id/代次及scopes摘要、截止与撤回时间，不保存JWT |
| ai_tool_calls | UUID，grant_id外键及grant_id/call_id唯一，外部call_id最长128；只保存工具名、输入摘要和时间，不保存查询结果或原参数；同内容重试仍重验权限、重读数据 |
| ai_tool_previews | UUID，grant及用户外键，call_id实际引用ai_tool_calls.id并唯一；冻结规范参数、差异、冲突、目标快照与期限；可空唯一action_id引用message_actions，反向preview_id需业务层核验一致；未确认副本失效后清理正文 |

| 候选字段或约束 | 当前实施 |
| --- | --- |
| user_profiles.avatar_id | avatar_file_id，引用共享files元数据，核对本人及ready/有效期/用途 |
| 作息TIME字段 | 使用VARCHAR(5)保存HH:mm并在接口校验 |
| user_settings配置 | 增加care_configured区分默认值与主动设置，未配置不计完整度 |
| 幂等status/result_ref | 当前短事务结束后才有可见记录，result JSON保存API02及API03写入结果，键按用户、操作和UUID唯一 |
| 来源和ID类型 | 本人关联使用VARCHAR(36)，预设兴趣目标使用VARCHAR(64) |
| 私人兴趣和目标 | normalized_name采用二进制排序规则，与服务端NFKC归一后去重一致 |
| 预设引用与自定义二选一 | CHECK约束，预设ID外键禁止级联更新以兼容MySQL限制 |

候选ER图仍表达业务域关系。API02实现不增加模型调用、上传入口或通知发送。幂等结果24小时后不可重放，过期记录的自动清理尚待任务模块接入。

API03第三个增量迁移的物理映射如下。授权状态仅表示应用OAuth，不承诺数据已开放；没有健康读写适配时不创建真实明细或填充零值。

| 实施表 | 当前结构与约束 |
| --- | --- |
| external_authorizations | UUID，user_id/provider唯一，实际scopes JSON，generation隔离撤权，flow_version隔离旧回调；保存最近同步和最新清理单状态 |
| authorization_credentials | authorization_id主键及外键，AES-GCM密文、key_ref和有效期，不存明文访问/刷新凭证 |
| authorization_cleanup_tasks | UUID，授权外键、目标代次、keep/delete、状态和脱敏错误码；保存每次清理查询结果，不被后一次覆盖 |
| health_sync_batches | UUID，授权外键、代次、触发方式、阶段和聚合状态；持久承载App任务ID |
| health_sync_tasks | UUID，batch_id/metric/phase唯一，窗口、游标、尝试数、分指标覆盖及错误；按queued状态恢复入队 |
| health_sync_logs | UUID，task_id/attempt唯一，尝试状态、接收/应用计数、时间和脱敏错误码；不存上游原始响应或令牌 |

授权变更、清理及每页提交复用本人users行锁。代次核验后才提交数据适配事务。数据库/Redis跨系统写入中断靠queued记录恢复扫描弥补；新周期任务、Redis全量丢失的running重建及实际健康明细去重仍待后续验证。健康同步与清理各自使用独立队列，消息仅含任务ID。

API04第四迁移增加以下九张物理表；内部主键/外键统一复用VARCHAR(36) UUID。原候选表中的BIGINT及默认共有字段不覆盖已实施模型。

| 表或字段 | 当前实施与一致性 |
| --- | --- |
| health_data_sources | 授权外键，authorization_id/source_key唯一，保留可空device_label；没有公开来源创建/数据导入接口 |
| sleep_records / heart_rate_records / step_records / activity_records | 来源外键、source_id/record_key唯一；generation保存记录代次，version初始1；current_correction_id为受控引用，服务层核验本人来源/指标/代次/版本，非多态数据库外键；时刻UTC DATETIME(3) |
| 时长与数值 | 原始睡眠duration_sec非空INT，活动duration_sec可空INT；steps、bpm为INT，distance_m为DECIMAL(16,4)，阶段JSON可空；对外时长换算min，实际字段映射与去重写入器未接入 |
| health_daily_summaries / health_baselines | 用户外键，数值DECIMAL(16,4)可空；原候选唯一键保留，baseline cutoff_min默认1440；当前查询从规范化原始记录即时计算，不读取可能过期缓存，不自动执行归档或补填 |
| health_record_corrections | 用户及来源外键，record_id/metric受控多态；增加generation、record_version、is_current，generation按原始记录保存并建立来源/代次索引；原始明细归档后仍可按来源和代次清理正文 |
| 订正状态 | 用户锁串行比较记录version，新订正追加，旧订正is_current=false且提升其version；撤销当前订正恢复原值，不恢复更旧订正；记录与订正均提升相应版本，缓存失效同事务 |
| manual_health_records | 用户外键，按user_id/at/id索引；kind五种自述类型，正文及duration可空；独立于穿戴统计，删除时物理清除正文 |
| idempotency_records资源信息 | 增可空resource_kind/resource_id及用户/资源索引，原模块继续可空。手动删除及穿戴订正清理将相关result设为tombstone，保留请求摘要防止旧键复活数据；重放返回409 |

未知结束时间记录不能被完整统计静默忽略，区间冲突或无法可靠拆分时返回不可比且无推断数值。实际0值保留，缺失不填0。全部测试夹具仅写随机临时库，不表示已有真实穿戴数据。

API05第五迁移增加十表；精确类型、可空性及索引见[Prisma模型](../backend/prisma/schema.prisma)，下表是对候选D05的实施映射，不新增另一套业务定义。

| 实施表 | 当前结构与约束 |
| --- | --- |
| semesters | UUID，user_id外键，user_id/starts_on唯一；DATE起点、weeks、timezone、聚合version；最多100学期 |
| class_time_slots | UUID，semester_id外键，semester_id/slot_no唯一；CHAR(5) HH:mm，服务端校验顺序与不重叠 |
| courses | UUID，semester_id外键，名称/教师；deleted_at软删除，最多300未删除课程/学期 |
| course_schedules | UUID，course_id与首末节次外键；position为对外索引，active_position可空；course_id/active_position唯一，归档后置NULL保留原例外，weeks JSON及可空location |
| schedule_exceptions | UUID，schedule_id外键；schedule_id/occurrence_key唯一，base:原日期或add:新增起点；cancel/move/add、原DATE、UTC起止及位置 |
| personal_events | UUID，user_id外键；UTC起止、timezone、recurrence JSON、提醒与免打扰、version/reminder_generation；active_from/active_until截断规则、parent_event_id受控同用户历史引用、deleted_at软删除 |
| personal_event_exceptions | UUID，event_id外键，event_id/occurrence_date唯一；原实例DATE，cancel/modify及校验后的overrides JSON |
| timetable_import_tasks | UUID，semester_id外键；base_version、requested_auth_version及requested_session_id绑定发起会话；状态/尝试/错误码、snapshot/draft/issues/diff JSON、24小时expires_at；状态及过期索引 |
| timetable_import_files | task_id/file_id联合主键及真实外键，阻止在途任务图片引用失联；成功后释放keep_original=false的引用，过期全部释放；实际对象清理待文件服务 |
| schedule_change_logs | UUID，user_id外键；资源、动作、前后版本及必要快照，与变更同事务；按user_id/created_at/id索引，仅内部历史，不提供跨用户读取 |

同一用户users行锁覆盖课表与日程写入，权限校验先于幂等重放。未来日程拆分仅迁移可承载例外，重复删除不重复创建历史。导入草稿无写课程权限，确认时重验会话、文件及版本；替换只删除显式remove_ids且属于预览absent的课程。过期扫描只清任务副本和文件引用，不删除已确认课程或个人日程。

API06第六迁移增加八表并扩展files。候选D06的BIGINT及通用字段不替代当前精确模型。

| 实施表/字段 | 当前结构与一致性 |
| --- | --- |
| conversations | UUID；user_id及可空唯一main_owner_id外键；main占位=本人，topic为空；version、content_epoch、next_seq与软删除 |
| messages | UUID、会话/父消息/任务外键；conversation_id/seq、request_key、parent_message_id/version_no、generation_task_id唯一；selected_parent_id可空唯一，同事务先解除旧选择；body为MEDIUMTEXT，blocks JSON，可清除正文并软删除 |
| message_attachments | message_id/file_id联合主键，message_id/position唯一，两端真实外键；展示和生成均按position排序 |
| message_actions | UUID，message_id外键，action_key唯一；payload/status/version/preview_id/有效期；API12显式装配后绑定真实preview，确认同事务执行；未安装返回503，拒绝清payload |
| conversation_summaries | UUID，会话外键及会话/seq窗口唯一；表已建，自动摘要尚未接模型；源编辑/删除、选择变化时清失效摘要 |
| ai_generation_tasks | UUID，会话及输入消息外键；输入version、content_epoch、发起session/auth_version、state、attempt、lease_until、finished_at/error_code、last_event_id；助手消息反向唯一关联 |
| generation_events | task_id/seq联合主键及任务外键；kind/payload/expires_at，任务内递增且与消息/终态同事务，24小时后清；上游2000事件、载荷1MiB，SSE按序恢复 |
| file_references | UUID、file_id外键；file_id/owner_type/owner_id/purpose唯一；多态owner由业务层核验，不作为任意资源访问权限 |
| files.sha256 | 可空CHAR(64)，complete真实解码成功才保存；临时24小时，ready默认expires_at=NULL；私有本体不存数据库、不进Git，删除引用保护与pending_delete恢复 |

生成租期超时不自动重放上游；SQL仍queued的失败投递才可补队。删除消息同时清正文、附件、摘要、事件和相关幂等快照，并取消同会话在途任务、提高代次。独立已确认业务保持。临时图片本体及任务夹具均在隔离环境验证。

## 每表共有字段

| 字段 | MySQL 类型 | 约束与用途 |
| --- | --- | --- |
| id | BIGINT UNSIGNED | 非空自增主键 PK，仅库内关联 |
| created_at | DATETIME(3) | 非空，创建时写入 UTC 时间 |
| updated_at | DATETIME(3) | 非空，写入时更新，追加日志初值等于创建时间 |

以下各表只列专属字段。FK 均引用目标主键，每个外键需有以其开头的索引，已由联合索引覆盖时不重复建。唯一键也是索引。默认拒绝删除仍被引用的父记录，按总体设计在清理事务中先清理依赖或断开可空引用。可空字段默认 NULL，其余业务字段由服务端显式赋值。状态列的中文说明为取值语义，具体编码在迁移前统一。

单列外键仅保证目标存在。服务端还要验证同一用户、授权代次和业务状态。所有 JSON 在写入前按其用途校验结构，不存整份供应商响应。

## D01 账号与认证

### users · 登录身份

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| public_id | VARCHAR(36) | 否 | 公开标识 |
| username | VARCHAR(32) | 否 | 规范化账号 |
| password_hash | VARCHAR(255) | 否 | 口令哈希 |
| status | VARCHAR(16) | 否 | 启用/停用/注销 |
| auth_version | INT | 否 | 会话代次 |
| last_login_at | DATETIME(3) | 是 | 最近登录 |
| deleted_at | DATETIME(3) | 是 | 注销时间 |
| onboarding_step | VARCHAR(40) | 是 | 引导步骤 |
| onboarding_status | VARCHAR(16) | 否 | 待完成/跳过/完成 |

唯一`(public_id)`。唯一`(username)`。

### roles · 角色定义

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| code | VARCHAR(24) | 否 | user或admin |
| label | VARCHAR(40) | 否 | 角色名 |

唯一`(code)`。

### user_roles · 授予角色

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| user_id | BIGINT UNSIGNED | 否 | FK → users.id（登录身份） |
| role_id | BIGINT UNSIGNED | 否 | FK → roles.id（角色定义） |

唯一`(user_id,role_id)`。

### user_devices · 登录设备

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| user_id | BIGINT UNSIGNED | 否 | FK → users.id（登录身份） |
| installation_key | VARCHAR(64) | 否 | 安装标识摘要 |
| label | VARCHAR(80) | 是 | 设备名 |
| last_seen_at | DATETIME(3) | 否 | 最近活跃 |

唯一`(user_id,installation_key)`。

### user_sessions · 登录会话

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| user_id | BIGINT UNSIGNED | 否 | FK → users.id（登录身份） |
| device_id | BIGINT UNSIGNED | 否 | FK → user_devices.id（登录设备） |
| auth_version | INT | 否 | 签发代次 |
| refresh_hash | VARCHAR(64) | 否 | 刷新令牌摘要 |
| expires_at | DATETIME(3) | 否 | 刷新截止 |
| revoked_at | DATETIME(3) | 是 | 撤销时间 |
| revoke_reason | VARCHAR(32) | 是 | 撤销类别 |
| absolute_expires_at | DATETIME(3) | 否 | 首次登录后90天硬截止 |

唯一`(user_id,auth_version)`。唯一`(refresh_hash)`。索引`(user_id,revoked_at)`。

### login_logs · 登录事件

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| user_id | BIGINT UNSIGNED | 是 | FK → users.id（登录身份） |
| device_id | BIGINT UNSIGNED | 是 | FK → user_devices.id（登录设备） |
| result | VARCHAR(24) | 否 | 成功或失败类别 |
| request_id | VARCHAR(36) | 否 | 请求标识 |

唯一`(request_id)`。索引`(user_id,created_at)`。

### idempotency_records · 关键写入去重

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| user_id | BIGINT UNSIGNED | 否 | FK → users.id（登录身份） |
| operation | VARCHAR(96) | 否 | 动作和目标范围 |
| idem_key | VARCHAR(36) | 否 | 客户端UUID |
| request_digest | VARCHAR(64) | 否 | 规范化内容摘要 |
| status | VARCHAR(20) | 否 | 执行中/完成/失败 |
| result_ref | VARCHAR(160) | 是 | 稳定结果引用 |
| expires_at | DATETIME(3) | 否 | 重放截止 |

唯一`(user_id,operation,idem_key)`。索引`(expires_at)`。

## D02 个人资料与偏好

### user_profiles · 可选资料

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| user_id | BIGINT UNSIGNED | 否 | FK → users.id（登录身份） |
| nickname | VARCHAR(64) | 是 | 称呼 |
| avatar_id | BIGINT UNSIGNED | 是 | FK → files.id（私有文件） |
| grade | VARCHAR(32) | 是 | 年级 |
| bio | TEXT | 是 | 自述 |
| wake_time | TIME | 是 | 习惯起床 |
| sleep_time | TIME | 是 | 习惯入睡 |

唯一`(user_id)`。

### interest_categories · 兴趣分类

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| code | VARCHAR(40) | 否 | 分类码 |
| name | VARCHAR(64) | 否 | 名称 |

唯一`(code)`。

### interests · 预设兴趣

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| category_id | BIGINT UNSIGNED | 否 | FK → interest_categories.id（兴趣分类） |
| name | VARCHAR(80) | 否 | 兴趣名 |

唯一`(category_id,name)`。

### user_interests · 个人兴趣

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| user_id | BIGINT UNSIGNED | 否 | FK → users.id（登录身份） |
| interest_id | BIGINT UNSIGNED | 是 | FK → interests.id（预设兴趣） |
| custom_name | VARCHAR(80) | 是 | 个人标签 |
| normalized_name | VARCHAR(80) | 否 | 归一名称 |

唯一`(user_id,normalized_name)`。预设引用和自定义名称二选一。

### goals · 预设目标

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| code | VARCHAR(40) | 否 | 目标码 |
| name | VARCHAR(100) | 否 | 目标名称 |

唯一`(code)`。

### user_goals · 个人成长目标

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| user_id | BIGINT UNSIGNED | 否 | FK → users.id（登录身份） |
| goal_id | BIGINT UNSIGNED | 是 | FK → goals.id（预设目标） |
| custom_text | VARCHAR(160) | 是 | 自定目标 |
| normalized_name | VARCHAR(160) | 否 | 归一名称 |

唯一`(user_id,normalized_name)`。预设和自定二选一。

### user_settings · 陪伴设置

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| user_id | BIGINT UNSIGNED | 否 | FK → users.id（登录身份） |
| timezone | VARCHAR(64) | 否 | 时区 |
| care_enabled | BOOLEAN | 否 | 主动关怀开关 |
| care_types | JSON | 否 | 启用类型列表 |
| daily_limit | INT | 否 | 每日上限 |
| min_gap_min | INT | 否 | 间隔分钟 |
| quiet_start | TIME | 是 | 静默开始 |
| quiet_end | TIME | 是 | 静默结束 |
| paused_until | DATETIME(3) | 是 | 暂停至 |
| push_enabled | BOOLEAN | 否 | 系统通知意愿 |
| preview | VARCHAR(16) | 否 | full/summary/private |
| feedback_use | BOOLEAN | 否 | 允许个性化使用行为和反馈 |

唯一`(user_id)`。静默时间成对填写，可跨午夜。

## D03 第三方授权与同步

### external_authorizations · 授权关系

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| user_id | BIGINT UNSIGNED | 否 | FK → users.id（登录身份） |
| provider | VARCHAR(32) | 否 | 服务商 |
| subject_hash | VARCHAR(64) | 是 | 上游身份摘要 |
| scopes | JSON | 否 | 获准范围 |
| status | VARCHAR(20) | 否 | 有效/失效/撤回 |
| generation | INT | 否 | 授权代次 |
| revoked_at | DATETIME(3) | 是 | 撤权时间 |
| cleanup_job_id | VARCHAR(36) | 是 | 最近一次撤权清理任务标识，重新授权不覆盖未完成的清理 |
| cleanup_status | VARCHAR(16) | 是 | 排队/运行/完成/失败 |
| cleanup_mode | VARCHAR(8) | 是 | keep 或 delete，任务绑定撤权时代次 |
| cleanup_generation | INT | 是 | 清理范围的授权代次上界 |
| cleanup_error | INT | 是 | 最近清理失败码 |

唯一`(user_id,provider)`。唯一`(cleanup_job_id)`。同一授权关系的清理任务串行处理，删除完成前暂停同来源新数据入库，避免误删新数据。

### authorization_credentials · 授权凭证

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| authorization_id | BIGINT UNSIGNED | 否 | FK → external_authorizations.id（授权关系） |
| access_cipher | BLOB | 否 | 访问密文 |
| refresh_cipher | BLOB | 是 | 刷新密文 |
| key_ref | VARCHAR(128) | 否 | 密钥版本 |
| expires_at | DATETIME(3) | 否 | 访问截止 |

唯一`(authorization_id)`。

### health_sync_tasks · 同步任务

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| authorization_id | BIGINT UNSIGNED | 否 | FK → external_authorizations.id（授权关系） |
| generation | INT | 否 | 授权代次 |
| metric | VARCHAR(24) | 否 | 数据类别 |
| trigger_type | VARCHAR(24) | 否 | 首批/补齐/增量/手动/启动 |
| range_start | DATETIME(3) | 否 | 窗口起 |
| range_end | DATETIME(3) | 否 | 窗口止 |
| cursor_value | TEXT | 是 | 分页位置 |
| status | VARCHAR(20) | 否 | 排队/运行/完成/失败/取消 |
| dedup_key | VARCHAR(64) | 否 | 逻辑任务摘要 |
| batch_id | VARCHAR(36) | 否 | 主同步任务标识 |
| phase | VARCHAR(20) | 否 | 首批/补齐/增量 |

索引`(batch_id,status)`。唯一`(dedup_key)`。索引`(authorization_id,metric,status)`。起点早于终点。

### health_sync_logs · 同步尝试

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| task_id | BIGINT UNSIGNED | 否 | FK → health_sync_tasks.id（同步任务） |
| attempt | INT | 否 | 尝试序号 |
| finished_at | DATETIME(3) | 是 | 结束 |
| received | INT | 否 | 读取数 |
| applied | INT | 否 | 写入数 |
| error_code | VARCHAR(64) | 是 | 脱敏失败码 |

唯一`(task_id,attempt)`。

## D04 穿戴记录与个人基线

### health_data_sources · 采集来源

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| authorization_id | BIGINT UNSIGNED | 否 | FK → external_authorizations.id（授权关系） |
| source_key | VARCHAR(64) | 否 | 来源摘要 |
| device_label | VARCHAR(96) | 是 | 设备描述 |

唯一`(authorization_id,source_key)`。

### sleep_records · 睡眠明细

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| source_id | BIGINT UNSIGNED | 否 | FK → health_data_sources.id（采集来源） |
| record_key | VARCHAR(64) | 否 | 稳定去重摘要 |
| upstream_id | VARCHAR(160) | 是 | 上游标识 |
| measured_at | DATETIME(3) | 否 | 测量起点或时刻 |
| ends_at | DATETIME(3) | 是 | 区间止 |
| source_offset_min | INT | 是 | 来源时差分钟 |
| synced_at | DATETIME(3) | 否 | 同步时间 |
| version | INT | 否 | 明细版本 |
| duration_sec | INT | 否 | 睡眠秒数 |
| stages | JSON | 是 | 分期区间 |

唯一`(source_id,record_key)`。索引`(source_id,measured_at)`。

### heart_rate_records · 心率明细

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| source_id | BIGINT UNSIGNED | 否 | FK → health_data_sources.id（采集来源） |
| record_key | VARCHAR(64) | 否 | 稳定去重摘要 |
| upstream_id | VARCHAR(160) | 是 | 上游标识 |
| measured_at | DATETIME(3) | 否 | 测量起点或时刻 |
| ends_at | DATETIME(3) | 是 | 区间止 |
| source_offset_min | INT | 是 | 来源时差分钟 |
| synced_at | DATETIME(3) | 否 | 同步时间 |
| version | INT | 否 | 明细版本 |
| bpm | INT | 否 | 每分钟心跳数 |

唯一`(source_id,record_key)`。索引`(source_id,measured_at)`。

### step_records · 步数明细

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| source_id | BIGINT UNSIGNED | 否 | FK → health_data_sources.id（采集来源） |
| record_key | VARCHAR(64) | 否 | 稳定去重摘要 |
| upstream_id | VARCHAR(160) | 是 | 上游标识 |
| measured_at | DATETIME(3) | 否 | 测量起点或时刻 |
| ends_at | DATETIME(3) | 是 | 区间止 |
| source_offset_min | INT | 是 | 来源时差分钟 |
| synced_at | DATETIME(3) | 否 | 同步时间 |
| version | INT | 否 | 明细版本 |
| steps | INT | 否 | 区间步数 |

唯一`(source_id,record_key)`。索引`(source_id,measured_at)`。

### activity_records · 活动明细

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| source_id | BIGINT UNSIGNED | 否 | FK → health_data_sources.id（采集来源） |
| record_key | VARCHAR(64) | 否 | 稳定去重摘要 |
| upstream_id | VARCHAR(160) | 是 | 上游标识 |
| measured_at | DATETIME(3) | 否 | 测量起点或时刻 |
| ends_at | DATETIME(3) | 是 | 区间止 |
| source_offset_min | INT | 是 | 来源时差分钟 |
| synced_at | DATETIME(3) | 否 | 同步时间 |
| version | INT | 否 | 明细版本 |
| activity_type | VARCHAR(48) | 否 | 活动类别 |
| distance_m | DECIMAL(16,4) | 是 | 距离米 |
| duration_sec | INT | 是 | 活动秒数 |

唯一`(source_id,record_key)`。索引`(source_id,measured_at)`。

### health_daily_summaries · 按日按指标汇总

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| user_id | BIGINT UNSIGNED | 否 | FK → users.id（登录身份） |
| local_day | DATE | 否 | 归属日 |
| timezone | VARCHAR(64) | 否 | 统计时区 |
| metric | VARCHAR(24) | 否 | 指标 |
| unit | VARCHAR(16) | 否 | 单位 |
| value | DECIMAL(16,4) | 是 | 日值 |
| stats | JSON | 是 | 同口径统计分量 |
| sample_count | INT | 否 | 有效样本 |
| coverage | VARCHAR(20) | 否 | 完整/部分/缺失 |
| revision | INT | 否 | 摘要版本 |

唯一`(user_id,metric,local_day)`。

### health_baselines · 滚动基线

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| user_id | BIGINT UNSIGNED | 否 | FK → users.id（登录身份） |
| metric | VARCHAR(24) | 否 | 指标 |
| as_of_day | DATE | 否 | 对比日 |
| window_days | INT | 否 | 窗口天数 |
| cutoff_min | INT | 否 | 当日比较截止分钟 |
| mean_value | DECIMAL(16,4) | 是 | 均值 |
| valid_days | INT | 否 | 有效天数 |
| change_label | VARCHAR(32) | 否 | 变化或缺失标签 |
| computed_at | DATETIME(3) | 否 | 计算时间 |

唯一`(user_id,metric,as_of_day,window_days,cutoff_min)`。窗口仅7或30天，样本不足时均值可空。

### health_record_corrections · 设备明细纠正

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| user_id | BIGINT UNSIGNED | 否 | FK → users.id（登录身份） |
| source_id | BIGINT UNSIGNED | 否 | FK → health_data_sources.id（采集来源） |
| metric | VARCHAR(24) | 否 | 明细类型 |
| record_id | BIGINT UNSIGNED | 否 | 指标对应明细ID |
| kind | VARCHAR(16) | 否 | 无效/替换/说明 |
| value | DECIMAL(16,4) | 是 | 同单位修正值 |
| note | TEXT | 是 | 说明 |
| version | INT | 否 | 纠正版本 |
| revoked_at | DATETIME(3) | 是 | 撤回时间 |

索引`(source_id,metric,record_id)`。索引`(user_id,created_at)`。受控多态引用，替换时必须有值。

### manual_health_records · 手动补录

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| user_id | BIGINT UNSIGNED | 否 | FK → users.id（登录身份） |
| kind | VARCHAR(20) | 否 | 睡眠/午休/运动/精力/疲劳 |
| at | DATETIME(3) | 否 | 自述时间 |
| duration_minutes | INT | 是 | 时长 |
| description | TEXT | 是 | 本人自述 |

索引`(user_id,at)`。不参与穿戴基线。

## D05 课表与个人日程

### semesters · 学期

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| user_id | BIGINT UNSIGNED | 否 | FK → users.id（登录身份） |
| name | VARCHAR(80) | 否 | 学期名 |
| starts_on | DATE | 否 | 首周起点 |
| weeks | INT | 否 | 教学周数 |
| timezone | VARCHAR(64) | 否 | 教学时区 |
| version | INT | 否 | 课表聚合版本 |

唯一`(user_id,starts_on)`。周数为正。

### class_time_slots · 节次

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| semester_id | BIGINT UNSIGNED | 否 | FK → semesters.id（学期） |
| slot_no | INT | 否 | 节次 |
| starts_at | TIME | 否 | 上课 |
| ends_at | TIME | 否 | 下课 |

唯一`(semester_id,slot_no)`。开始早于结束。

### courses · 课程

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| semester_id | BIGINT UNSIGNED | 否 | FK → semesters.id（学期） |
| name | VARCHAR(100) | 否 | 课程名 |
| teacher | VARCHAR(64) | 是 | 教师 |

索引`(semester_id,name)`。

### course_schedules · 周期课程

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| course_id | BIGINT UNSIGNED | 否 | FK → courses.id（课程） |
| weekday | INT | 否 | 周一至周日1到7 |
| first_slot_id | BIGINT UNSIGNED | 否 | FK → class_time_slots.id（节次） |
| last_slot_id | BIGINT UNSIGNED | 否 | FK → class_time_slots.id（节次） |
| weeks | JSON | 否 | 实际教学周列表 |
| location | VARCHAR(128) | 是 | 地点 |

索引`(course_id,weekday)`。节次与课程同学期且起止有序。

### schedule_exceptions · 课次例外

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| schedule_id | BIGINT UNSIGNED | 否 | FK → course_schedules.id（周期课程） |
| occurrence_key | VARCHAR(64) | 否 | 原课次或补课键 |
| kind | VARCHAR(16) | 否 | 停课/调课/补课 |
| original_day | DATE | 是 | 原日期 |
| starts_at | DATETIME(3) | 是 | 新开始 |
| ends_at | DATETIME(3) | 是 | 新结束 |
| location | VARCHAR(128) | 是 | 新地点 |

唯一`(schedule_id,occurrence_key)`。调课及补课需完整新区间。

### personal_events · 个人日程

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| user_id | BIGINT UNSIGNED | 否 | FK → users.id（登录身份） |
| title | VARCHAR(150) | 否 | 标题 |
| starts_at | DATETIME(3) | 否 | 开始 |
| ends_at | DATETIME(3) | 否 | 结束 |
| timezone | VARCHAR(64) | 否 | 周期时区 |
| recurrence | JSON | 是 | 重复规则 |
| reminder_min | INT | 是 | 提前分钟 |
| mute_care | BOOLEAN | 否 | 期间免关怀 |
| version | INT | 否 | 确认版本 |

索引`(user_id,starts_at)`。结束晚于开始，提前量非负。

### timetable_import_tasks · 课表导入批次

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| semester_id | BIGINT UNSIGNED | 否 | FK → semesters.id（学期） |
| base_version | INT | 否 | 识别时课表版本 |
| draft | JSON | 是 | 课程与低置信字段 |
| status | VARCHAR(24) | 否 | 排队/可校对/失败/已导入 |
| mode | VARCHAR(16) | 是 | 合并或替换 |
| expires_at | DATETIME(3) | 否 | 草稿过期时间 |

索引`(semester_id,status)`。临时图片通过通用文件引用关联。

### personal_event_exceptions · 单次日程例外

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| event_id | BIGINT UNSIGNED | 否 | FK → personal_events.id（个人日程） |
| occurrence_date | DATE | 否 | 原日程当地日期 |
| kind | VARCHAR(16) | 否 | 修改或取消 |
| overrides | JSON | 是 | 替换字段 |

唯一`(event_id,occurrence_date)`。

## D06 对话与公共文件

### conversations · 主对话与主题

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| user_id | BIGINT UNSIGNED | 否 | FK → users.id（登录身份） |
| kind | VARCHAR(16) | 否 | main或topic |
| main_owner_id | BIGINT UNSIGNED | 是 | FK → users.id（主会话占位） |
| title | VARCHAR(128) | 是 | 主题名 |
| version | INT | 否 | 会话版本 |

唯一`(main_owner_id)`。索引`(user_id,updated_at)`。主会话占位等于用户ID，主题必须为空。

### messages · 对话消息

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| conversation_id | BIGINT UNSIGNED | 否 | FK → conversations.id（主对话与主题） |
| seq | INT | 否 | 会话内序号 |
| sender | VARCHAR(16) | 否 | 用户/助手/系统 |
| kind | VARCHAR(32) | 否 | 文本/图片/图文/卡片等 |
| body | TEXT | 是 | 消息内容 |
| status | VARCHAR(16) | 否 | 生成中/完成/中断 |
| request_key | VARCHAR(64) | 否 | 消息幂等键 |
| parent_message_id | BIGINT UNSIGNED | 是 | FK → messages.id（对应的用户消息） |
| version_no | INT | 是 | 同一提问下的回答版本 |
| is_selected | BOOLEAN | 是 | 当前上下文选中 |
| generation_task_id | BIGINT UNSIGNED | 是 | FK → ai_generation_tasks.id（生成任务） |
| blocks | JSON | 是 | 有序结构块 |
| version | INT | 否 | 编辑版本 |
| read_at | DATETIME(3) | 是 | 关联关怀已读时间 |

唯一`(parent_message_id,version_no)`。唯一`(generation_task_id)`。唯一`(conversation_id,seq)`。唯一`(conversation_id,request_key)`。

### message_attachments · 消息附件

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| message_id | BIGINT UNSIGNED | 否 | FK → messages.id（对话消息） |
| file_id | BIGINT UNSIGNED | 否 | FK → files.id（私有文件） |
| position | INT | 否 | 排列序号 |

唯一`(message_id,position)`。唯一`(message_id,file_id)`。

### message_actions · 操作确认卡

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| message_id | BIGINT UNSIGNED | 否 | FK → messages.id（对话消息） |
| kind | VARCHAR(32) | 否 | 操作类别 |
| payload | JSON | 否 | 提案与目标版本 |
| status | VARCHAR(16) | 否 | 待确认/执行/拒绝/失效 |
| expires_at | DATETIME(3) | 是 | 确认截止 |
| executed_at | DATETIME(3) | 是 | 执行时间 |
| action_key | VARCHAR(64) | 否 | 操作键 |
| version | INT | 否 | 确认卡版本 |
| preview_id | VARCHAR(64) | 是 | 已校验预览标识 |

唯一`(action_key)`。

### conversation_summaries · 上下文摘要

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| conversation_id | BIGINT UNSIGNED | 否 | FK → conversations.id（主对话与主题） |
| from_seq | INT | 否 | 起始序号 |
| to_seq | INT | 否 | 结束序号 |
| summary | TEXT | 否 | 摘要正文 |

唯一`(conversation_id,from_seq,to_seq)`。仅覆盖同会话已完成消息。

### ai_generation_tasks · 回答生成任务

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| conversation_id | BIGINT UNSIGNED | 否 | FK → conversations.id（主对话与主题） |
| input_message_id | BIGINT UNSIGNED | 否 | FK → messages.id（提问消息） |
| input_version | INT | 否 | 提问版本 |
| state | VARCHAR(20) | 否 | 排队/运行/完成/取消/失败 |
| last_event_id | BIGINT UNSIGNED | 否 | 已记录的最高事件号 |
| finished_at | DATETIME(3) | 是 | 结束时间 |
| error_code | INT | 是 | 错误码 |

索引`(conversation_id,state,created_at)`。索引`(input_message_id)`。事件片段临时存Redis。

### files · 私有文件

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| user_id | BIGINT UNSIGNED | 否 | FK → users.id（登录身份） |
| storage | VARCHAR(16) | 否 | local或cos |
| object_key | VARCHAR(255) | 否 | 对象键 |
| mime | VARCHAR(100) | 否 | 媒体类型 |
| size_bytes | BIGINT UNSIGNED | 否 | 字节数 |
| status | VARCHAR(20) | 否 | 临时/可用/待清除 |
| expires_at | DATETIME(3) | 是 | 临时截止 |
| purpose | VARCHAR(24) | 否 | 头像/课表/对话/作品/打卡 |
| keep_original | BOOLEAN | 否 | 按用途保留原图 |

唯一`(storage,object_key)`。索引`(status,expires_at)`。

### file_references · 通用文件引用

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| file_id | BIGINT UNSIGNED | 否 | FK → files.id（私有文件） |
| owner_type | VARCHAR(32) | 否 | 业务类型 |
| owner_id | BIGINT UNSIGNED | 否 | 业务主键 |
| purpose | VARCHAR(32) | 否 | 用途 |

唯一`(file_id,owner_type,owner_id,purpose)`。索引`(owner_type,owner_id)`。按允许的业务类型核对归属。

## D07 候选记忆与长期记忆

本轮实施映射使用UUID，与既有users/messages保持同一主外键类型；候选表中的BIGINT仅是早期建模建议。精确结构以[Prisma模型](../backend/prisma/schema.prisma)和第七迁移为准。

| 实施记录 | 一致性与隐私边界 |
| --- | --- |
| user_memories | 只保存本人主动录入或逐条确认的记忆；来源manual/chat/feedback/edit，版本、确认时刻及可空有效期；删除清正文，过期停止使用但本人仍可查看 |
| memory_candidates | 用户/来源消息/目标/确认记忆的受控关联，提议类别与正文、源及目标版本、任务会话证明、稳定提议键与摘要、决定状态及到期；终止后清候选正文 |
| memory_change_logs | 记忆/版本唯一，记录操作及可空候选关联；不保存旧正文，不用于重建已删除偏好 |
| users记忆守卫 | memory_version使旧生成快照失效；memory_forget_before阻止旧问题或其后来重生成回答再次自动提议被遗忘内容 |
| ai_generation_tasks记忆守卫 | 保存读取时记忆版本及最近有效期，片段提交前复核；不把候选或已到期记忆传给模型 |

本人行锁串行修改、候选决定、目标版本变化和幂等结果。删除/到期同时使相关候选、摘要及幂等正文副本失效；确认记忆与原聊天独立，删除原会话只使未确认来源失效，不撤回本人独立保存的记忆。API09追加反馈来源守卫；真实AI提取与外部索引仍未接入；API12支持本人确认预览。

### memory_candidates · 记忆提案

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| user_id | BIGINT UNSIGNED | 否 | FK → users.id（登录身份） |
| message_id | BIGINT UNSIGNED | 是 | FK → messages.id（对话消息） |
| feedback_id | BIGINT UNSIGNED | 是 | FK → user_feedback.id（行动评价） |
| target_id | BIGINT UNSIGNED | 是 | FK → user_memories.id（已确认记忆） |
| proposed_text | TEXT | 是 | 候选内容 |
| proposed_until | DATETIME(3) | 是 | 建议有效期 |
| status | VARCHAR(20) | 否 | 待确认/同意/拒绝/过期 |
| decided_at | DATETIME(3) | 是 | 决定时间 |
| version | INT | 否 | 候选版本 |
| target_version | INT | 是 | 待替换记忆版本 |
| conflict_status | VARCHAR(24) | 是 | 待决/替换/合并/保留/暂缓 |

索引`(user_id,status)`。新建时无目标，拒绝后清除候选正文。

### user_memories · 已确认记忆

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| user_id | BIGINT UNSIGNED | 否 | FK → users.id（登录身份） |
| category | VARCHAR(40) | 否 | 偏好类别 |
| content | TEXT | 是 | 记忆正文 |
| confirmed_at | DATETIME(3) | 否 | 确认时间 |
| valid_until | DATETIME(3) | 是 | 有效期止 |
| status | VARCHAR(20) | 否 | 生效/复核/过期/删除 |
| version | INT | 否 | 版本 |
| source | VARCHAR(16) | 否 | 主动/对话/反馈/修改 |

索引`(user_id,status,valid_until)`。无截止代表长期，删除时清空正文。

### memory_change_logs · 记忆变更

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| memory_id | BIGINT UNSIGNED | 否 | FK → user_memories.id（已确认记忆） |
| candidate_id | BIGINT UNSIGNED | 是 | FK → memory_candidates.id（记忆提案） |
| version | INT | 否 | 变更后版本 |
| operation | VARCHAR(24) | 否 | 新增/更新/失效/删除 |

唯一`(memory_id,version)`。不复制记忆正文。

## D08 兴趣探索与行动

本轮实施映射复用既有UUID及文件引用方式，不改前七迁移。参考目录与用户业务记录分别保存，固定模板不代表已生成真实用户推荐。

| 实施表 | 一致性与边界 |
| --- | --- |
| activity_categories / activity_templates | 稳定参考类别与启用模板，保存真实说明、时长及结构化限制，不填写虚构用户记录 |
| activity_recommendations | 本人候选、内容/理由/方向和catalog_version快照、状态及有效期；未接受到期不等于跳过，接受实例独立于原TTL |
| user_activities | 每推荐最多一行，复制推荐快照及目录版本，日程关联唯一，版本化状态与有效计时片段；可空唯一运行占位保证同用户最多一个running |
| activity_status_logs | 行动内顺序唯一，仅记录状态变化，不复制完成说明 |
| activity_checkins | 每行动唯一，本人确认时刻及可空说明；图片通过file_references归属校验，不绕过文件删除保护 |
| activity_health_links | 来源与行动关联表保留，真实穿戴数据辅助尚未启用，不自动据此判定完成 |
| achievements / user_achievements | 参考成就与本人获奖记录，按用户/成就去重；当前首次本人确认完成，不推断健康改善 |
| activity_favorites | 本人/推荐唯一，收藏不开始或完成行动，取消收藏不修改已安排日程 |

行动版本、状态日志、唯一计时占位、完成记录、图片引用、徽章及幂等在同一本人事务；日程安排复用API05事务内能力，不嵌套开启另一笔写事务。成长只使用真实completed与有效累计时长。API09接入反馈存储及授权快照；生产AI推荐、健康辅助及通知仍未接通。

### activity_categories · 活动类型

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| code | VARCHAR(40) | 否 | 类别码 |
| name | VARCHAR(80) | 否 | 类别名 |

唯一`(code)`。

### activity_templates · 活动模板

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| category_id | BIGINT UNSIGNED | 否 | FK → activity_categories.id（活动类型） |
| title | VARCHAR(128) | 否 | 名称 |
| instructions | TEXT | 否 | 内容 |
| duration_min | INT | 否 | 预计分钟 |
| constraints | JSON | 否 | 场景、强度和物品 |
| enabled | BOOLEAN | 否 | 是否启用 |

索引`(category_id,enabled)`。

### activity_recommendations · 个性化推荐

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| user_id | BIGINT UNSIGNED | 否 | FK → users.id（登录身份） |
| template_id | BIGINT UNSIGNED | 是 | FK → activity_templates.id（活动模板） |
| message_id | BIGINT UNSIGNED | 是 | FK → messages.id（对话消息） |
| category_id | BIGINT UNSIGNED | 否 | FK → activity_categories.id（活动类型） |
| title | VARCHAR(128) | 否 | 活动名 |
| instructions | TEXT | 否 | 生成内容 |
| rationale | TEXT | 否 | 推荐依据 |
| duration_min | INT | 否 | 预计分钟 |
| status | VARCHAR(20) | 否 | 已推荐/接受/跳过/过期 |
| expires_at | DATETIME(3) | 是 | 截止 |
| direction | VARCHAR(24) | 否 | 已有/关联/全新 |

索引`(user_id,status,created_at)`。

### user_activities · 行动实例

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| recommendation_id | BIGINT UNSIGNED | 否 | FK → activity_recommendations.id（个性化推荐） |
| planned_min | INT | 否 | 用户选定分钟 |
| status | VARCHAR(20) | 否 | 接受/进行/暂停/完成/中止 |
| started_at | DATETIME(3) | 是 | 开始 |
| ended_at | DATETIME(3) | 是 | 结束 |
| elapsed_sec | INT | 是 | 实际用时 |
| paused_at | DATETIME(3) | 是 | 当前暂停起点 |
| total_paused_seconds | INT | 否 | 累计暂停秒数 |
| version | INT | 否 | 状态版本 |
| planned_event_id | BIGINT UNSIGNED | 是 | FK → personal_events.id（安排的日程） |

唯一`(planned_event_id)`。唯一`(recommendation_id)`。未计时不能用预计值代替。

### activity_status_logs · 行动变更

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| activity_id | BIGINT UNSIGNED | 否 | FK → user_activities.id（行动实例） |
| seq | INT | 否 | 变更序号 |
| from_status | VARCHAR(20) | 是 | 前状态 |
| to_status | VARCHAR(20) | 否 | 后状态 |

唯一`(activity_id,seq)`。

### activity_checkins · 完成确认

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| activity_id | BIGINT UNSIGNED | 否 | FK → user_activities.id（行动实例） |
| confirmed_at | DATETIME(3) | 否 | 本人确认 |
| note | TEXT | 是 | 文字记录 |

唯一`(activity_id)`。图片通过通用文件引用关联。

### activity_health_links · 行动数据关联

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| activity_id | BIGINT UNSIGNED | 否 | FK → user_activities.id（行动实例） |
| source_id | BIGINT UNSIGNED | 否 | FK → health_data_sources.id（采集来源） |
| metric | VARCHAR(24) | 否 | 辅助指标 |
| range_start | DATETIME(3) | 否 | 起点 |
| range_end | DATETIME(3) | 否 | 终点 |

唯一`(activity_id,source_id,metric,range_start)`。仅辅助展示，不判定完成。

### achievements · 成就定义

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| code | VARCHAR(48) | 否 | 徽章码 |
| name | VARCHAR(80) | 否 | 名称 |
| criteria | JSON | 否 | 计数口径与阈值 |

唯一`(code)`。

### user_achievements · 已获徽章

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| user_id | BIGINT UNSIGNED | 否 | FK → users.id（登录身份） |
| achievement_id | BIGINT UNSIGNED | 否 | FK → achievements.id（成就定义） |
| awarded_at | DATETIME(3) | 否 | 获得时间 |

唯一`(user_id,achievement_id)`。

### activity_favorites · 收藏活动

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| user_id | BIGINT UNSIGNED | 否 | FK → users.id（登录身份） |
| recommendation_id | BIGINT UNSIGNED | 否 | FK → activity_recommendations.id（个性化推荐） |

唯一`(user_id,recommendation_id)`。索引`(user_id,created_at)`。

## D09 行动反馈

本轮使用UUID与既有推荐、行动、记忆关联，新增四张D09表；参考原因标签不创建用户反馈。

| 实施记录 | 一致性与来源边界 |
| --- | --- |
| user_feedback | 本人推荐唯一，关联可空行动，服务端outcome，版本化评分/文字/授权及删除状态；删除去正文，明确重建须新key和新版本 |
| feedback_tags / feedback_tag_relations | 固定原因目录与真实外键关联，整体校验未知/重复标签；修改按完整entry替换，删除移除关联 |
| feedback_analysis | 每反馈唯一，保存源版本和校验后的分类/可选追问；旧版本、撤回授权及删除清理，不把临时状态写成长记忆 |
| memory_candidates反馈来源 | 聊天或反馈二选一，不伪造聊天消息；只对当前有效授权的preference分析提出候选，候选终止清正文，确认后才成为独立记忆 |
| 用户/任务反馈守卫 | 反馈版本与授权快照、遗忘历史截止阻止旧生成结果恢复；只提供近期有效授权反馈，原UI聊天历史独立保存 |

反馈正文、标签、分析、候选失效和幂等结果同本人事务；模型调用在事务外，提交前再次验证会话/双重授权/版本。确定性模板筛选不猜测反馈语义。反馈变更使尚未接受的派生推荐失效，不回退已接受行动或本人独立确认记忆。真实分析器与追问投递未接入；API12的T14按双重授权读取，真实模型使用效果未验收。

### user_feedback · 行动评价

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| recommendation_id | BIGINT UNSIGNED | 否 | FK → activity_recommendations.id（个性化推荐） |
| rating | INT | 是 | 快捷评价 |
| reason_text | TEXT | 是 | 反馈文字 |
| outcome | VARCHAR(16) | 否 | 完成/中止/跳过 |
| allow_personalization | BOOLEAN | 否 | 允许用于推荐 |
| version | INT | 否 | 反馈版本 |

唯一`(recommendation_id)`。可仅选标签，不要求评价。

### feedback_tags · 原因标签

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| code | VARCHAR(40) | 否 | 标签码 |
| name | VARCHAR(80) | 否 | 原因名 |

唯一`(code)`。

### feedback_tag_relations · 反馈标签关联

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| feedback_id | BIGINT UNSIGNED | 否 | FK → user_feedback.id（行动评价） |
| tag_id | BIGINT UNSIGNED | 否 | FK → feedback_tags.id（原因标签） |

唯一`(feedback_id,tag_id)`。

### feedback_analysis · 反馈分析

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| feedback_id | BIGINT UNSIGNED | 否 | FK → user_feedback.id（行动评价） |
| classification | VARCHAR(32) | 否 | 状态/偏好/环境/时间/质量 |
| followup_message_id | BIGINT UNSIGNED | 是 | FK → messages.id（对话消息） |

唯一`(feedback_id)`。长期偏好转候选，不直接生效。

## D10 主动关怀与通知

第十迁移复用已有UUID和user_settings，增加六张D10表。候选字段中的BIGINT不覆盖已实施类型，精确结构见Prisma模型与增量迁移。

| 实施表/字段 | 一致性与来源边界 |
| --- | --- |
| care_rules | 版本化参考触发规则，按code唯一；不包含诊断阈值，不创建用户任务 |
| care_tasks | 本人/规则/事件唯一，保存当前来源、关怀版本、状态、有效期和租约；队列可由SQL任务恢复 |
| care_decision_logs | 按任务/序号唯一，只存阶段、决定和原因码，不存模型上下文或正文 |
| notifications | 本人/事件唯一、care_task_id唯一；kind映射API category，支持软删除，关怀正文由有效关联消息读取 |
| push_devices | 真实设备/会话外键、同会话/通道唯一，令牌独立加密，重绑/解绑提升代次 |
| notification_deliveries | 关联通知及绑定，记录代次、尝试状态和错误码；不复制令牌或通知正文 |
| user_settings/messages/ai_generation_tasks | 关怀与API02共用配置，内部关怀版本用于旧任务失效；通知明确已读时同步messages.read_at，生成任务care_refs保存直接或继承使用的关怀引用供持续复核 |

站内关怀的主对话消息、通知、任务状态及决策日志同本人事务落地；模型与外部推送在事务外执行，提交/重试前重新核验来源和当前授权。没有生产适配器时不会制造AI结果或投递成功。实际触发源及推送渠道的接通范围以运行说明为准，表结构不代表真实华为、模型或手机推送已接入。

### care_rules · 关怀规则

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| code | VARCHAR(48) | 否 | 类型标识 |
| trigger_kind | VARCHAR(32) | 否 | 触发来源 |
| enabled | BOOLEAN | 否 | 是否可用 |
| conditions | JSON | 否 | 触发条件 |

唯一`(code)`。

### care_tasks · 关怀任务

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| user_id | BIGINT UNSIGNED | 否 | FK → users.id（登录身份） |
| rule_id | BIGINT UNSIGNED | 否 | FK → care_rules.id（关怀规则） |
| event_key | VARCHAR(64) | 否 | 触发事件摘要 |
| due_at | DATETIME(3) | 否 | 计划时间 |
| expires_at | DATETIME(3) | 否 | 场景截止 |
| status | VARCHAR(20) | 否 | 排队/判断/取消/发送/失败 |

唯一`(user_id,rule_id,event_key)`。索引`(status,due_at)`。

### care_decision_logs · 决策记录

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| task_id | BIGINT UNSIGNED | 否 | FK → care_tasks.id（关怀任务） |
| seq | INT | 否 | 决策序号 |
| stage | VARCHAR(24) | 否 | 规则/AI/投递复核 |
| decision | VARCHAR(16) | 否 | 通过/跳过/失败 |
| reason_code | VARCHAR(48) | 否 | 原因类别 |

唯一`(task_id,seq)`。不记录完整上下文。

### notifications · 站内通知

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| user_id | BIGINT UNSIGNED | 否 | FK → users.id（登录身份） |
| care_task_id | BIGINT UNSIGNED | 是 | FK → care_tasks.id（关怀任务） |
| message_id | BIGINT UNSIGNED | 是 | FK → messages.id（对话消息） |
| event_key | VARCHAR(64) | 否 | 业务事件摘要 |
| kind | VARCHAR(32) | 否 | 关怀/日程/系统 |
| title | VARCHAR(128) | 否 | 标题 |
| body | TEXT | 否 | 内容 |
| read_at | DATETIME(3) | 是 | 已读时间 |

唯一`(user_id,event_key)`。唯一`(care_task_id)`。索引`(user_id,read_at,created_at)`。

### notification_deliveries · 投递尝试

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| notification_id | BIGINT UNSIGNED | 否 | FK → notifications.id（站内通知） |
| push_device_id | BIGINT UNSIGNED | 否 | FK → push_devices.id（推送通道） |
| attempt | INT | 否 | 尝试序号 |
| status | VARCHAR(20) | 否 | 待发/已提交/失败/取消 |
| error_code | VARCHAR(48) | 是 | 错误分类 |
| sent_at | DATETIME(3) | 是 | 提交时间 |

唯一`(notification_id,push_device_id,attempt)`。

### push_devices · 推送通道

| 字段 | MySQL 类型 | 可空 | 用途或外键 |
| --- | --- | --- | --- |
| device_id | BIGINT UNSIGNED | 否 | FK → user_devices.id（登录设备） |
| session_id | BIGINT UNSIGNED | 否 | FK → user_sessions.id（登录会话） |
| channel | VARCHAR(32) | 否 | 通道 |
| token_cipher | BLOB | 否 | 推送令牌密文 |
| revoked_at | DATETIME(3) | 是 | 停用时间 |

唯一`(session_id,channel)`。索引`(device_id,revoked_at)`。
