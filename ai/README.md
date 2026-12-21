# 安伴 AI 独立服务

第 1 项开发任务提供 API11 的服务发现、通用鉴权、请求校验，以及 API12 的出站工具客户端。使用 Python 3.12、FastAPI 和 uv。服务启动时读取仓库中的 [API11](../docs/api/openapi-ai-service.yaml) 和 [API12](../docs/api/openapi-ai-tools.yaml)，运行时请保留 `ai/` 与 `docs/api/` 的相对位置。

## 本地启动

在仓库根目录打开 PowerShell。首次安装依赖并生成本机开发密钥，命令以独占方式创建 `ai/.env`。已有该文件时跳过生成命令。也可以参考 [.env.example](.env.example) 通过环境变量提供配置。

```powershell
Set-Location ai
uv sync --locked
@'
from pathlib import Path
from secrets import token_hex
with Path(".env").open("x", encoding="utf-8") as out:
    for name in ("AI_SERVICE_SECRET", "AI_TASK_SECRET"):
        print(name, token_hex(32), sep="=", file=out)
'@ | uv run --locked python -
```

在 `ai/` 启动服务。HTTP 仅用于本机回环验证，三方联调按 [API00](../docs/api/conventions.md) 使用 HTTPS。

```powershell
uv run --locked uvicorn anban_ai.main:create_app --factory --host 127.0.0.1 --port 8100 --no-access-log
```

在第二个 PowerShell 窗口进入 `ai/` 后执行以下查询。示例在本机签发一分钟的测试凭证，输出仅含接口响应。

```powershell
@'
from time import time
import httpx
import jwt
from anban_ai.security import Settings

settings = Settings()
claims = {
    "iss": settings.issuer, "aud": settings.audience,
    "sub": settings.caller, "exp": int(time()) + 60,
}
token = jwt.encode(claims, settings.service_secret.get_secret_value(), algorithm="HS256")
with httpx.Client(base_url="http://127.0.0.1:8100", trust_env=False) as client:
    for name in ("health", "version", "capabilities"):
        result = client.get("/internal/v1/" + name, headers={"Authorization": "Bearer " + token})
        print(name, result.raise_for_status().json())
'@ | uv run --locked python -
```

## 目前可以验证的行为

| 请求 | 预期结果 |
| --- | --- |
| `GET /internal/v1/health` | 200，模型客户端启用时返回 `ready`，关闭时返回 `degraded`。就绪检查仅反映本地初始化，云端连通性通过真实请求验证 |
| `GET /internal/v1/version` | 200，协议版本 `1.0`，服务版本来自 pyproject.toml |
| `GET /internal/v1/capabilities` | 200，启用模型后开放 `text_chat`、`streaming`、`memory_extraction` 和 `text` 消息块。同时配置 API12 后开启 `tool_calling` 并声明 `activity_card`。课表识别单独配置，聊天仍仅支持文字 |
| `POST /internal/v1/chat` | 双凭证，启用模型后返回 UTF-8 SSE，活动推荐可在文本块后附加活动卡 |
| `POST /internal/v1/activities/recommend` | 双凭证，启用模型后返回 0 至 3 条活动。请求自带模板时可独立运行 |
| `POST /internal/v1/chat/summary` | 双凭证，启用模型后返回单个会话区间的 `data.summary` |
| `POST /internal/v1/feedback/analyze` | 双凭证，返回反馈类别，可附一条可跳过的追问或一条候选记忆 |
| `POST /internal/v1/memory/extract` | 双凭证，从用户文字提取待确认的 `MemoryInput` 列表 |
| `POST /internal/v1/memory/conflicts` | 双凭证，返回匹配的有效记忆 ID，必要时附候选合并文案 |
| `POST /internal/v1/timetable/recognize` | 双凭证，启用课表识别后返回 202 和待校对的课程及问题列表 |
| `POST /internal/v1/schedules/parse` | 双凭证，启用模型服务后返回 200 和单条日程意图或澄清问题 |
| `POST /internal/v1/care/evaluate` | 双凭证，启用模型服务后返回 200 和 `send`、`reason_code`，判断阶段不调用模型 |
| `POST /internal/v1/care/generate` | 双凭证，重新核对条件后生成一个候选 `text` 块，不执行投递 |
| 其余 API11 业务请求 | 验证服务和任务授权，按 OpenAPI 校验请求。未接入的模型能力在建流前返回 503/20001 |
| `POST /internal/v1/tasks`、`GET /internal/v1/tasks/{id}` | 当前无已注册扩展任务。提交未注册类型返回 422/20003，同任务查询返回 404/90006，跨任务查询返回 403/20002 |

每次 HTTP 请求生成新的 `request_id`，与 `X-Request-ID` 响应头相同。服务凭证无效返回 401，任务或工具范围不符返回 403/20002，正文校验失败返回 400/90001。错误码见 [统一定义](../docs/api/error-codes.md)。

## 本地签发约定与联调边界

API00 规定双凭证与授权范围，实际签发配置待三方对齐。下面是本地测试约定，集中在 [security.py](anban_ai/security.py)。两条密钥必须不同，各至少 32 字节。

| 凭证 | 本地校验 |
| --- | --- |
| `Authorization: Bearer <JWT>` | 以 `AI_SERVICE_SECRET` 校验 HS256。要求 `iss`、`sub`、`aud`、`exp`。前三项默认对应 `anban-backend`、`anban-backend`、`anban-ai`，可通过示例配置覆盖 |
| `X-Task-Grant` | 三个基础查询免此头。其余操作使用 `AI_TASK_SECRET` 独立校验 HS256，要求相同签发者、受众及有效期检查，`sub` 为非空用户主体，`task_id` 与请求一致，`grant_version` 为正整数，`tools` 包含当前上下文所列工具 |

任务授权可带 `metrics` 指标列表和 `start_date`、`end_date` 自然日边界。默认指标列表为空，健康趋势明细还需显式授予 `allow_details=true`。AI 核对任务、工具、所请求的指标及显式日期边界。当前有效授权代次、数据归属、明细时间范围与撤权状态由业务后端在每次取数时复核。

