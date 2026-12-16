# AI → 业务后端 · API12

[工具 OpenAPI](openapi-ai-tools.yaml) · [全局协议](conventions.md) · [消息块](message-blocks.md)

每次请求同时携带 Authorization 中的服务 JWT 和 X-Task-Grant。业务后端从任务令牌确定用户。发现结果与实际调用分别鉴权，未获准工具不得调用。下表参数中的问号表示可选。所有动作预览均不写业务状态。

## API12 工具发现与调用

| 方法与路径 | 输入 | 返回 data | 行为与约束 |
| --- | --- | --- | --- |
| `GET /internal/v1/tools` | 无 | 200 `ToolList` | 返回本任务当前可用工具及参数规范 |
| `GET /internal/v1/tools/{name}` | 无 | 200 `ToolInfo` | 只允许查询已授权工具 |
| `POST /internal/v1/tools/invoke` | `Invoke` | 200 `Result` | 按名称选择参数模型，复核用户、工具和时间范围，预览不执行修改 |

## 22 个工具

工具描述以 JSON Schema 表达。工具清单和调用使用同一注册表。OpenAPI 中 Invoke 与 Result 均按 tool_name 区分分支，配对检查 call_id 与工具名称。参数与结果为独立对象，空参数传 `{}`。

| 编号 | tool_name | 目的 | arguments | result |
| --- | --- | --- | --- | --- |
| T01 | `get_user_profile` | 获取必要个人资料 | 空对象 | `Profile` |
| T02 | `get_user_preferences` | 获取兴趣与成长目标 | 空对象 | `interests:List<Tag>,goals:List<Tag>` |
| T03 | `get_health_overview` | 当日状态与数据时效 | `date?:date` | `Health` |
| T04 | `get_health_trends` | 默认只给趋势，明细另验L3范围 | `metric:Metric, start_date:date, end_date:date, granularity?:Granularity, include_details?:boolean, cursor?:ID, limit?:positiveInt` | `ToolTrend` |
| T05 | `get_health_baselines` | 查询双基线和样本数 | `metric:Metric, date:date` | `List<Baseline>` |
| T06 | `get_manual_records` | 单独授权的本人补录 | `start_date:date, end_date:date, cursor?:ID, limit?:positiveInt` | `Cursor<Manual>` |
| T07 | `get_timetable` | 获取指定学期和时段的课程 | `semester_id:ID, start_date:date, end_date:date` | `Table` |
| T08 | `get_personal_events` | 仅读取获准日程字段 | `start_date:date, end_date:date` | `List<Event>` |
| T09 | `get_free_time` | 查询候选空档 | `date:date, min_duration_minutes?:positiveInt` | `List<Period>` |
| T10 | `get_current_scene` | 当前校园场景与免打扰情况 | 空对象 | `Scene` |
| T11 | `get_user_memories` | 只返回有效且任务相关的确认记忆 | `category?:string` | `List<Memory>` |
| T12 | `get_activity_templates` | 检索活动模板 | `category_id?:ID, page?:positiveInt, page_size?:positiveInt` | `Page<Template>` |
| T13 | `get_activity_history` | 获取获准使用的行动结果 | `cursor?:ID, limit?:positiveInt` | `Cursor<Action>` |
| T14 | `get_feedback_history` | 获取允许用于个性化的反馈 | `cursor?:ID, limit?:positiveInt` | `Cursor<Feedback>` |
| T15 | `get_growth_overview` | 查询个人成长统计 | 空对象 | `Growth` |
| T16 | `preview_create_event` | 预览新建日程与冲突 | `ScheduleInput` | `Preview` |
| T17 | `preview_update_event` | 预览日程变更影响范围 | `event_id:ID, change:EventUpdate` | `Preview` |
| T18 | `preview_delete_event` | 预览删除范围 | `event_id:ID, change:EventChange` | `Preview` |
| T19 | `preview_profile_update` | 对比个人资料、兴趣或目标，不涉及凭证 | `PreviewProfile` | `Preview` |
| T20 | `preview_memory_update` | 生成记忆候选或变更对比 | `PreviewMemory` | `Preview` |
| T21 | `preview_activity_schedule` | 检查行动计划的时段冲突 | `Plan` | `Preview` |
| T22 | `preview_care_settings` | 预览关怀设置差异 | `CarePatch` | `Preview` |

## 查询样例

```json
{"tool_name":"get_free_time","call_id":"call_01","arguments":{"date":"2026-12-17","min_duration_minutes":30}}
```

```json
{"code":0,"message":"success","request_id":"req_01","data":{"tool_name":"get_free_time","call_id":"call_01","result":[{"start":"2026-12-17T16:00:00+08:00","end":"2026-12-17T17:30:00+08:00"}]}}
```

## 取数顺序

1. L1 先看当前任务已经提供的上下文。若足够则直接回答。
2. L2 按需取摘要或统计。T04 默认只返回 trend，禁止擅自降级到原始数据。仅申请了统计权限时，即便同一用户也不允许取明细。
3. L3 必要时设置 include_details=true，逐次复核指标、日期、字段、条数与当前授权。未获准时整次请求返回 403/20002，不把权限失败伪装成空数据。T06、T07、T08、T13、T14 等详细记录也要检查相应范围。
4. 密码、任何登录或第三方凭证、其他用户的数据永不返回。记忆按状态和有效期过滤。工具参数不接受 user_id 或任意数据源地址。

## 预览与确认样例

```json
{"tool_name":"preview_care_settings","call_id":"call_02","arguments":{"daily_limit":2}}
```

```json
{"code":0,"message":"success","request_id":"req_02","data":{"tool_name":"preview_care_settings","call_id":"call_02","result":{"preview_id":"prev_01","operation":"preview_care_settings","changes":{"daily_limit":{"before":3,"after":2}},"conflicts":[],"expires_at":"2026-12-16T10:00:00+08:00"}}}
```

预览绑定任务、用户、参数摘要、目标版本和截止时间。AI 返回带 preview_id 的卡片，后端按预览记录还原差异，发给 App 的可执行卡片必须具有后端签发的 action_id。App 只提交确认、拒绝或允许的字段子集，不能任意替换目标。确认时重新检查时间、归属、版本和冲突。发生冲突时重新预览；拒绝、过期、版本切换后废弃的卡片均不可执行。

单个任务内 call_id 唯一，相同调用重试不得重复创建确认卡。MCP 仅预留适配能力，不作为本轮运行依赖。
