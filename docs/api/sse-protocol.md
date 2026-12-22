# SSE 流式协议

[App 契约](app-api.md) · [AI 服务](ai-service-api.md) · [消息块](message-blocks.md)

## 两段流

| 流 | 建立方式 | 事件来源 |
| --- | --- | --- |
| AI → 后端 | POST /internal/v1/chat，内部双令牌 | 模型片段与候选块，后端负责检查 |
| 后端 → App | POST 创建任务后，GET /api/v1/generations/{id}/stream | 服务端已校验内容，App 以用户 JWT 订阅 |
| 同步 → App | GET /api/v1/health/sync/{id}/stream | 指标子任务状态，恢复时以同步详情为准 |

请求接受 text/event-stream，响应使用 UTF-8。事件由 id、event 和单行 JSON data 组成，以空行结束。事件 ID 是单个任务内单调递增的十进制序号，后端独立编号。重试同一片段不能分配新块标识。连接保活可以使用以冒号开头的注释行。

## 对话事件

| event | data 必要字段 | 行为 |
| --- | --- | --- |
| start | generation_id | 一次生成任务开始 |
| delta | block_id、text | 按顺序追加增量文本，不能覆盖已有文字 |
| tool_start | call_id、tool_name | 展示工具运行状态，不输出令牌和参数 |
| tool_end | call_id、tool_name、ok | 只报告是否成功 |
| block | block_id、type、data | 完整校验后一次发送。相同 block_id 替换该块的临时展示，不追加重复副本 |
| done | generation_id、message_id | 最终回答已持久化，停止重连 |
| error | code、message、request_id、retryable | 终止，保留有效内容 |
| cancelled | generation_id | 主动取消，停止生成 |

内部流用 context.task_id 关联本次请求，开始和结束事件携带此值作为 generation_id。内部 done 不要求 message_id，业务后端落库后再为 App 补齐。工具失败若可继续，只发 tool_end 和自然语言说明。终止事件只能有一个。

API12仅在能力声明与任务范围都允许时接收tool_start/tool_end，最多100个唯一call_id，名称必须匹配、开始结束成对；参数和凭据不进入事件。写入App流前再核对实际SQL grant、call_id及tool_name，不以模型声明证明发生过调用。预览卡片先由后端绑定真实预览、重建差异与action标识，再进入现有块校验和持久流；模型不能提交后端私有trusted_card事件。取消、撤权及来源失效仍经过逐片段和完成前校验。当前AI仅有只读工具调度，后端支持预览事件不表示真实模型已经输出卡片。

```text
id: 1
event: start
data: {"generation_id":"gen_01"}

id: 2
event: delta
data: {"block_id":"txt_01","text":"试试窗边的光影。"}

id: 3
event: block
data: {"block_id":"blk_01","type":"activity_card","recommendation_id":"rec_01","data":{"title":"寻找三种光影","instructions":"在窗边拍三种光影。","duration_minutes":5,"rationale":"符合室内和五分钟限制","category_id":"photo","direction":"familiar"}}

id: 4
event: done
data: {"generation_id":"gen_01","message_id":"answer_01"}

```

## 恢复和终止

- API06当前用SQL持久generation_events保存24小时，消息、任务和事件同事务；不依赖Redis缓存来证明已持久化。单任务上游最多2000事件、1MiB载荷，慢客户端逐条等待排空，10秒超时关闭连接，继续按Last-Event-ID恢复。读取与重放不触发模型；生产模型未配置，任务明确failed/20001。
- App 保存最后已应用序号，重连携带 Last-Event-ID，如 2。先认证并核对任务归属，再返回更大的序号。仅 App 与后端之间支持该重放。多次订阅不启动新生成。
- Redis 缓存过期且游标不能恢复时，建连前返回 HTTP 410/15003。App 查询任务详情，完成时读取 result，运行中查询最新状态。重新生成必须由用户发起。令牌过期按全局规范处理。
- 连接断开不等于用户取消。取消与完成并发时仅允许一次终态更新，取消后的迟到片段不再交给 App。部分内容标记中断，不能执行失效卡片。
- 同步流以 progress 发送 Sync 快照，结束时 done 附最终 Sync，包含 partial、failed 或 revoked 等业务终态。部分成功仍保留成功指标。无法恢复时 GET /api/v1/health/sync/{id}，不重新发起一次同步。百分比未知时仅显示阶段和实际时间范围。
- 当前API03实现只提供快照恢复。Last-Event-ID作为本连接后续序号起点，重新发送最新快照；没有同步历史事件缓存或逐条重放，App应按任务ID替换快照。上方410/重放规则为生成流的设计要求，尚未在API03承诺实现。
- HTTP 建连前使用[标准错误](error-codes.md)。建连后发送 error 并关闭，不能在流内改写 HTTP 状态。