[ToolsClient](anban_ai/tools.py) 按对话请求创建，共享 HTTPS 连接池。客户端提供 `discover`、`describe`、`invoke`，依据 API12 的 22 个分支校验参数和结果，匹配工具名与调用编号。每次调用使用独立编号。客户端拒绝跳转，授权失败直接结束。后续联调需确认出站凭证签发方式、任务令牌跨服务受众和授权代次复核规则。

## 多轮对话与历史摘要

按 [API11](../docs/api/ai-service-api.md) 提交以下虚构请求体。每个生成任务使用自己的授权，`context.task_id` 与任务令牌绑定。调用方按会话筛选历史和摘要，服务按请求组装上下文，进程中不保存聊天记录。

```json
{
  "context": {
    "task_id": "gen_02",
    "now": "2026-12-19T09:40:00+08:00",
    "timezone": "Asia/Shanghai",
    "tools": []
  },
  "summary": "这次课间只有五分钟，用户想留在教室。",
  "history": [
    {"role": "user", "text": "想练习摄影。"},
    {"role": "assistant", "text": "可以试试同一个物体的不同角度。"}
  ],
  "input": {"role": "user", "text": "用桌上的水杯怎么拍？"}
}
```

- **上下文**　保留当前提问、摘要、获准的场景、健康摘要、偏好及有效记忆。历史从最近一条向前取，最多 24 条，裁剪时移除开头失去提问的助手回复。输入预算为 32768，按 UTF-8 字节数加每条 16 的保守开销估算。必要内容单独超限时返回 413/15002。当前输入必须是非空用户文字，图片暂时返回 503/20001。
- **历史摘要**　调用方把同一会话选定区间的消息按时间排序，发送 `context`、`from_seq`、`to_seq` 和 `turns`。序号为正整数且起始值不大于结束值。模型仅接收区间和提供的消息。调用方保存返回的摘要，下次将它传入 `summary`，将区间之后的消息传入 `history`。超长区间需分段。摘要不会被确认为长期记忆。
- **事件**　按 [SSE 协议](../docs/api/sse-protocol.md) 消费 `start → delta… → block → done`。事件序号从 1 递增，最终文本块替换同一 `block_id` 的临时展示。内部流的 `generation_id` 即任务 ID，业务后端落库后补充消息 ID。上游取消且连接仍有效时发送 `cancelled`，断开内部请求会终止上游消费。建流前失败使用标准 JSON，建流后失败以 `error` 结束，关联响应头 `X-Request-ID`。
- **工具进度**　需要取数时，在 `start` 和首条 `delta` 之间发送成对的 `tool_start`、`tool_end`。只传递调用编号、工具名和结束时的成功标志。可恢复失败时继续生成，授权被撤销时以 `error` 结束。

在 `ai/` 执行 `uv run --locked python -m pytest tests/test_chat.py -q` 可离线验证多轮请求、授权、摘要回填、异常终止以及取消。

## 用户意图识别与任务调度

第 4 项沿用 `POST /internal/v1/chat`。[意图识别](anban_ai/intent.py) 支持倾诉、状态理解、偏好调整、行动反馈、状态回顾、日程、推荐解释、兴趣探索、活动推荐和日常聊天。一句话可以命中多个意图。明确表达优先用本地规则处理，无法确定时用当前模型的结构化输出分类。分类输入只取最近四条中的用户和助手文字片段及本轮文字片段。分类超时或模型异常时按一般对话处理。模型不能指定工具名、参数或访问地址。

| 示例 | 本轮处理 |
| --- | --- |
| 昨晚没睡好，现在有十分钟，想做点轻松的事情 | 同时考虑状态、时长和强度，直接给出建议 |
| 我很烦，只想聊聊 | 只倾听，不主动推荐或发起查询 |
| 明天什么时候有空？根据我的偏好推荐一下 | 查询明天空档。上下文中已有偏好时跳过偏好查询 |
| 那后天呢？ | 最近的用户提问明确查询空档时，按新日期重新检查授权 |
| 近七天步数趋势 | 只请求含今天在内的七个自然日的按天统计，检查指标和起止日期 |
| 明天下午提醒我去图书馆 | 仅梳理需求，不调用预览工具或执行写入 |

[调度器](anban_ai/dispatch.py) 支持空档、偏好、场景、健康概览、趋势、基线、成长概览以及第 7 项的活动模板和反馈历史查询。日期以 `context.now` 所带的本地偏移为准，单日支持昨天、今天、明天、后天和 ISO 日期。时间范围不明确时提示追问。查询前检查任务授权、上下文工具清单和 API12 发现结果，所有意图共享每轮最多三次只读调用的额度。趋势不请求原始明细。记忆持久化和日程确认仍待联调。

## 身心状态理解与校准

第 5 项在原有 `/internal/v1/chat` 中运行。[状态校准模块](anban_ai/state.py) 在发送给模型前检查本轮自述、API11 的 `context.health` 和 API12 的只读结果。沿用文本块和已有工具进度事件。

- **本人感受优先**　从本轮中文原话提取明确的精力、情绪和睡眠描述，保留“不累”等否定表达。本人感受与设备记录分别提供给模型。指令要求模型避免用穿戴数值推断情绪、疾病或综合健康评分。自述缺失且会影响建议时，可简短询问实际感受。
- **纠正与拒用**　按第 13 项的规则，在当前会话中区分单次拒用、数据纠正与明确恢复。只想倾诉时也不附带健康摘要。AI 不修改原始记录或写入长期记忆。
- **时间与来源**　睡眠按醒来日归属。测量时间和同步时间分别保留，缺少可选时间戳时不补造时间或同步频率。结合自然日与后端状态判断时效，不自行设置过期分钟数。时间早于测量的同步记录、未来读数、日期不符、重复指标及单位异常都不提供数值。睡眠及活动时长使用 `min`，心率使用 `bpm`，步数使用 `steps`。
- **数据质量**　只使用经过校验的 `available` 数值，保留真实的零步。对于 `partial`、`missing`、`outdated`、`insufficient_data`、`incomparable`，保留状态，省略读数。当天累计步数和活动时长缺少同截止时段基线，禁止与历史全天均值相减。
- **历史比较**　明确询问与平时的差异且已有可用单日值时，按授权请求 T05。没有单日值时可用 T04 按日统计及其基线，避免重复查询。只接受授权内、排除对比日的完整 7 天或 30 天窗口。单位一致且可比时按“对比日数值减历史均值”计算差值。按 [API04](../docs/api/app-api.md) 当前约定，完整窗口也可能返回 `label=incomparable` 及描述均值。此时只保留历史均值，不给差值或涨跌判断。

