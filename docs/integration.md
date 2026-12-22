# 三端统一联调说明

本轮建立`lmk/integration`，整合三端最新已提交代码。代码汇合与各模块验证不等于真实三端业务闭环已验收；真实华为数据读取继续关闭，不部署实际服务。

API11文字桥接在`lmk/ai-service-bridge`完成代码和隔离验证，按负责人授权交付；以下来源与三端基线结果仍指已整合版本，文字桥接的增量范围和验证单独记录在文末。

## 代码来源

| 模块 | 输入分支/提交 | 整合方式 |
| --- | --- | --- |
| 业务后端 | lmk/backend-foundation · fc500dd | 作为联调基线，保留API01–10、71模型和十份迁移 |
| AI | dev · 4df346c | 合并服务、模型适配、推荐/记忆/日程/关怀及测试 |
| Android | zhangzuoxin · 929f877 | 已包含在dev历史中，随该合并带入，不重复套用 |

`dev`原有后端停在API05，本轮没有采用它覆盖最新后端。原模块分支及main不改；联调分支保留三者的提交历史。

整合提交为`a7c92e9`，三个源提交均已验证为其祖先。三方首次切换可执行：

```powershell
git fetch origin
git switch --track origin/lmk/integration
```

已有本地联调分支时直接切换并`git pull --ff-only`；切换前保留自己的未提交改动，不使用强制覆盖。该分支用于后续联调，不替代各模块自己的开发分支。

## 本地启动与检查

先分别阅读[后端](../backend/README.md)、[AI](../ai/README.md)、[Android](../android/README.md)的环境说明。各模块凭据独立保存在本机忽略文件，不提交或互相复用密钥。

| 模块 | 目录/环境 | 基本检查 |
| --- | --- | --- |
| 业务后端 | backend；MySQL/Redis | npm test；npm run build；npm run test:integration（自动随机临时服务） |
| AI | ai；Python 3.12与uv | uv sync --locked；uv run --locked python -m pytest -q；uv run --locked ruff check .；uv run --locked ruff format --check . |
| Android | android；JDK17、Android SDK35 | Gradle网络/演示单测及assembleDemoDebug、assembleLiveDebug；本轮不连接用户手机或安装APK |

AI锁文件使用`https://pypi.org/simple`。本机若设置了其他默认索引，uv可能将源变化判为锁过期；可仅在当前PowerShell会话设置`$env:UV_DEFAULT_INDEX='https://pypi.org/simple'`再执行锁定命令。不通过升级依赖或改写lock来掩盖环境差异。

后端启动仍要求配置自己的独立安伴数据库与Redis，AI启动仍要求服务/任务凭据；Android live版仍需配置团队HTTPS后端源站。不要把三个进程启动成功理解为接口已经接通。

## 本轮兼容处理

- README合并冲突同时保留最新后端范围和队友模块入口，移除过时“App尚未实现”的状态。
- AI反馈按最新API11校验：只有class=preference可以携带候选记忆suggestion。environment/time混合表述保留真实分类，不通过重标分类或放宽契约保存记忆。
- App上传说明和示例对齐真实后端：使用prepare返回的短期upload_url与headers发送原始字节，不能用multipart或把业务JWT附到上传目标。Android源码中的旧上传分支尚待可运行回归后修复。
- Android操作枚举为130项，原132项公开契约中的华为回调仅服务端处理，图片content通过受控URL读取；这两个差异不代表漏掉普通JSON业务操作。

## 当前验证状态

| 检查 | 本轮结果 |
| --- | --- |
| 后端默认测试与构建 | 83项通过，TypeScript构建成功 |
| 后端完整隔离集成 | 187项通过，十迁移首次/重复应用及实际schema diff通过，随机MySQL/Redis清理 |
| AI锁定安装/测试 | 原uv.lock不变，754项测试通过（108.26秒），仅模拟模型/工具 |
| AI静态与格式 | Ruff通过，59个文件格式通过 |
| Android网络/演示单测、demo/live构建 | JDK17/Gradle8.10.2退出1：SDK location not found；四项目标均未执行 |
| 来源核对 | 后端与fc500dd一致；AI仅反馈guard及回归不同；Android仅README注记不同 |

Android缺少ANDROID_HOME或local.properties中的sdk.dir。本轮没有安装大体积SDK，也没有执行设备测试；可在已配置SDK的开发机运行下列命令继续验证：

```powershell
.\gradlew.bat :core:network:testDebugUnitTest :core:testing:testDebugUnitTest :app:assembleDemoDebug :app:assembleLiveDebug --console=plain --no-daemon
```

所有自动化结果只说明各模块当前验证范围，不证明手机到真实AI、工具与数据库的完整链路。AI供应商配置、真实凭据、应用签名及部署地址未在本轮设置。

## 尚未接通的链路

1. 后端本轮接入可选的API11纯文字提供者，默认关闭，实际模型和部署地址仍待团队配置。仅文字桥接不等于推荐、记忆提取、反馈分析及关怀等AI能力已接线。
2. API12后端已实现22项工具与预览确认；默认关闭、任务范围为空。AI预览调度和App确认体验待三方接线，AI不能直接写业务。
3. Android真实图片上传仍有旧multipart实现与最新原始字节上传契约不一致，上传、文件complete、课表识别需联合复验。
4. 华为真实读取驱动仍undefined，HUAWEI_ENABLED=false。此前Android记录是虚构账号与测试上游，不是手环真实取数证据。
5. 生产关怀来源、手机推送渠道、COS及真实部署未启用。本轮不新增这些提供者或变更各负责人部署方案。

