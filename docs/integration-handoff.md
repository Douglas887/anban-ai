# 安伴三端联调与功能收尾清单

> **本轮开发交接**　分支 `lmk/integration`，基于 `d830585` 的本地改动。最新功能接线、配置与未完成事项见[三端联调进展](integration-progress.md)。下方表格、故障复现和统计均为改动前的基线，供追溯使用。后续验收由团队负责。

**基线日期 2026-12-25　｜　适用团队 Android、业务后端、AI、部署与验收**

> 团队已确定以当前工作区继续开发。已有真实模型和数据库证据支持「文字聊天 → 五分钟活动卡 → 接受活动」及独立推荐请求。尚无 Live 真机全程验收记录。优先交付一台手机上能重复演示的流程，再逐项接入个人数据、图片和写入确认。

[基线与启动](#baseline) · [三端现状](#flows) · [API11](#api11) · [API12](#api12) · [派工清单](#work) · [验收用例](#accept) · [测试记录](#evidence)

| 核对对象 | 结果 | 如何理解 |
|---|---|---|
| App API01–10 | 132 个契约操作，后端 132 个方法和路径匹配。Android 定义 130 个，125 个有业务代码引用 | 静态比对不覆盖请求体、返回字段、鉴权或 UI 操作 |
| API11 后端调用 AI | 15 个操作中接入 5 个，8 个功能端点未接，2 个扩展任务端点预留 | 已接的是 3 个服务发现、聊天和活动推荐。10 个业务 POST 中接入 2 个 |
| API12 AI 调用后端 | 3 个 HTTP 入口，22 个工具。15 个查询中只有 T12 有普通聊天自动授权路径，另 14 个未自动授权。7 个预览均未接通真实聊天 | 工具发现按当前任务过滤。只查到 T12 可以是正确结果 |
| 消息块 | 当前 AI 声明 `text` 和 `activity_card` 两种 | App 能画出其他卡片，不代表真实聊天会发出它们 |
| 本机与手机 | 本机启动和鉴权复核通过。公网 HTTPS 未得到 HTTP 响应，ADB 无设备 | 尚不能给出“手机端全部可用”的结论 |

本清单沿用[产品目标](product.md)、[业务流程](business-flow.md)和[消息块契约](api/message-blocks.md)。以下 P0/P1/P2 是建议收尾顺序。不同表格按入口、工具、工作包分别统计，不合计为完成率。

<a id="baseline"></a>

## 1. 先拿到相同代码，再启动服务

### 基线交接

- 工作区位于 `lmk/integration`，HEAD 为 `14e04560c3319b0881dd4310f0f704bf5debb1f0`。核查时远端同名分支指向该提交，远端 `dev` 为 `b0efaf1`，落后 5 个提交。
- **当前基线另含 16 个已跟踪文件的本地修改和 5 个新增源码或测试文件。** 单独拉取上述任一远程分支都会缺少真实 AI 自动启动、回调签发和独立推荐等改动。由集成人员先将这 21 个文件作为一组交付，记录新提交号。合并前不要用旧分支覆盖本机改动。
- 5 个新文件为 [AI 本机入口](../ai/anban_ai/local.py)、[回调鉴权测试](../ai/tests/test_tool_auth.py)、[推荐适配器](../backend/src/ai/activity.ts)、[启动管理](../backend/src/ai/local.ts)、[后端联调单测](../backend/test/ai-local.test.ts)。还要保留两侧鉴权、主入口、测试夹具、环境示例和说明的改动。
- 核对指纹覆盖 `ai/`、`backend/`、`android/`、`docs/api/` 下已跟踪和未忽略的新增文件。296 个文件，SHA-256 为 `07121354659c22d69a1104caa46af72b09d07672f951ed686e6fde70afd344e9`。不含本报告、真实环境文件和构建缓存。源码一致仍需各机配置模型和数据库。

<details>
<summary>从仓库根目录复算指纹（PowerShell，已安装 AI 虚拟环境）</summary>

```powershell
@'
import hashlib, pathlib, subprocess
raw = subprocess.check_output(["git","ls-files","-co","--exclude-standard","-z","--","ai","backend","android","docs/api"])
paths = sorted(set(raw.rstrip(b"\0").split(b"\0")))
digest = hashlib.sha256()
for name in paths:
    data = pathlib.Path(name.decode()).read_bytes().replace(b"\r\n", b"\n")
    digest.update(name + b"\0" + hashlib.sha256(data).digest())
print(len(paths), digest.hexdigest())
'@ | .\ai\.venv\Scripts\python.exe -
```

</details>

### 启动顺序

1. 依据 [AI 配置](../ai/README.md)完成 `uv sync --locked`，配置 `ai/.env` 和本地供应商文件，确认真实模型开关与密钥有效。本机使用 Qwen4-Max。密钥不放进 App、提交记录或测试截图。
2. 依据 [后端配置](../backend/README.md#本机随后端启动)准备 MySQL、Redis 和 `backend/.env`。首次安装依赖、生成 Prisma 客户端，核对目标是联调库后再应用迁移。本机 MySQL 3307、Redis 6380，已应用 11 份迁移，有 4 条启用模板。其他环境单独核对。
3. 本机打开 `AI_SERVICE_ENABLED`、`AI_LOCAL_AUTOSTART`、`AI_ALLOW_LOOPBACK_HTTP`、`AI_TOOLS_ENABLED`、`AI_CHAT_ACTIVITY_TEMPLATES_ENABLED`，地址 `AI_SERVICE_URL=http://127.0.0.1:8100`。后端服务、任务、工具回调签名分别用独立密钥，与 App 登录密钥分离。自动启动会注入回调配置，每个需要工具的任务重新签发短期凭证。
4. 在 `backend/` 运行 `npm run start:dev`，或先 `npm run build` 再 `npm start`。等待 `Local AI ready` 和 Nest 启动成功。不要另起一个占用 8100 的 AI 进程。只做服务发现不能证明模型有额度，继续执行验收 V01–V03。
5. 手机使用 [Live 构建](../android/README.md)和可达的 HTTPS 业务源站。`anbanApi` 只填源站，不拼 `/api/v1`，不填 AI 地址。现场无公网时见下方本机方案。`demoDebug` 会用本地演示数据，不作为真实联调证据。

```powershell
# 在 android/ 下，先确认测试域名已能从手机访问
.\gradlew.bat :app:installLiveDebug "-PanbanApi=https://api.anbanhealth.top"
```

**现场备用方案**　[现有本机 TLS 代理](../android/tools/loopback-proxy.cjs)监听 18443，固定转发至 18301。单独启动该方案时让后端 `PORT=18301`，不要沿用 3000。按代理所读相对路径准备本机 localhost 证书和私钥，用 `adb reverse tcp:18443 tcp:18443`，LiveDebug 设置 `-PanbanApi=https://localhost:18443` 和 `-PanbanLoopbackTls=<含 res 的证书目录>`。仅供调试，仍需真机验证。文件上传及访问还要核对 `PUBLIC_API_URL` 对调用方可达，手机和 AI 进程的 localhost 指向不同环境。

<a id="flows"></a>

## 2. 从用户操作看哪些能用

“本机通过”表示已有该段真实运行记录。“部分”表示已有入口或局部验证。“阻塞”表示当前装配或协议存在明确断点。“待验”表示证据不足。默认都未做本轮真机验收。

| 功能与用户入口 | 状态 | 已有能力、限制及下一步 |
|---|---|---|
| 注册、登录、初始化、资料与兴趣 | 部分 | 本机测试账号能注册、建会话。真机补测跳过引导、保存后重登、换机后旧凭证失效。见 V01 |
| 主陪伴与主题聊天 | 本机通过 | 真实 Qwen 回复、多轮历史、SSE、终态已验证。重连、前后台与取消需要手机复测。见 V02 |
| 情绪陪伴、自述校准、跨轮约束 | 部分 | AI 已有策略，可用当轮自述和近期文本。倾听不发卡、纠正后不沿用旧限制需验收，不能据此认定有设备数据 |
| 聊天推荐 → 行动 → 回顾 | 本机通过 | 已有真实 T12、可接受推荐 ID、Android 网络客户端计时与反馈记录。300 秒准确计时另由受控时钟测得。见 V03 |
| 探索页推荐、收藏、历史 | 部分 | [Explore.kt](../android/feature/explore/src/main/kotlin/com/anban/explore/Explore.kt) 主按钮与刷新仅传分钟数。活动库和有详情的收藏点“按这个主题推荐”才传标题。暂无自由描述输入。见 V04 |
| 推荐解释和个性化 | 部分 | 独立入口可读已存兴趣，聊天仅自动查公共模板，另接收有效记忆。两路均用库内步骤落库，模型改写步骤不会原样呈现。独立入口按后端兴趣规则重算方向，需核对理由与方向一致 |
| 手工健康记录、趋势 | 待验 | App 与后端有手工记录、展示入口，须验证新增、修正、删除与趋势联动。普通聊天未获这些查询权限 |
| 华为授权、手环同步与状态推荐 | 阻塞 | 本机华为开关关闭，后端同步驱动未注入。即使 OAuth 成功也无法完成真实读取入库。见 R06 |
| 手工课表、日程、空闲时间 | 部分 | 有页面和后端计算逻辑。需验收调停课、重复事件、冲突、免打扰，AI 聊天不会自动取得真实空档 |
| 聊天增删改日程、修改资料或关怀 | 阻塞 | 缺 AI 预览调度、授权与卡片声明，App 确认字段还存在冲突。见 R07、R08 |
| 图片聊天、头像、图文打卡、课表截图 | 阻塞 | 共用本地上传协议不一致。即使上传成功，图片聊天和课表识别还各缺模型及后端适配。见 R04、R09 |
| 反馈保存、偏好学习、候选记忆 | 部分 | 评分和反馈可落库。自动分析、候选提取、冲突检查与后续个性化未联通。保存反馈不等于完成学习 |
| 长期记忆、删除与撤权 | 部分 | 有效记忆已随聊天传入。历史过滤有时钟偏差风险，删除后的隔离须优先修复。见 R03 |
| 成长统计、兴趣发现、AI 回顾 | 部分 | 完成统计已验证，T13–T15 未给普通聊天授权，不能将页面统计视为 AI 已能查个人历史 |
| 主动关怀、站内通知、手机推送 | 阻塞 | 通知列表和设置有入口，缺真实触发源、AI 关怀适配器、推送渠道和设备绑定流程。见 R11、R12 |

### App 接口数量核对

按 [App OpenAPI](api/openapi-app.yaml) 的方法和路径，对照 Nest 控制器以及 [Android Op 枚举](../android/core/network/src/main/kotlin/com/anban/network/Op.kt)。引用数按 `src/main`、`src/live` 的 Kotlin 生产代码检索，排除枚举定义和测试替身。引用只能证明有调用位置。

| 模块 | 契约 / 后端 | Android 枚举 | 有引用 | 特别说明 |
|---|---:|---:|---:|---|
| API01 认证 | 7 | 7 | 7 | 验证刷新、单设备失效 |
| API02 资料 | 12 | 12 | 9 | 资料、兴趣、目标三个单项 GET 未直接使用，页面用 overview 聚合，核对字段即可 |
| API03 华为 | 10 | 9 | 9 | OAuth callback 属于服务端 |
| API04 健康 | 15 | 15 | 15 | 接口存在不代表有真实数据 |
| API05 课表日程 | 18 | 18 | 18 | 识别入口缺提供者 |
| API06 聊天文件 | 24 | 23 | 23 | 文件内容由访问 URL 加载，未单列 Op。上传另有协议问题 |
| API07 记忆 | 10 | 10 | 10 | 候选来源待接 |
| API08 探索行动 | 20 | 20 | 20 | 需区分本地筛选与 AI 推荐 |
| API09 反馈 | 6 | 6 | 6 | 保存与 AI 分析分别验收 |
| API10 通知 | 10 | 10 | 8 | `postPushDevices`、`deletePushDevicesId` 缺生产调用 |
| **合计** | **132** | **130** | **125** | 其中两项按设计间接处理，三项由聚合接口覆盖待核对，两项推送需补接 |

<a id="api11"></a>

## 3. API11 逐项核对

统一前缀 `/internal/v1`。对照 [OpenAPI](api/openapi-ai-service.yaml)、[FastAPI 路由](../ai/anban_ai/main.py)、[后端服务装配](../backend/src/main.ts)。AI 端存在处理函数或声明能力，并不能证明后端已接入。

| 方法和路径 | 当前调用状态 | 交接事项 |
|---|---|---|
| GET `/health` | 已接 | `ready` 反映模型配置已加载，还要另测实际推理 |
| GET `/version` | 已接 | 核验协议主版本 |
| GET `/capabilities` | 已接 | 按实际声明开放消息块和工具 |
| POST `/chat` | 已接文字及活动卡 | [桥接](../backend/src/ai/chat.ts)发送历史、时区、工具清单、有效记忆。未直接附上完整健康、场景、偏好或摘要。图片被拒绝 |
| POST `/activities/recommend` | 已接自然语言描述 | [独立适配器](../backend/src/ai/activity.ts)传筛过的模板及条件，`tools=[]`，最多 3 项。重验唯一模板后落库 |
| POST `/chat/summary` | 未接 | 后端近期最多取 15 条用户提问、组装最多 30 条历史。长会话缺摘要生成、版本管理和删除失效 |
| POST `/memory/extract` | 未接 | 仅提取候选，附来源消息和版本，用户确认前不得成为长期记忆 |
| POST `/memory/conflicts` | 未接 | 接入获准记忆对比，合并、保留、拒绝均由用户决定 |
| POST `/feedback/analyze` | 未接 | 后端有分析方法，缺提供者与调用触发点，需对照两侧分析结构 |
| POST `/schedules/parse` | 未接 | 有解析逻辑，未把聊天意图接到澄清、冲突和预览 |
| POST `/timetable/recognize` | 未接且能力关闭 | 本机 `timetable_recognition=false`，后端无识别提供者，需处理 202 草稿和用户校对 |
| POST `/care/evaluate` | 未接 | 缺触发来源及 CareProvider，`send=false` 时停止 |
| POST `/care/generate` | 未接 | 仅对允许发送的判断生成，投递前须复核 |
| POST `/tasks` | 预留 | 有效鉴权及合法请求下，未注册类型返回 422 / 20003 |
| GET `/tasks/{id}` | 预留 | 合法同任务查询当前返回 404 / 90006。没有已约定扩展场景时不阻塞主流程 |

**消息块分工**　契约列出 8 种。文字和活动卡有实测证据。`schedule_card`、`profile_card`、`memory_card` 有后端预览及 App 确认框架，缺 AI 调度。`health_card`、`feedback_card` 未打通真实生成与可信数据映射，反馈卡没有可执行的确认分支。`suggested_actions` 在 App 可跳转探索或日程，真实 AI 未声明，桥接也未传递该类动作数据。先按能力协商，避免只改声明导致流被拒绝。

<a id="api12"></a>

## 4. API12 工具清单与授权断点

三个入口为 `GET /internal/v1/tools`、`GET /internal/v1/tools/{name}`、`POST /internal/v1/tools/invoke`。对应[注册表](../backend/src/tools/registry.ts)、[授权服务](../backend/src/tools/service.ts)、[工具查询](../backend/src/tools/queries.ts)、[工具预览](../backend/src/tools/previews.ts)、[AI 调度](../ai/anban_ai/dispatch.py)。

普通聊天由后端登记任务范围，再与 AI 能力及工具发现结果取交集。当前只在开关开启且没有已有授权时自动登记 T12，**其余 21 项没有普通聊天自动授权路径**。AI 每轮只读调度最多 3 次。新增功能必须按任务和授权取最小范围，不应把 22 个工具一次加进默认清单。

| 工具 | 当前 AI 侧用途 | 还缺什么或如何验收 |
|---|---|---|
| T01 `get_user_profile` | 未见主动查询 | 按需设计资料读取，敏感字段不透传 |
| T02 `get_user_preferences` | 有推荐查询 | 为聊天授权，改兴趣后新会话排序改变。独立推荐已可直读兴趣 |
| T03 `get_health_overview` | 状态、推荐、关怀 | 日期、指标、数据来源和有效授权，区分无数据与未授权 |
| T04 `get_health_trends` | 趋势比较 | 日期、指标、涉及基线的历史窗口，原始明细独立授权 |
| T05 `get_health_baselines` | 与个人基线比较 | 后端要求前 30 个自然日覆盖。AI 调度对该工具仅预检 7 天，统一边界并测试 7、29、30 天 |
| T06 `get_manual_records` | 未见主动查询 | 补本人补录查询、日期及明细授权，避免与设备读数重复计算 |
| T07 `get_timetable` | 未见直接课表查询 | 直接查课表需学期 ID、时段和明细授权。只需空档时优先 T09 |
| T08 `get_personal_events` | [日程解析](../ai/anban_ai/schedules.py)内有调用 | 接解析入口，限制时段与明细，重名或多条命中要澄清 |
| T09 `get_free_time` | 空档查询 | 授权指定日期，验证最小时长、调课与跨日 |
| T10 `get_current_scene` | 场景、推荐、关怀 | 受控授权，验证上课、免打扰、过期场景重新读取 |
| T11 `get_user_memories` | [记忆冲突](../ai/anban_ai/memory.py)内有调用 | 限定记忆 ID 和有效范围。聊天已直接带有效记忆，两条路径分测 |
| T12 `get_activity_templates` | **已跑通** | 开关开启，聊天首批最多取 20 条，核对工具成功、活动 ID 及接受。无模板降级文本 |
| T13 `get_activity_history` | 行动回顾 | 日期与明细范围，按创建日期查询，不能冒充该期间完成数量 |
| T14 `get_feedback_history` | 反馈回顾与排序 | 日期、明细、总开关和逐条授权同时满足。不得仅凭 ID 猜测喜好 |
| T15 `get_growth_overview` | 成长统计 | 授权后和 App 成长页比对完成数、时长，禁止重复统计 |
| T16 `preview_create_event` | 未调度 | 创建日程，先显示起止、提醒和冲突 |
| T17 `preview_update_event` | 未调度 | 校验事件版本及单次或重复范围 |
| T18 `preview_delete_event` | 未调度 | 展示删除对象和范围，取消后记录保留 |
| T19 `preview_profile_update` | 未调度 | 资料、兴趣和目标逐项选择，排除只读元数据 |
| T20 `preview_memory_update` | 未调度 | 新增、变更、合并或有效期提议，逐条本人确认 |
| T21 `preview_activity_schedule` | 未调度 | 校验推荐归属、行动与日程冲突。和 App 手动排期分测 |
| T22 `preview_care_settings` | 未调度 | 关怀开关、限频和静默起止成对确认 |

**接线时容易遗漏的两点**

1. [授权登记](../backend/src/tools/service.ts)依赖实际运行中的聊天任务、尝试号、会话和租约。独立推荐的临时任务 ID 没有聊天任务记录。日程、记忆和关怀等非聊天请求若需查工具，应由后端提供已授权上下文，或先定义对应的任务登记、撤权和版本校验方式。只给 JWT 添加工具名不能生效。
2. [预览卡](../backend/src/tools/cards.ts)由 SQL 中同任务的有效预览重建。模型只给预览引用，后端生成 `action_id` 与版本。App 点击后走 `POST /api/v1/message-actions/{id}/confirm` 或 `/reject`。确认前业务表不能变化，模型不能自行确认。预览过期、改版、撤权及非本人请求均应拒绝。

<a id="work"></a>

## 5. 派工与依赖

建议开 14 个工作包，P0 共 6 个，P1 共 6 个，P2 共 2 个。首列作为任务号，牵头角色负责召集联调并提交验收证据。P0 先保住真人操作、用户数据和演示主线。R06 涉及外部授权，应立即并行启动。

| 编号 | 牵头 / 协作 | 修复位置及要交付的结果 | 前置 / 验收 |
|---|---|---|---|
| R01 P0 | 集成人员 / 三端 | 交付当前基线，另一台电脑从干净目录启动。确认 11 个迁移、活动目录、自动启动和双向鉴权 | 无，V01 |
| R02 P0 | 部署 / App、后端 | 确认 HTTPS 源站、证书链、443、反向代理至本机 3000、SSE 不缓冲、文件外部地址。公网仅暴露业务接口，AI 和工具保留内部访问 | R01，V01–V03 |
| R03 P0 | 后端 / AI | 修复删除、撤权和历史过滤的时钟偏差，覆盖历史、缓存摘要、处理中任务及跨会话。先保留失败用例 | 可并行，V05 |
| R04 P0 | App / 后端 | 按 prepare 返回的上传地址、方法、请求头和字节流修正本地上传，验证访问地址及过期行为 | R01，V06 |
| R05 P0 | 后端 / AI、App | 建立最小任务授权策略，先接 T02、T09、T10、T12。提供授权与拒绝样本，调整后端任务登记和 AI 调度顺序，维护每轮预算 | R01，V07 |
| R06 P0 | 后端 / App、AI | 核实华为权限与回调，注入同步驱动，验证读数入库、时间、来源、撤权清理。再接 T03–T05，按需接 T06 | 授权可先办，数据联调依赖 R05，V08 |
| R07 P1 | 后端 / AI、App | 连接日程解析、工具预览、冲突复核和用户确认。先做 T16，再做 T17、T18、T21。查询按需用 T07、T08、T09 | R05、R08，V09 |
| R08 P1 | AI / 后端、App | 让 AI 在授权内生成真实预览引用；新增能力声明与卡片验证。App 只允许选择业务字段，处理过期、冲突、拒绝。覆盖 T19、T20、T22 | R05，V09 |
| R09 P1 | AI / 后端、App | 分别接普通聊天视觉模型和课表识别器，校验图片来源、数量、有效期，识别草稿经校对再写入 | R04，V06 |
| R10 P1 | 后端 / AI、App | 反馈保存后按授权触发分析；把对话和反馈候选送入确认、冲突与撤回流程。按需要授权 T11、T13–T15，AI 回顾与统计对齐 | R03、R05，V10 |
| R11 P1 | 后端 / AI | 注册关怀来源，连接评估和生成。任务排队、投递前分别检查课表、免打扰、限频、去重、来源有效性 | R05，V11 |
| R12 P1 | App / 后端 | 接推送通道和设备令牌注册、刷新、解绑。验证站内消息与系统通知一致，拒绝通知权限可继续使用 | 可并行，最终依赖 R11，V11 |
| R13 P2 | AI / 后端 | 接长会话摘要、跨轮纠正和摘要失效，按场景补 T01、健康卡、反馈卡与受控跳转 | R03、R05，V02、V05 |
| R14 P2 | App / 后端、AI | 明确探索页两个入口及刷新语义。若需自由输入，增加描述框并保留本轮条件。核对事实依据、活动方向、步骤与推荐理由 | R01，V04 |

### 需要优先对照的代码

**R03　记忆删除隔离，已复现。** [失败用例第 19 行](../backend/test/integration/memory-generation.integration.test.ts)删除关联记忆后发送新问题，下一轮 `history` 仍包含 `old-private-prompt`。本轮使用隔离库和虚构消息。之前对照实验中，正常时钟能排除旧消息，应用时钟慢 8 秒时复现。没有据此认定线上用户已经受到影响。

[记忆服务](../backend/src/memory/service.ts)用应用时钟记删除边界，[消息创建](../backend/src/chat/service.ts)依赖数据库生成时间，[历史组装](../backend/src/chat/generation.ts)比较 `created_at > cutoff`。核对数据库时间、应用时间和测试冻结时钟。建议统一时间来源或采用可比较的版本边界。禁止靠增加等待、删除断言或清空所有未来历史使测试变绿。

**R04、R09　上传、展示和 AI 读取是三个检查点。** [Android 网络层](../android/core/network/src/main/kotlin/com/anban/network/Backend.kt)的 local 分支组装 multipart，忽略签名地址；[文件服务](../backend/src/files/service.ts)返回 `upload_url`，包含 `file_id` 和 `upload_token`，[上传控制器](../backend/src/files/controller.ts)读取原始 `application/octet-stream`。按受信地址和返回头上传，再 complete 和 access。[图片展示](../android/core/designsystem/src/main/kotlin/com/anban/designsystem/Load.kt)远程地址要求 HTTPS。聊天桥接 `images=false`，[课表导入](../backend/src/calendar/imports.ts)缺少 recognizer，两处均可返回 503 / 20001。要同时核对 AI 的模型名和图片主机白名单。

**R05、R06　数据可见范围。** [华为服务](../backend/src/huawei/service.ts)缺驱动时同步返回 503 / 12003。对照 [AI 调度](../ai/anban_ai/dispatch.py)与 [后端查询](../backend/src/tools/queries.ts)的日期、明细、指标、授权代次和时区。独立推荐目前固定 `Asia/Shanghai`，聊天使用用户时区。日期边界要分别测。工具不可用时保留自述建议，不得声称读到了个人记录。

**R08　预览字段冲突，静态可定位。** [Chat.kt](../android/feature/chat/src/main/kotlin/com/anban/chat/Chat.kt)约 596–639 行把 `fields.keys` 全选并发送 `selected_fields`，包含后端附加的 `_preview`。后端 `selection()` 只接受原变更键，直接确认可能报 422 / 20003。把冲突及过期时间独立只读展示，选择框与提交体均排除元数据。取消、已失效和版本冲突时禁用旧卡，提示重新生成。当前普通聊天不能自然产生这些卡，先用受控预览样本复现，再验真实 AI。

**R10–R12　入口与执行分开验收。** [反馈服务](../backend/src/feedback/service.ts)有 `analyze` 和版本守卫，主入口未注入分析器。独立推荐不会发送原始反馈，反馈保存后不能直接宣称下次排序已学习。[主动关怀](../backend/src/notifications/care.ts)缺真实评估与生成提供者，[推送服务](../backend/src/notifications/push.ts)通道映射为空。[通知页面](../android/feature/notification/src/main/kotlin/com/anban/notification/Notices.kt)设置系统通知权限及用户开关，还需补设备注册与退出解绑。

<a id="accept"></a>

## 6. 联调验收脚本

每项记录提交号、环境、App 构建类型、设备系统、操作时间、脱敏请求 ID 或任务 ID、期望与实际结果。成功和拒绝路径都要有证据。不要贴密钥、完整签名 URL、真实健康数据或私人聊天。优先用两个虚构账号 A、B。

| 编号 | 操作 | 通过条件 |
|---|---|---|
| V01 启动与身份 | 启动后端。外网和手机分别访问业务接口。A 注册，切换设备，尝试用旧凭证请求。另测缺授权、错任务和过期授权 | 未登录请求业务接口收到应用层 401，错误工具任务收到 403。登录后可建立会话，旧会话失效，跨账号不可读。TLS 握手失败不计为鉴权拒绝 |
| V02 文字与陪伴 | 新会话告知虚构昵称，下一轮询问；再说“只想聊聊，先不给建议”。流中断网恢复，另发一轮并取消 | 正确引用历史，倾听场景不发活动卡。增量与最终文本一致，事件序号递增、只有一个终态，不重复出消息，取消后不追加结果 |
| V03 五分钟课间 | 发送“还有五分钟，想拍照”。接受、开始 120 秒、暂停 60 秒、恢复 180 秒、确认完成、评分；重放请求并用 B 尝试接受 | 工具成功后发文字及一张不超过 5 分钟的摄影卡，SSE 与持久记录 ID 相同。有效时长 300 秒，未确认不完成，统计仅增加一次、反馈一条，B 无权操作。无模板时有文本且无伪卡 |
| V04 双入口推荐 | 先只传 `available_minutes=5`，再向 `POST /api/v1/activities/recommendations` 加 `description=想拍照` 和摄影兴趣，再排除摄影。App 对照主按钮和主题入口 | 第一条走本地筛选。带描述的请求应有 AI 调用证据，最多 3 项，时长合规，摄影优先、拒绝后排除。无解返回空数组。幂等重放不重复推荐 |
| V05 删除隔离 | 写入虚构偏好并关联旧对话，删除后同会话和新会话再问。覆盖应用时钟正常、落后 8 秒、相同毫秒及流中撤权 | 在送往模型前检查上下文，旧提示、旧回答和相关摘要不再出现，新问题仍能被记住。修复后重复运行专项测试 |
| V06 图文与识别 | 测头像、打卡、普通图片、课表截图。逐步验 prepare → 上传 → complete → access → 展示 → 识别。补测过期、越权和未配置模型 | 已授权文件可读，过期与跨账号被拒。图片问答基于原图。课表先给待校对草稿，未确认不入库。能力关闭仍可手工录课 |
| V07 偏好及场景 | 同一目录设置摄影偏好与下一节课，问“下节课前能做什么”，再改时间、拒绝摄影、撤回偏好并换会话 | 查验授权记录、实际工具名及过滤结果。推荐满足剩余时间和本轮排除条件，不引用撤回项。未授权时不读，不能仅凭 AI 文字判断调用成功 |
| V08 穿戴与校准 | 测授权、首次同步、重复同步、旧数据、缺失和异常读数。自述“今天精神很好”，最后撤权 | 对比原始来源、同步时间、入库去重、展示与推荐依据。撤权后停止读数，旧任务不能继续取数据。设备不可用时明确标记未验 |
| V09 写操作 | 说“明天下午三点安排十分钟摄影”，再测试重名、冲突、拒绝、确认两次、版本变更、过期。资料卡只选一项，关怀静默时间成对选 | 无歧义才给预览，确认前不写。只变更所选字段且仅写一次。旧卡、陌生账号、撤权后拒绝。`_preview` 永不进入选择集 |
| V10 反馈与成长 | A 反馈“喜欢摄影但不想课间外出”，分别关闭和开启总开关、单条授权，接受或拒绝候选，再删除。对比下一次推荐及成长页 | 未双重允许时不使用反馈。允许时可追溯分析与候选，确认后才形成长期记忆，删除可失效。回顾数据与记录相符 |
| V11 关怀与推送 | 测允许、免打扰、上课、达到频次上限、排队后调课或暂停、退出换机、系统拒绝通知 | 不允许时不生成或不投递。允许时站内仅一次，系统通知关联同一消息，旧设备不再收到，拒绝系统通知仍可主动聊天 |

**建议的第一轮现场顺序**　V01 → V02 → V03 → V04 → V05。先保留一次完整录屏和相同任务的后端记录。其余场景逐包验收，缺权限、设备或渠道时记录“阻塞”和责任人，不以模拟样例代替。

<a id="evidence"></a>

## 7. 测试记录与交付签收

### 本轮检查结果

| 范围 | 结果 | 证据边界 |
|---|---|---|
| 远程与工作区 | 已核对远端两个分支及本地差异 | 基线指纹见第 1 节，尚未包含在远程提交中 |
| 本机服务启动 | 启动通过，鉴权发现协议 1.0，文字、流式、工具、记忆提取为 true，图像和课表识别为 false，最大图片数 0 | 临时启动后已停止。无凭证业务接口 401，工具接口 403。记忆提取能力为 true 只表示 AI 端可提供 |
| AI 全量测试 | 1,123 通过 | Python 自动化测试，不代表每项都用了真实模型 |
| 后端编译、默认测试和跨语言脚本 | 编译成功，157 通过，FastAPI 双 JWT、SSE 和拒绝路径通过 | 跨语言脚本明确使用 FakeLLM |
| 隔离 MySQL、Redis 专项回归 | **44 通过、1 失败，共 45 项**。迁移复跑无差异 | 选取 `ai`、`break`、`memory-generation`、`tools`、`tools-previews` 五个集成测试文件。仅记忆删除后历史隔离失败。课间用例启用真实 FastAPI 和模拟模型。未重新执行完整数据库套件 |
| Android | LiveDebug APK 构建通过，网络 5 项、授权 1 项通过 | 初次命中本机之前临时的 IntegrationSmokeTest 编译残留，清理 network 构建产物后复测通过。未执行设备 UI 测试 |
| 手机与公网 | 未通过上线验收 | 本机 ADB 未检测到设备。访问 `https://api.anbanhealth.top/api/v1/conversations` 遇到 TLS 握手失败，HTTP 000。不能据此确定是证书、代理、网络还是服务器配置，需换网络和设备复测 |

### 同一工作区此前的真实联调证据

- 已用真实 Qwen4-Max 和隔离业务库跑通过普通聊天、工具回调、五分钟摄影卡、接受操作。等待 121 秒后，新任务仍能取卡。独立推荐请求返回摄影、创作、音乐三条，均为五分钟。此处引用之前的记录，本轮没有再发起付费模型调用。
- Android 项目网络客户端此前在 JVM 上完成过注册至成长统计的模拟用户流程，使用临时服务与回环转发。不能替代真人操作 Live App。受控时钟计时、真实模型、真实手机是三种不同证据。
- 此前真实测试出现过一次 Windows 连接重置日志，未阻止后续取卡。V02 复测时对照流终态和后端保存结果，若出现截断或重复，保留时间及任务编号排查。

### 回归入口

以下命令从仓库根目录运行，假定已按第 1 节安装依赖。最后一条数据库命令运行完整隔离套件，耗时和项目数会多于本轮专项抽查。不要直接把集成测试指向工作库。

```powershell
Push-Location ai
uv run --locked python -m pytest -q
Pop-Location

Push-Location backend
npm run build
npm test
node scripts/test-ai-interop.mjs
Pop-Location

Push-Location android
.\gradlew.bat :app:assembleLiveDebug :core:network:testDebugUnitTest :core:testing:testDebugUnitTest "-PanbanApi=https://api.anbanhealth.top"
Pop-Location

Push-Location backend
$env:ANBAN_BREAK_INTEROP = '1'
try { npm run test:integration }
finally {
    Remove-Item Env:ANBAN_BREAK_INTEROP
    Pop-Location
}
```

如 Gradle 报已删除的临时测试类，先在 `android/` 执行 `.\gradlew.bat :core:network:clean` 后重跑。联调环境的接口、授权、消息与数据格式以 [App](api/openapi-app.yaml)、[AI](api/openapi-ai-service.yaml)、[工具](api/openapi-ai-tools.yaml)及 [SSE](api/sse-protocol.md) 契约为准。

### 每个工作包的回填模板

| 任务号 / 用例 | 负责人及复核人 | 提交号、环境、设备 | 测试数据与步骤 | 期望 / 实际 | 证据链接或脱敏 ID | 结果与遗留项 |
|---|---|---|---|---|---|---|
| R03 / V05 | 后端、AI 待认领 | 当前工作区，隔离库 | 删除关联记忆后再次发问 | 应排除旧提示，实际仍出现 | `memory-generation.integration.test.ts:19` | 失败，修复后复测 |
| R__ / V__ | 待认领 | 待填写 | 待填写 | 待填写 | 待填写 | 未测 / 阻塞 / 失败 / 通过 |

**收尾判定**　集成人员核对基线、配置和回归记录。真机验收以 Live 录屏、可追溯的后台记录和负向用例为准。对暂时缺少外部权限的能力，标明不可用入口及替代操作。只有已通过对应验收的功能才列入演示和交付范围。