例如，给本轮任务授权 `metrics=["sleep_duration"]`，在任务和上下文均允许 `get_health_baselines` 时，可用下面的虚构 `context.health` 测试“昨晚睡眠时长和平时比怎么样？我现在不累，只有五分钟，可以做什么？”。将 `context.now` 设为 `2026-12-16T09:40:00+08:00`。把状态换成 `missing` 或在问题前加上“昨晚手环没戴好”，两种情况下都应跳过基线查询。

```json
{
  "day": "2026-12-16",
  "values": [{
    "metric": "sleep_duration", "unit": "min", "value": 381,
    "source": "示例手环", "status": "available",
    "measured_at": "2026-12-16T07:10:00+08:00",
    "synced_at": "2026-12-16T08:30:00+08:00"
  }]
}
```

## 情绪陪伴与共情策略

第 6 项沿用 API11 的 `POST /internal/v1/chat`。使用者直接用文字表达当下需要，无需新增模式字段或前端按钮。[陪伴策略](anban_ai/companion.py) 与[意图识别](anban_ai/intent.py) 共同决定本轮是否需要工具、哪些背景可以交给模型、回答时应注意什么。

| 本轮表达 | 回应方式 | 工具与背景 |
| --- | --- | --- |
| “我很委屈，先听我说。” | 用一两句话回应具体经历，避免主动给方案或催促对方继续 | 倾听、放松和情绪分析均停用 API12，省略结构化健康摘要、兴趣偏好和长期记忆 |
| “我想缓一缓，只有两分钟。” | 引导一个能随时停止的放松步骤，遵守时间限制 | 同上 |
| “帮我理一理刚才的事。” | 区分事实和猜测，提出一种可能的理解，避免给他人的动机下定论 | 同上 |
| “现在给我一个五分钟内能做的建议。” | 提供一个可拒绝的选择与理由，避免重复已被拒绝的建议 | 恢复常规上下文和按需授权查询，单纯请求建议不会触发数据查询 |
| “换个话题，帮我查明天的空档。” | 退出陪伴方式，转入普通任务 | 按第 4 项的授权和工具选择规则处理 |

**多轮切换**　当前明确要求优先。续聊时只从最近 8 条历史中的用户发言识别先前的选择，每条最多取末尾 600 字。用户可以直接说“倾听”“放松”“分析”“找活动”，也可以随时说“停一下”。同一轮内改变主意时按后续明确表达处理。请求建议只适用于当次回答。上一条助手消息已经提问，或用户明确表示不想被追问时，提示模型本轮不再提问。

**数据边界**　服务不保存个人情绪档案。调用方传入的同一会话历史和摘要仍用于理解上下文。摘要提示要求保留本次选择及用户改口，不把临时情绪和陪伴方式写成长期偏好。服务按本轮决策控制工具和结构化背景，回复的语气、长短及是否追问由模型根据提示生成，不对已流出的句子做事后改写。中文规则和模型分类都有可能误解含蓄表达。

**真实模型对照**　用虚构的小组展示场景验证了 `qwen4-max` 的六轮切换。按顺序输入“先听我说”“我准备了一周”“陪我放松一下”“帮我分析一下”“给我一个建议”“先不说办法了”，每轮将用户输入和助手回复追加到下一轮历史。核对每轮 `delta` 拼接后与最终文本块相同，并单独检查事实是否有依据。复测中模型仍偶尔把“展示时被打断”理解成“没能讲完”。用户未确认的结果不能作为后续推荐的事实依据，这类错误留作第 8 项事实校验的回归样例。

**离线验收**　运行以下命令验证模式选择、续聊、拒绝后停止、工具隔离及 SSE。测试使用模拟服务。

```powershell
uv run --locked python -m pytest -q tests/test_companion.py tests/test_chat.py
```

## 个性化活动推荐与排序

第 7 项的[推荐接口和聊天活动卡](anban_ai/recommendation/service.py)共用同一套筛选和排序逻辑。启用模型后，可用下列虚构请求体调用 `POST /internal/v1/activities/recommend`。请求头沿用 API11 双凭证约定，任务令牌需绑定同一个 `task_id`。

```json
{
  "context": {
    "task_id": "demo_7",
    "tools": [],
    "now": "2026-12-16T09:40:00+08:00",
    "timezone": "Asia/Shanghai",
    "preferences": ["摄影"]
  },
  "filters": {"available_minutes": 5, "location": "indoor", "intensity": "low"},
  "templates": [
    {"id": "demo_photo", "category_id": "photo", "title": "窗边摄影",
     "duration_minutes": 3, "instructions": "独自在教室用手机拍下课桌上的光影。"}
  ]
}
```

这条请求会返回一项三分钟的 `familiar` 活动。若在 `filters.description` 补充“今天不想摄影”，接口返回 HTTP 200 和空数组 `data: []`。未启用模型时返回 503/20001。

### 模板和授权

