# 结构化消息块

[对话服务](ai-service-api.md) · [事件协议](sse-protocol.md) · [预览工具](ai-tools.md)

一个回答由有序的 Block 组成。block_id 在回答版本内唯一。type 选择对应 data 模型，按 OpenAPI 的 oneOf 校验。在线流统一用 block 事件，文本可先用 delta 逐段发送。历史消息使用同一结构。

| type | data 模型 | 展示与权限 |
| --- | --- | --- |
| text | BlockText | text 为纯文本，不解释为可执行内容 |
| health_card | Health | 日期、获准指标与来源，缺失时不得编造测量值 |
| activity_card | Activity | 标题、内容、时长、理由、类别与推荐方向。后端入库后补 recommendation_id |
| schedule_card | Card | 展示日程差异、冲突与范围。写入前须有效预览 |
| memory_card | Card | 提议新增、更新、合并或设定有效期，逐条确认 |
| profile_card | Card | 资料、兴趣、目标或关怀设置差异，允许选择部分字段 |
| feedback_card | Card | 快捷评价、标签及可选文字，可拒绝回答 |
| suggested_actions | Suggested | actions 只列允许的操作标识，由 App 映射到已有业务入口 |

## 示例

```json
{"block_id":"blk_02","type":"profile_card","action_id":"act_01","action_version":1,"data":{"operation":"preview_care_settings","preview_id":"prev_01","fields":{"daily_limit":{"before":3,"after":2}}}}
```

点击确认后，向 `POST /api/v1/message-actions/act_01/confirm` 提交 `{"version":1,"selected_fields":["daily_limit"]}` 和独立幂等键。拒绝时向 reject 提交同一版本。日程操作按完整业务对象确认，不能截断必填字段。

## 服务端校验顺序

1. 检查协议版本、允许的块类型、必填字段和时长等约束。工具返回的 preview_id 必须属于当前任务，忽略模型自行声称的业务授权。
2. 对照权威数据验证目标归属。只有后端可以补充 action_id、action_version 和 recommendation_id。涉及写入但缺少凭据的卡片不得开放执行入口。可选快捷操作不等于用户确认。
3. 结构错误时仅尝试修正失败块，建议最多一次。失败时保留已验证的内容，转为文本提示。未知类型不执行，权限失败不请求模型绕过。
4. 修改或删除源消息后使待确认卡片失效。重选回答只影响未来上下文，已提交的记忆、日程和行动独立存在。