先验证不依赖穿戴的文字对话，再逐步接通推荐→本人确认行动→反馈→再次推荐。直接Context没有反馈字段；获准任务可经T14读取合规反馈，尚未验证真实模型使用，不宣称反馈已改善AI推荐；真实华为审批与取数验证单独安排。

## 后端API11文字桥接增量

范围见[后端说明](../backend/README.md#api11-纯文字-ai-服务桥接)及[实施计划](superpowers/plans/2026-12-21-ai-bridge.md)。沿用AI负责人已有FastAPI工程、API11鉴权和SSE，不替团队选择模型、供应商或部署方式。

后端通过显式AI_SERVICE_ENABLED开关装配纯文字提供者。配置要求独立服务/任务密钥，任务权限由实际SQL任务和当前会话推导；工具与指标权限为空。只映射获准文本和确认记忆，保留现有授权变更、记忆/反馈撤回和关怀来源校验。完整AI服务仍有十五个操作，本轮仅对接三个发现GET及chat POST。

本机HTTP仅在显式允许回环时使用；其他地址要求HTTPS。测试服务、临时密钥和模型替身不能用于生产启用。Python真实路由互通只证明协议与鉴权；真实模型回答质量、手机体验和生产运行仍需后续验证。

| 增量检查 | 本轮结果 |
| --- | --- |
| 后端默认回归 | 106项通过，含原83项 |
| 完整隔离集成 | 194项通过，含原187项；十迁移重复执行、schema diff与清理通过 |
| 构建与Prisma校验 | 通过，71模型/十迁移与原依赖不变 |
| Node→实际FastAPI | test:ai-interop通过；临时双JWT、确认记忆、文字SSE及拒绝场景，明确FakeLLM |

合计300项后端测试；额外跨语言脚本不计入该数量。Python生产源码、AI锁文件与Android源码保持整合基线，本轮不重复宣称AI754项或Android构建已重新验证。Android SDK与上传兼容问题继续保留。

## API12 开发基线

API11已推送`lmk/ai-service-bridge`，提交`96defbb`。API12使用独立分支`lmk/api12-controlled-tools`，从该提交纳入远端联调`61680a1`（AI增量`14d52d7`），本地合并提交`030f8c5`；共享分支不变。合并后再次通过已有Node→真实FastAPI文字互通，以及Python ToolsClient的15项测试，没有启用真实模型或华为读取。

API12范围见[受控工具](api/ai-tools.md)和[实施计划](superpowers/plans/2026-12-21-api12-controlled-tools.md)：后端已实现内部双凭据、持久范围、15项查询、7种预览和本人确认。范围默认空，不自动为现有对话增加明细权限；模型不能调用App确认接口。AI当前调度器仅支持只读工具，预览调度、卡片输出及手机确认体验尚未验收。

后端本轮152项默认测试和226项隔离SQL/Redis测试通过，共378项；十一迁移重复应用、schema diff、构建、Prisma与已有真实FastAPI文字互通通过。项目实际库未应用迁移。已有通知测试曾一次等待provider超时，后续完整回归未复现，仍保留诊断并记录未明根因。完整边界和复现入口见后端说明。

三方下一步交接：总工程师提供可信任务范围登记与卡片确认规则；AI负责人接入七种预览调度并按声明能力输出预览引用；Android负责人核对fields._preview只读展示、字段选择、确认/拒绝和失效处理。授权界面、范围授予策略与生产凭据轮换需单独落实，不能为联调直接放开22工具。真实模型和华为读取仍保持关闭。

## 五分钟课间联调记录

本地 `lmk/integration` 纳入后端 `89b78df`、Android `f60a204`，合并提交 `bcb729e`。SSH 拉取审批超时，改用 GitHub 连接器读取 `dev` 的 `b7ac48a`。对照共同基线，AI 六个差异文件和根目录 .gitignore 按远端 blob ID 逐一核对，快照提交 `a18e09e`。这次同步保留文件内容，后续网络恢复时仍需 fetch 并合入 dev 原始历史。没有推送共享分支。

从仓库根目录运行以下离线检查，依赖已安装的后端依赖和 AI 测试环境。

```powershell
npm --prefix backend run build
ai/.venv/Scripts/python.exe backend/scripts/check-break-cards.py
```

脚本复用 AI 的 FastAPI 测试、模型和工具替身，把四个场景的对话事件交给 Node 桥接和消息块处理函数。工具进度跳过，未启动数据库、真实模型或手机。四个 AI 用例通过，但六张 activity_card 全部降级为文字，可接受的推荐 ID 为零，检查打印 BLOCKED 并以非零状态结束。此检查用于定位转换边界，不验证生成任务事务或手机端体验。

下一步需在后端按授权核对模板和时长，在本人生成任务事务内保存推荐并补发 recommendation_id。继续拒绝模型自行指定的业务 ID。接着验证 Android 接受、开始、暂停、继续、本人确认完成、反馈和再次推荐，检查未授权反馈不会被使用。当前生产任务权限仍为空。

本轮后端默认 152 项及 AI 关怀、日程、推荐 329 项通过，Node 到真实 FastAPI 的文字互通使用 FakeLLM 通过。Docker 未启动，本机未找到 Android SDK，隔离 SQL 和模拟器全流程尚未验证。