- 请求优先使用自带模板。模板列表为空或聊天需要活动卡时，按本轮授权调用 T12 `get_activity_templates`，只取第一页，最多 20 条。没有合格模板就跳过专用于排序的偏好和反馈查询。
- 缺少偏好且本轮未指定兴趣时可调用 T02 `get_user_preferences`。T14 `get_feedback_history` 最多读取 20 条，只使用允许个性化且文字中能明确关联活动和评价的反馈。单独的 ID、评分、跳过记录不能用于推断喜好。记忆须处于 `active` 状态，已确认且在有效期内。
- 聊天中，活动推荐或兴趣探索通常最多两张卡，明确只要一条或在陪伴的建议模式中最多一张。倾听、放松、情绪分析不触发推荐。时间范围含糊时优先追问，未配置工具、缺少授权范围或没有可用模板时保留文本对话。已经发起调用后遇到撤权或授权过期会终止任务。
- 有卡时先校验活动，再按选中的标题和时长生成引导文字。工具进度之后依次发送 `delta`、文本 `block`、每张活动卡的 `block` 和 `done`。AI 只分配块编号。推荐持久化、接受与跳过、跨会话反馈关联及 App 展示留待联调。

### 排序和改写

[筛选器](anban_ai/recommendation/constraints.py)取本轮可用时间和有效场景剩余时间中的较小值，检查地点、强度、社交方式、材料、明确拒绝和场景冲突。模板属性依赖[本地词表](anban_ai/recommendation/rules.py)，无法证实所要求的地点、强度或社交方式时跳过。规则对未收录的表达和复杂否定仍可能误判。

[排序器](anban_ai/recommendation/ranking.py)按当前需求、兴趣、身心状态、时间、场景、反馈和新鲜度七项评分，初始权重分别为 25、20、15、10、10、10、10。只按有依据的维度重新归一化。内部 `Ranked.parts` 和 `reasons` 可用于离线评估。去重后每次选取扣除相似度惩罚后的最高分，最大扣 20 分。`explore_new=true` 时，有合格新方向就为其保留一个位置。权重是待验证的工程默认值。

[模型改写](anban_ai/recommendation/generation.py)一次提交选中的活动、局部序号和规则理由，不发送任务凭证、模板 ID、反馈原文或健康记录。模型仅润色步骤和理由。若无法验证改写保留了动作、时长、地点和材料，该项恢复原步骤和规则理由。模型超时或结构化生成失败时保留整批合格模板，取消和任务授权失效立即终止。

### 离线复现

在 `ai/` 执行第一条命令查看同一组模板在七种条件下的输出，第二条执行全部推荐专项测试。两条命令都使用虚构数据和模拟模型。

```powershell
uv run --locked python -m pytest -q -s tests/test_recommendations.py::test_competition_demo
uv run --locked python -m pytest -q tests/test_ranking.py tests/test_recommendation_generation.py tests/test_recommendations.py
```

| 条件 | 可观察结果 |
|---|---|
| 五分钟课间 | 慢走排第一，八分钟慢跑不入选 |
| 加入摄影兴趣 | 窗边摄影升至第一 |
| 加入课间偏好室内的确认记忆 | 教室速写排到室外慢走之前 |
| 今天不想摄影 | 窗边摄影被排除 |
| 恢复原条件并开启探索 | 出现听歌这一新方向 |
| 后续请求移除兴趣和记忆 | 恢复第一组顺序 |
| 聊天输入“只想聊聊” | 不查工具，不发活动卡 |

## 推荐解释与事实校验

第 8 项沿用 `POST /internal/v1/activities/recommend` 的 `Activity.rationale` 和 `POST /internal/v1/chat` 的文本与活动卡。无需新增字段、端点或工具权限。

### 理由从哪里来

[依据生成](anban_ai/recommendation/evidence.py)在排序时为每项建议记录 `Ranked.facts`。每条依据包含来源和可展示的短句，限本次请求使用。对外只返回 API11 已定义的字段。

| 信息 | 校验与展示规则 |
|---|---|
| 模板 | 标题明示的耗时须与模板一致，步骤合计不得超时。发现明显的虚构个人经历、保证疗效或诱导模型执行指令的内容时跳过该模板 |
| 本轮限制 | 分开写活动预计用时和可用时间。地点、社交方式和强度需有匹配的模板特征 |
| 偏好与记忆 | 区分本轮指定方向、上下文偏好和已确认且有效的记忆。可以解释摄影与速写的关联，不推断用户做过速写 |
| 反馈 | 仅依据允许个性化、明确关联且评价清晰的反馈或本会话用户表述。理由不转述反馈原文 |
| 健康数据 | 步行目标需有明确的本轮目标及第 5 项校验通过的当日步数。推荐理由不附具体读数，不据此推断疾病或情绪 |

[模型改写校验](anban_ai/recommendation/generation.py)将时长与对应语句一起核对。即使两个数字完全相同，互换活动时长和可用时间的改写也会被拒绝。单项改写缺少依据时恢复已筛选模板和规则理由。

### 聊天追问

调用方按原有会话协议把上一轮用户文字和助手最终的 `text` 块依次放入 `history`。示例使用虚构模板和同一会话。

| 本轮输入 | 可观察结果 |
|---|---|
| 我有五分钟，想留在教室，推荐几个活动 | 文本中列出带耗时和简短理由的建议，随后发送窗边摄影、速写练习两张卡 |
| 为什么推荐这个活动？ | 有两个选项时先问用户指哪一个 |
| 第二个 | 说明速写练习预计 4 分钟，符合当时 5 分钟的限制，可以在教室完成 |
| 为什么推荐围棋？ | 上组没有该活动时说明无法确认，请用户补充原建议 |

[追问处理](anban_ai/recommendation/followup.py)只在最近 8 条会话消息中定位最近一组可识别的推荐文本。纯解释直接返回文本 SSE，不重新抽取候选、不重复发卡，也不为还原历史额外查询 API12。当前偏好已撤回、记忆过期时不再引用。API11 的 `Turn` 没有原始卡片，API12 也没有按推荐 ID 取回原始评分依据的接口。仅有摘要、用户转述或单独调用推荐接口而未传入聊天记录时，无法还原当时的选择过程。

没有卡片的推荐和混合问题中的补充文字会经过[发送前校验](anban_ai/recommendation/validation.py)。简短开场可先发送，其余片段合并核对后再发送，首段实质性内容可能稍晚。涉及健康指标时只用可核实的当日或指定日期记录重建数值。普通聊天保留原来的流式响应。中文规则覆盖常见表达和已知冲突，仍可能漏掉隐含断言或拒绝合理改写。

