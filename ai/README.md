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
| `GET /internal/v1/capabilities` | 200，启用模型后开放 `text_chat`、`streaming` 和 `text` 消息块。同时配置 API12 后开启 `tool_calling` 并声明 `activity_card`。图片和记忆提取暂时关闭 |
| `POST /internal/v1/chat` | 双凭证，启用模型后返回 UTF-8 SSE，活动推荐可在文本块后附加活动卡 |
| `POST /internal/v1/activities/recommend` | 双凭证，启用模型后返回 0 至 3 条活动。请求自带模板时可独立运行 |
| `POST /internal/v1/chat/summary` | 双凭证，启用模型后返回单个会话区间的 `data.summary` |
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
- **纠正只在本轮生效**　命中“手环没戴好”“这条数据不准”等表达时，本轮停用整个穿戴摘要和相关工具查询，并提示模型忽略历史中的相关读数。只想倾诉时也不附带健康摘要。规则覆盖常见中文表达，不能保证识别所有转述和隐含纠正。当前接口没有逐条记录定位与持续排除机制，AI 不修改原始记录或写入长期记忆。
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
