# AI → 业务后端 · API12

[工具 OpenAPI](openapi-ai-tools.yaml) · [全局协议](conventions.md) · [消息块](message-blocks.md)

每次请求同时携带 Authorization 中的服务 JWT 和 X-Task-Grant。业务后端从任务令牌确定用户。发现结果与实际调用分别鉴权，未获准工具不得调用。下表参数中的问号表示可选。所有动作预览均不写业务状态。

## 本轮实施边界与授权

API11已交付`lmk/ai-service-bridge`；API12后端在独立分支`lmk/api12-controlled-tools`实现三个内部入口、15项查询和7种预览与本人确认。真实模型和华为读取继续关闭，本轮仅使用隔离库、临时凭据和明确测试替身验证。任务授权默认空，AI预览调度与App真实确认体验尚未验收。

`AI_TOOLS_ENABLED`默认false。启用内部服务需独立`AI_TOOLS_SERVICE_SECRET`与`AI_TASK_SECRET`，各至少32字节，不能复用App登录或出站AI服务凭据。入站服务身份默认issuer/caller/audience为`anban-ai`/`anban-ai`/`anban-backend`；任务令牌继续使用API11的签发者与受众配置。具体值由双方服务端环境保持一致，App和模型上下文不接收密钥。

AI工程沿用已有`AI_TOOLS_BASE_URL`及`AI_TOOLS_SERVICE_TOKEN`：后者是符合上述入站身份的服务JWT，不是App访问令牌，也不是密钥原文。生产服务凭据的签发、续期与轮换仍由双方负责人确定，本轮不创建真实凭据或部署配置。

任务范围默认空，只有可信后端代码可以为真实运行任务登记。没有新增公开授权端点，也不根据用户文本扩大权限。SQL范围绑定任务、尝试号、工具名、指标、日期、明细许可、记忆ID和健康授权代次；令牌范围必须与其一致。发现只展示当前获准且已注册的工具，调用再次检查当前会话、来源与授权。工具调用最多100个唯一call_id，同ID不同参数冲突；同参数重试不重复创建预览。查询始终重读当前数据，不缓存查询正文供旧授权重放。

任务JWT最长120秒，且不晚于当前会话、绝对会话和任务租约；服务JWT按自身exp校验，不套用120秒上限。预览供用户阅读后确认，最多保留10分钟并受发起会话期限约束；正常任务JWT到期不等于已完成回答的卡片立即过期。scope撤回、会话退出、源消息删除、隐私或业务版本变化仍会阻止执行。模型不能调用App确认接口。

T03–T05只读任务允许的指标与日期，并复核对应华为授权代次及scopes快照；T04未获明细权限时不能返回details。手动记录、课表、个人日程、行动历史和反馈属于详细记录，必须单独获准。T11只返回任务范围内仍有效的确认记忆；T14还要求总设置及逐条反馈授权，当前总设置关闭时拒绝访问，不能伪装成没有反馈。资料、兴趣及目标的并发保护使用内部单调版本，不改变现有App资料响应。

日期范围包含首尾自然日，课表使用学期timezone，其余日期查询使用当前用户timezone。T05以及T04附带的基线还要求前30个自然日获准，不自动扩展范围或把不足授权裁成完整基线。调课的原日期与完整目标区间、个人日程和健康原始明细的完整区间必须在grant内；跨界则403，不裁剪后仍沿用整段原值。查询窗口可以小于grant，完整区间仍在grant内的记录可以返回。日摘要仍沿用各指标的原有日期归属规则。

T13和T14按记录created_at所在本地自然日筛选，游标保留相同的用户、日期与授权条件；该口径不是完成时间或修改时间，不新增响应字段。后续若调整历史时间口径，需同步修改筛选、游标和说明。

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
| T13 | `get_activity_history` | 按授权创建日期读取行动历史，不等于期间完成量 | `cursor?:ID, limit?:positiveInt` | `Cursor<Action>` |
| T14 | `get_feedback_history` | 按授权创建日期读取允许个性化的反馈 | `cursor?:ID, limit?:positiveInt` | `Cursor<Feedback>` |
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

可见卡片data固定为operation、preview_id、fields；fields._preview携带只读conflicts和expires_at，不属于可选写字段。资料字段使用profile.nickname等路径，interests、goals按整体选择；关怀设置使用daily_limit等平铺键。只能选择实际展示的写字段，静默起止必须成对；其余五类按完整预览确认。既有App确认接口仍须用户登录、当前选中且已完成回答、action版本与独立UUID幂等键。

T20更新既有记忆时目标必须在memory_ids中。日程及行动预览要求明细与完整影响日期范围；有限授权不能覆盖无界future/all操作，单个合法日期的single操作可以预览且不会返回整条无限重复规则。已接受、未开始且未安排的本人行动可继续安排，即使原推荐已过期；不自动完成行动。

同一预览只绑定一个回答块和action；重复确认在当前权限与来源校验后重放，不重复业务写入。后续目标版本变化会阻止旧成功重放。拒绝、到期、源删除、重新生成、回答重选或撤权会清理待确认参数、卡片和相关流/幂等副本；已本人确认的业务独立保留。单个任务内call_id唯一，相同调用重试不得重复创建确认卡。MCP仅预留适配能力，不作为本轮运行依赖。