在 `ai/` 运行离线回归，包含虚构经历、数字错配、偏好撤回、追问消歧、工具隔离、取消和授权过期等场景。

```powershell
uv run --locked python -m pytest -q tests/test_explanations.py tests/test_recommendations.py tests/test_recommendation_generation.py tests/test_ranking.py tests/test_chat.py
```

## 反馈分类与候选记忆提取

第 9 项沿用 API11 的三条独立接口。启用模型后可使用请求自带的上下文完成分析，关闭模型时沿用 503/20001。服务不保存候选、不确认记忆、不生成业务 ID。聊天不会自动提交记忆，也不会发送可写入的记忆卡。

### 反馈分析

向 `POST /internal/v1/feedback/analyze` 提交下列虚构请求体。沿用服务令牌和任务令牌，后者绑定 `task_id`。

```json
{
  "context": {
    "task_id": "demo_9", "tools": [],
    "now": "2026-12-16T09:40:00+08:00", "timezone": "Asia/Shanghai"
  },
  "feedback": {
    "id": "f1", "recommendation_id": "r1", "outcome": "skipped", "version": 1,
    "entry": {"text": "我平时喜欢摄影，但这次不想出楼", "allow_personalization": true}
  }
}
```

本次跳过的原因属于环境限制。平时的兴趣可以作为独立候选交给本人确认。成功响应的 `data` 如下。

```json
{
  "class": "environment",
  "suggestion": {"category": "interest", "content": "喜欢摄影"}
}
```

| 反馈内容 | 分类 | 处理 |
|---|---|---|
| 今天有点累 | `temporary` | 仅描述本次状态 |
| 我一直喜欢摄影 | `preference` | 允许个性化且尚未确认相同内容时返回候选 |
| 这次不想出楼 | `environment` | 不推导为长期偏好室内 |
| 时间不够，快上课了 | `time` | 不据此否定对活动的兴趣 |
| 步骤太复杂 | `quality` | 区分活动质量与用户喜好 |

[反馈分类](anban_ai/feedback.py)先使用本地规则。只有允许个性化、未发现敏感或拒绝记录信号且规则难以判断的短中文反馈，才调用当前模型做五选一分类。请求只带待分类文字，不附带用户 ID、推荐 ID、偏好、已有记忆或健康摘要。模型不能决定候选正文。调用超时、输出截断或无有效类别时保守归入 `temporary`。只有评分、标签 ID 或跳过结果时也使用这一保守分类，可附可跳过的澄清问题。

`allow_personalization=false` 时只返回本地分类，不向云端提交文字、不提议记忆。全局授权、撤权和历史反馈的可见范围由业务后端控制。API11 未提供标签语义或推荐标题，AI 不从业务 ID 猜测活动对象。

### 提取、确认与冲突

1. 调用 `POST /internal/v1/memory/extract`，使用同一结构的 `context` 和按时间排序的 `turns`。仅处理用户的明确自述，忽略助手和系统表述。多轮改口时按对象及场景保留最近的明确偏好。用户要求停止记录时清空本段此前的候选，不删除已确认记忆。
2. [本地提取器](anban_ai/memory.py)使用受控词表和句式生成 `interest`、`environment`、`social_mode`、`intensity` 或 `duration` 类别。开放式或含糊表达可能返回空列表。明确的“接下来 7 天”一类数字期限按 `context.now` 计算 `valid_until`。对于无法确定的期限，保守跳过。现阶段只处理文字。
3. 调用 `POST /internal/v1/memory/conflicts`，提交 `context` 和一条 `proposal`。显式传入 `context.memories` 时只检查该列表，空列表也不补查。未传列表且授权 T11 时通过 API12 发现并调用一次 `get_user_memories`。授权失败返回 403/20002，工具不可用返回 503/20001。未提供记忆且未授权 T11 时，空结果仅表示本次可见范围内没有匹配。
4. 仅匹配已确认、处于 `active` 状态且未过期的记忆。对完全相同或可能冲突的内容返回 `matches`。同一场景的相反表述交给本人选择。一般偏好与特定场景可以并存、且只有一个明确目标和相同有效期时，可附 `merged_suggestion`，例如“平时偏好户外活动，课间偏好室内活动”。
5. 由调用方逐条展示，用户确认后由业务后端保存。后续请求只传入仍有效的确认记忆。候选本身不会进入推荐或聊天的长期记忆。

在 `ai/` 运行下列测试。用例覆盖五类反馈、可跳过追问、拒绝记录、改口、有效期、工具撤权，以及候选从未确认到确认再到失效对排序的影响。

```powershell
uv run --locked python -m pytest -q tests/test_memory.py
```

## 第 11 项　课表识别与自然语言日程解析

这两个 API11 接口只返回草稿。AI 不创建课表或日程记录，不执行修改或删除。预览、用户确认和保存由业务端负责。

### 课表图片

在 `ai/.env` 中启用原有模型服务，另设以下两项并重启。将示例域名换成实际签发短时下载链接的可信文件域名，只填主机名。模型沿用当前供应商、密钥和结构化输出配置。

```dotenv
AI_TIMETABLE_MODEL=qwen4-max
AI_TIMETABLE_IMAGE_HOSTS=files.example.edu
```

任一项留空时，`timetable_recognition=false`，识别请求返回 503/20001。配置后 `max_images=10`，通用聊天的 `image_understanding` 仍为 false。

1. 请求携带 `context`、`semester` 和 `images`。每张图需要 `url` 和 `expires_at`。服务仅访问名单内的 HTTPS 主机，禁止重定向，不转发服务和任务凭证。
2. 支持静态 JPEG、PNG 和 WebP，每张原图最多 10 MiB、1600 万像素，原图和转换后的 PNG 各自合计最多 40 MiB。AI 校验文件、校正方向、移除元数据后，将图片及学期周数、节次表发送给模型。图片上可见的文字仍会传给模型，下载链接不会。
3. [课表识别](anban_ai/timetable.py) 根据学期作息表匹配起止时间，展开周次与单双周，合并完全重复的课程。返回的 `courses` 允许字段缺失。缺少必填信息、节次越界、周次无效或时间重叠时，`issues` 给出字段路径和核对原因。识别结果不带业务 ID。

