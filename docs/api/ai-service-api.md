# 业务后端 → AI 服务 · API11

[服务契约与示例](openapi-ai-service.yaml) · [授权](conventions.md) · [反向工具调用](ai-tools.md)

业务后端是调用方。除三个基础 GET 只需要服务 JWT，其他调用同时需要任务授权。AI 与 App 都不决定业务写入是否生效。模型、框架、推理位置由 AI 负责人自主设计。

## API11 AI 独立服务

| 方法与路径 | 输入 | 返回 data | 行为与约束 |
| --- | --- | --- | --- |
| `GET /internal/v1/health` | 仅服务 · 无 | 200 `status:ready/degraded/unavailable` | 查询服务就绪状态，不返回用户数据 |
| `GET /internal/v1/capabilities` | 仅服务 · 无 | 200 `Capabilities` | 获取实际模型能力、上限及支持的消息块 |
| `GET /internal/v1/version` | 仅服务 · 无 | 200 `ServiceVersion` | 获取服务版本及协议版本 |
| `POST /internal/v1/chat` | `Chat` | 200 `SSE` | 流式返回回答与消息块，任务取消后停止上游生成 |
| `POST /internal/v1/chat/summary` | `context:Context, turns:NonEmptyList<Turn>, from_seq:positiveInt, to_seq:positiveInt` | 200 `summary:string` | 提炼指定会话区间，禁止跨会话写入 |
| `POST /internal/v1/memory/extract` | `context:Context, turns:NonEmptyList<Turn>` | 200 `List<MemoryInput>` | 提取候选记忆，等待本人逐条确认 |
| `POST /internal/v1/memory/conflicts` | `context:Context, proposal:MemoryInput` | 200 `matches:List<id>, merged_suggestion?:string` | 对比获准记忆并给出候选合并文案 |
| `POST /internal/v1/activities/recommend` | `context:Context, filters:Filters, templates:List<Template>` | 200 `List<Activity>` | 基于活动库生成候选，不自行分配业务ID |
| `POST /internal/v1/feedback/analyze` | `context:Context, feedback:Feedback` | 200 `Analysis` | 分类并按需给出可跳过追问，不自行保存记忆 |
| `POST /internal/v1/care/evaluate` | `context:Context, trigger:string` | 200 `CareDecision` | 判断本次是否值得发送，可明确跳过 |
| `POST /internal/v1/care/generate` | `context:Context, reason_code:string` | 200 `blocks:NonEmptyList<Block>` | 生成关怀候选内容，后端复核后才投递 |
| `POST /internal/v1/timetable/recognize` | `context:Context, images:NonEmptyList<Access>, semester:Term` | 202 `Recognition` | 返回结构化课程草稿及不确定字段，待用户校对 |
| `POST /internal/v1/schedules/parse` | `context:Context, text:string` | 200 `Intent` | 解析日程操作，范围不明时返回澄清问题 |
| `POST /internal/v1/tasks` | `context:Context, task_type:string, input:json` | 200 `TaskResult` | 仅接受双方注册、有输入输出契约的扩展类型 |
| `GET /internal/v1/tasks/{id}` | 无 | 200 `TaskResult` | 同任务范围查询异步扩展任务，不扩大授权 |

## 一次调用的上下文

- Context 携带 task_id、带时区的当前时刻、timezone 和本任务可见工具名。按需包含当次场景、授权摘要、已确认记忆与偏好。上下文不含用户访问令牌和华为凭证。
- Chat 只接收本会话近期消息、可用的历史摘要和当次输入。图片通过短期授权 URL 传递。以用户当前描述为先，再考虑日程、环境、近期反馈与长期偏好。历史不足时直接说明缺口。
- 后端将任务 ID 绑定到模型请求，取消时撤销该任务的工具授权并中断上游请求。生成截止后丢弃迟到事件。传输中断与用户取消是两种结果，规则见 [SSE 协议](sse-protocol.md)。

API11初始交付只处理文字，API12现允许按持久任务范围与上游tool_calling能力取交集填充Context.tools；默认仍为`[]`，不会因用户提问自动增加权限。任务JWT携带可信登记的范围，实际调用还须通过API12当前权限复核。Context没有直接反馈字段；获准任务可用T14读取满足日期、明细及双重授权的反馈，已有撤权和版本守卫继续生效。真实AI如何使用反馈及其推荐效果尚未验收。

上游只可提交已声明能力且本任务获准的工具进度，以及profile_card、memory_card、schedule_card的预览引用。后端从真实SQL预览重建可见差异并签发action_id，不采用模型自填字段或操作凭据。当前AI调度器仅接入只读工具，预览调度和卡片输出留待AI负责人接线；后端支持不等于真实AI已能生成这些卡片。

```json
{
  "context":{"task_id":"gen_01","now":"2026-12-16T09:40:00+08:00","timezone":"Asia/Shanghai","tools":["get_free_time"]},
  "history":[],
  "input":{"role":"user","text":"只有五分钟，想试试室内摄影。"}
}
```

## 能力协商与回退

1. 服务启动或配置刷新时读取 version、health、capabilities。协议主版本不兼容时停用对应 AI 能力，保留基础业务。能力标志建议使用 text_chat、streaming、image_understanding、tool_calling、memory_extraction、timetable_recognition。未声明能力按不可用处理。
2. 后端按服务能力、平台开关、文件上限、当前用户授权取交集。图片识别不可用时保留手工录课。关怀评估返回 send=false 时不调用生成接口，模型不可用时不补造内容。
3. 对模型输出校验[消息块](message-blocks.md)、业务约束和权限。结构错误可用同一任务请求针对错误块的修正，首版建议最多一次。不得重复已成功的操作或片段。无效卡片丢弃，必要时提供纯文本提示。授权失败不重试。
4. 扩展任务需预先约定 task_type、输入输出 JSON Schema、权限和时限。未注册类型返回 422。排队结果凭 task_id 读取，任务范围不得扩大。不得将扩展入口用作任意命令或数据库操作。

API10当前后端仅定义可替换CareProvider，尚未安装生产AI适配器或调用上述关怀HTTP端点。评估使用send与1–48位字母/数字/下划线reason_code；生成仍返回blocks对象，本轮只接收已校验文本块，不自动执行卡片。关怀进入主对话后，后续聊天及候选记忆仍须校验其直接或继承来源；生产源和推送渠道不因接口契约存在而视为已接通。

## 场景约束

课表先返回草稿，不能确定的周次、节次写入 issues，缺失字段不得伪造。日程有歧义时先返回 clarify。已确认的长期记忆才可以跨会话使用。反馈分析仅输出建议，日程与偏好更新均需要本人确认。推荐活动需返回理由、耗时和内容，筛选不出符合条件的活动时允许空数组。