### 中文日程

[日程解析](anban_ai/schedules.py) 使用本地规则，以 `context.now` 和 `context.timezone` 为准，不把日程文字或日程历史发给模型。一次处理一条指令。未指定免打扰时 `mute_care=false`，未指定提醒时省略 `reminder_minutes`。

| 示例输入 | 预期结果 |
| --- | --- |
| 帮我安排明天下午两点到三点在教室开组会，提前10分钟提醒，期间免打扰 | 创建组会草稿，地点为教室，保留提醒和免打扰 |
| 每周一、三、五晚上七点到八点练琴 | 从下一次符合条件的时刻开始，按周重复 |
| 把明天的组会改到下午四点 | 唯一匹配后返回修改草稿，沿用原时长 |
| 取消明天的组会 | 如为重复日程且未说明范围，先询问本次、本次及以后或全部 |
| 明天下午三点开会 | 通过 `clarify` 追问时长或结束时间 |

修改和删除仅通过 API12 T08 `get_personal_events` 查询指定日期。任务授权、上下文工具清单及工具发现均须允许读取。按完整标题、日期及可选的开始时间匹配。无法查询或无法唯一定位时不返回 `event_id`，授权过期、撤销或查询越界返回 403/20002。重复范围映射为 `single`、`future`、`all`。不支持的重复规则、含糊时间和缺失信息需要澄清。

在 `ai/` 下运行专项测试，使用模拟文件服务、模型和 API12 工具。

```powershell
uv run --locked python -m pytest -q tests/test_timetable.py tests/test_scheduling.py
```

## 第 12 项　主动关怀判断与生成

[关怀模块](anban_ai/care.py) 沿用现有模型配置，无需新增环境变量。模型服务关闭时两个入口均返回 503/20001。AI 不启动定时任务，不写通知或用户画像。

1. 后端初筛用户开关、关怀类型、暂停与免打扰时段、课表、频率、近期投递和事件有效期，再向 `/internal/v1/care/evaluate` 提交 `context` 和 `trigger`。
2. `send=false` 时结束本次任务。仅在 `send=true` 时将返回的 `reason_code` 原样交给 `/internal/v1/care/generate`，并携带更新后的 `context`，尤其是当前时间、场景、授权和有效偏好。AI 无状态，原因码仅标识关怀类型。后端负责把两次请求关联到同一触发事件。
3. 生成接口复查当前条件，返回一个简短的文字块。投递前后端再次核对设置、权限、课表、时效、频率和去重结果。过期、暂停、重复或已撤权的消息不补发。

### 触发词与原因码

API11 中两个字段都是字符串，以下值是 AI 侧首版约定，联调时需与后端任务类型对齐。未知触发词返回 `send=false` 和 `unsupported_trigger`。

| trigger | 通过时的 reason_code | 判断和文案约束 |
| --- | --- | --- |
| `class_break` | `break_check_in` | 当前确为课间。可从本轮偏好或有效的已确认兴趣中选择一个话题，不推断用户一定有空 |
| `health_update`、`data_update` | `health_check_in` | 当地当天至少一条通过状态校验、有来源及有效同步或测量时间的数据。只作一般问候，不提读数，不推断病情或心情 |
| `action_expected_end`、`action_due` | `action_follow_up` | 后端已确认事件到期。当前契约未携带关联行动 ID，不猜测具体活动、是否开始或是否完成 |

**何时跳过**　用户明确拒绝返回 `declined`，免打扰返回 `muted`，上课、考试、自习和个人日程期间返回 `busy`。缺少可用场景返回 `scene_unknown`，课间触发与当前场景不一致返回 `scene_mismatch`。若提供 `until`，过期返回 `scene_expired`，剩余不超过 2 分钟返回 `window_too_short`。2 分钟是 AI 侧的保守初值。数据不足返回 `insufficient_data`。

**只读工具**　优先使用请求上下文。缺少场景时可通过 API12 T10 `get_current_scene` 补充。生成时若已配置并允许 T10，会再查一次，原有免打扰和截止时间不会被放宽。仅数据更新触发且未附健康概览时，按授权调用 T03 `get_health_overview`。先检查任务范围、日期、指标和工具发现结果。缺少可验证依据时跳过，授权失败返回 403/20002。

**候选文案**　模型从对应场景的开场语和邀请语中各选一句，服务校验后封装为 `blocks`。只传入原因码和可选的标准兴趣词，不传原始健康值、个人标识、记忆原文或工具凭证。生成前后均检查时效。负向或未知原因码返回 400/90001，条件失效返回 409/90004 并丢弃候选。模型不可用或输出无效返回 503/20001，推理超时返回 504/20004，均不生成替代通知。

在 `ai/` 下执行专项测试，使用虚构授权、模拟工具和模拟模型，不触发真实推送。

```powershell
uv run --locked python -m pytest -q tests/test_care.py
```

## 第 13 项　用户信息使用控制与跨轮纠正管理

[信息使用规则](anban_ai/usage.py) 适用于 API11 的 `/chat`、`/chat/summary` 和 `/activities/recommend`。沿用现有请求和响应，无需新配置。服务先校验原始请求中的双凭证、工具范围和健康数据授权，再按用户表达进一步缩小可用范围。被授权范围排除的数据仍返回 403/20002。恢复使用不会扩大授权。

### 说法和生效范围

| 用户表达 | 本次处理 | 后续处理 |
| --- | --- | --- |
| 这次不要参考我的历史偏好，推荐活动 | 排除既有偏好、记忆、历史反馈及其派生排序依据。可以查询公共活动模板，保留本轮指定兴趣、时间和地点 | 下一轮按当时的有效授权和用户要求处理 |
| 不用长期记忆 | 移除已确认记忆。若允许，仍可用 T02 的当前偏好 | 默认单轮 |
| 不要参考之前的反馈 | 跳过反馈历史及反馈来源的记忆，保留其他允许的偏好 | 默认单轮 |
| 只按这次描述推荐活动 | 排除既有个性化资料和穿戴数据，工具只保留获准的 T12。仍遵守场景时限等可执行条件 | 默认单轮 |
| 这段对话都别使用偏好 | 在会话后续请求中继续排除偏好 | 本人明确恢复或会话结束 |
| 昨晚手环没戴好，睡眠数据不准 | 暂停采用对应日期的睡眠数据，不自动停用步数等无关指标 | 依据会话历史或摘要继续排除该范围 |
| 现在可以恢复使用睡眠记录？ | 疑问句不解除限制 | 需要明确表达，例如“我确认睡眠记录准确，恢复使用睡眠数据” |

### 数据处理和联调边界

- **来源控制**　受限资料先从请求的工作副本移除，再进行分类、工具规划、排序、改写和解释。当前消息仍会用于理解用户要求。为避免旧文案复述被拒绝的资料，有限制时不把旧的自由文本历史和摘要传给分类或回复模型，也不用于历史偏好打分。这会减少普通续聊可用的上下文。若未禁止引用对话历史，仍可在本地定位用户追问的上一张活动卡。
- **工具控制**　T03 无法按指标查询，当天有停用指标时跳过整体查询。T04 的趋势范围与被纠正日期重叠时跳过对应指标。T04 比较和 T05 基线可能包含前 30 天的数据，重叠时不使用该比较，允许单独使用其他日期的有效读数。公共模板仍须满足任务和工具授权。
- **跨轮依据**　AI 逐条检查调用方提供的同一会话 `history` 中的用户发言，先处理限制再裁剪模型历史。助手发言不能恢复使用。若摘要区间包含仍有效的限制，`/chat/summary` 在本地返回仅含限制范围的摘要，不把该区间的原文或读数交给模型。请原样回填 `summary` 和其后的 `history`。旧版自然语言摘要只能补充识别到的限制。
- **定位精度**　日期按 `context.now` 的当地偏移理解，昨晚睡眠按醒来日归属。历史消息没有逐条时间戳，无法保证跨午夜后仍能准确还原相对日期。显式 ISO 日期更可靠。没有稳定记录 ID 时按指标和日期处理，同日同指标无法区分时一并停用。常见中文表达由本地规则识别，转述和隐含说法可能需要用户澄清。
- **会话边界**　AI 不按用户或任务 ID 缓存限制。独立推荐接口只接收本次 `filters.description` 与 `context`，不能自行读取之前的聊天。新会话、未传回历史和摘要的请求、永久撤权和原始记录删除，仍由业务端管理。

在 `ai/` 下执行以下命令可离线检查模型实际收到的上下文、工具调用、反馈来源、推荐排序、纠正与恢复。

```powershell
uv run --locked python -m pytest -q tests/test_usage.py
```

## 第 14 项　多轮推荐约束继承与实时场景融合

聊天和独立推荐共用[筛选与工具调度](anban_ai/recommendation/service.py)。API11 的聊天请求有 `history`，可以在[本地重建本次推荐条件](anban_ai/recommendation/session.py)。独立推荐请求只有 `filters`、`context` 和 `templates`，每次都按请求内容重新计算。AI 不按用户或任务编号缓存条件。

### 同一个推荐任务

| 连续的用户发言 | 当前生效的条件 |
| --- | --- |
| 我只有 5 分钟，别推荐室外活动 | 最多 5 分钟，模板须能确认在室内执行 |
| 没带耳机，换一批 | 保留时间和室内要求，排除需要耳机的活动 |
| 再来一个 | 继续沿用三个条件，最多一张卡 |
| 地点不限，推荐一个散步活动 | 解除地点要求，仍限 5 分钟且不用耳机 |
| 现在只有 3 分钟了，换一批 | 时间更新为 3 分钟，仍不用耳机 |
| 只想聊聊 | 停止推荐，之后的新任务重新提取条件 |

- 最多检查最近 24 条消息，只从连续任务里的用户原话提取时间、地点、社交方式、强度、材料和明确拒绝。改口只更新对应条件。解释追问可以连接前后的推荐，解释旧卡时不套用现在的场景。时间范围有歧义时继续追问。
- 遵循第 13 项的信息使用限制。拒用历史聊天或要求只按本轮描述时，不继承历史条件。单独拒用历史偏好时仍遵守本任务的硬约束。助手发言、系统发言和自由文本摘要不能补充或解除限制。
- 换话题或重新开始会截断旧任务。历史缺失或已经压缩成摘要时，AI 无法可靠还原此前的限制。API11 的 `Turn` 没有时间戳，用户给出的分钟数按时长上限理解，无法从中扣减轮次间的实际耗时。识别依赖中文规则，间接转述和复杂否定仍可能误判。

### 场景与工具顺序

1. 按 `context.now` 计算场景截止前剩余的整分钟数，取用户限时和各有效场景时限中的最小值。上课、考试、剩余不足一分钟时暂停即时推荐。自习沿用安静活动筛选。免打扰本身允许用户主动请求活动。
2. 工具已配置、用户允许且任务授权包含 T10 时，先查一次 `get_current_scene`，同轮免打扰查询共用结果。T10 可以替换已过期的快照，不能放宽仍有效的限制。随后按需取 T12 模板、其他查询、偏好及反馈，共享每轮最多三次调用。请求自带模板同样接受场景复核。
3. 未启用 T10 时使用请求场景。已安排的 T10 未发现、失败或返回过期场景时，聊天先确认可用时间或场景，独立推荐返回空数组。撤权和任务过期按原鉴权错误终止。已有连续推荐任务但没有合格模板时，聊天询问要调整什么条件，不自动放宽限制。

在 `ai/` 目录执行以下命令可用模拟 API12 和模型重放跨轮、撤权、时限及 SSE 用例。

```powershell
uv run --locked python -m pytest -q tests/test_recommendations.py -k "continue or live_scene"
```

## 可选的 API12 连接

默认两个配置项均为空，意图识别和对话可以独立运行。需要联调时，在本机 `.env` 同时设置以下两项并重启。地址填写后端 HTTPS 根地址，客户端会追加 `/internal/v1/tools`。凭证填写后端单独签发给 AI 服务的出站 JWT，不带 `Bearer` 前缀。凭证更新后重启服务。能力声明反映本机配置，具体调用还需当次任务授权及后端在线。

```dotenv
AI_TOOLS_BASE_URL=
AI_TOOLS_SERVICE_TOKEN=
```

在 `ai/` 运行离线验收，模拟模型和 API12，不需要真实凭证。

```powershell
uv run --locked python -m pytest -q tests/test_state.py tests/test_intent.py tests/test_dispatch.py tests/test_chat.py
```

## 模型适配层

启动时 FastAPI 为选中的供应商创建共享 HTTP 连接池，关闭时释放。业务层通过 `app.state.llm` 取得客户端，默认关闭时该值为 `None`。对话使用 `stream`，历史摘要使用 `generate_structured`。

### 本机模拟验证

在 `ai/` 执行以下命令。它通过内存中的 HTTPX 模拟服务运行普通生成、上游 SSE 和结构化生成，全程使用虚构输入。每种调用输出一行 JSON，包含请求编号、供应商、模型、结束原因、耗时和用量。成功退出码为 0。

```powershell
uv run --locked python -m anban_ai.llm.probe --mock
```

### 配置和切换供应商

1. 首次使用时将 [供应商模板](config/providers.example.yaml) 复制到 `config/providers.yaml`。已有本地配置时直接编辑。填写供应商的 HTTPS API 根地址和实际模型名称，适配器自动在根地址后追加 `/chat/completions`，保留已有的版本路径。
2. 在已有 `.env` 中设置以下变量，保留原有两条服务密钥。也可以通过进程环境变量覆盖。YAML 的 `api_key_env` 指向独立密钥变量，只有当前选中项需要提供密钥。两个本地文件都由 Git 忽略。
3. 切换时更改 `AI_LLM_PROVIDER` 为 YAML 中的配置名，例如 `custom`，再重启服务。启动时检查配置，发起自测时验证供应商是否接受凭证。调用失败时仍使用当前供应商。

```dotenv
AI_LLM_ENABLED=true
AI_LLM_PROVIDER=openai
AI_LLM_CONFIG=config/providers.yaml
OPENAI_API_KEY=
CUSTOM_API_KEY=
```

| 供应商选项 | 作用 |
| --- | --- |
| `structured_mode` | `json_schema` 提交严格结构，`json_object` 请求 JSON 对象并在提示中给出结构，`prompt` 仅在提示中提供结构。默认 `json_object` |
| `token_parameter` | 将调用方的 `max_tokens` 映射为 `max_completion_tokens`（默认）或 `max_tokens` |
| `supports_temperature` | 默认允许传入温度。设为 `false` 时省略此项 |
| `stream_usage` | 默认关闭。设为 `true` 时请求供应商在流末返回用量 |
| `timeout_seconds`、`max_retries` | 一次调用共享 60 秒总预算和最多 2 次网络重试，可按供应商缩短时限或减少重试 |

### 真实服务验证

以下命令会对当前配置的云端模型发起真实请求，使用固定测试内容。可按模式单独运行。退出码 1 表示模型调用失败，2 表示配置或请求参数错误。

```powershell
uv run --locked python -m anban_ai.llm.probe --live --mode text
uv run --locked python -m anban_ai.llm.probe --live --mode stream
uv run --locked python -m anban_ai.llm.probe --live --mode structured
```

### 业务代码调用示例

```python
from contextlib import aclosing

from anban_ai.llm.client import LLMClient


async def example(llm: LLMClient):
    messages = [{"role": "user", "content": "课间只有五分钟，可以做什么？"}]
    text = await llm.generate(messages, max_tokens=256)
    async with aclosing(llm.stream(messages)) as events:
        async for event in events:
            if event.metadata is not None:
                break
            # 在这里消费 event.delta
    decision = await llm.generate_structured(
        [{"role": "user", "content": "正在上课，请判断是否发送关怀。"}],
        {"$ref": "#/components/schemas/CareDecision"},
    )
    return text.data, decision.data
```

- 消息角色支持 `system`、`user`、`assistant`。普通和结构化结果均提供 `.data` 和 `.metadata`。用量取供应商提供的数值，缺失时为 `None`。若发生修正，只汇总两次响应都提供的计数。
- 流式调用按顺序产生文本增量。收到正常结束原因和 `[DONE]` 后，客户端释放上游连接并产出一次终态元数据。提前退出使用 `aclosing`，主动取消会继续传递 `CancelledError`。首个文本增量发出后，流中断直接报告错误。
- 结构化结果使用完整的原始 JSON Schema 本地校验，支持内联结构、局部 `$defs` 和 API11 组件引用。顶层数组和标量在传输时包装为 `{"result": ...}`，解析后还原。严格模式要求固定字段，开放字段的 `Card`、`Block`、`Capabilities` 请选用其他模式。格式或字段错误最多修正一次，拒绝与截断直接报告。
- 429 和临时服务错误优先遵守 `Retry-After`，其他瞬时故障按退避策略处理。超时映射为 504/20004，其余模型调用错误映射为 503/20001。用 `ModelError.kind` 区分 `authentication`、`request`、`rate_limit`、`refusal`、`truncated`、`invalid_output` 等原因。日志仅记录调用元数据与结果类别。

协议参考 [Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)、[Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs) 和 [Streaming](https://developers.openai.com/api/docs/guides/streaming-responses)。

## 自动验证

在 `ai/` 执行。测试使用本地虚构授权、仓库样例与模拟工具响应，独立于业务后端、数据库及模型服务。

```powershell
uv run --locked python -m pytest -q
uv run --locked ruff check .
uv run --locked ruff format --check .
```

测试覆盖 API11 的 15 个操作、API12 的三个 HTTP 操作，以及模型配置切换、请求参数、流式取消、结构校验、格式修正、超时、重试及脱敏。真实供应商通过上面的独立命令验证。
