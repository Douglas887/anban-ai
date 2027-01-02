# 安伴 Android 客户端

本工程对应 [团队分工](../docs/team-workflow.md) 中的 Android 端。按 [App 契约](../docs/api/app-api.md) 0.1.0 开发，以 [OpenAPI](../docs/api/openapi-app.yaml) 的路径、字段、幂等标记和 [SSE 协议](../docs/api/sse-protocol.md) 为联调依据。涉及字段变更时先和后端、AI 负责人核对，更新 Markdown 和 YAML，再同步客户端。

## 本地运行

用 Android Studio 打开本目录，Gradle JDK 选择 17，安装 Android SDK Platform 35、Build Tools 35.0.0 和 Platform Tools。使用项目自带 Gradle 8.10.2。最低 API 26，目标 API 35。Android Studio 在本机生成 local.properties，也可以设置 ANDROID_HOME。首次构建需要访问 Google Maven 和 Maven Central。

在 Build Variants 选择 demoDebug，连接 Android 8.0 以上设备或模拟器运行 app。也可以在本目录用 PowerShell 执行以下命令。

```powershell
.\gradlew.bat :app:assembleDemoDebug
.\gradlew.bat :app:installDemoDebug
```

演示包名为 `com.anban.health.demo`，APK 位于 `app/build/outputs/apk/demo/debug/app-demo-debug.apk`。使用预填的虚构账号，勾选同意后注册。模拟数据只保存在进程中。回答、课表识别样例和推荐由本地脚本产生，演示时请使用虚构图片。没有真实健康记录或外部模型参与。

联调包名为 `com.anban.health`。以下示例中的域名需替换为团队提供的 HTTPS 业务后端域名。地址只含源站，客户端已包含 /api/v1。未配置时显示缺少服务地址，不会切换到演示数据。设备上的 localhost 指向设备本身。

```powershell
.\gradlew.bat :app:installLiveDebug "-PanbanApi=https://api.example.org"
```

## 通用安卓市场版

本轮上架用 `anban-1.1.1-3.apk`，包名为 `com.anban.health`。保留 `1.1.0（2）` 做覆盖测试。各市场分别提交同一份正式签名包，后续版本沿用原签名并递增 versionCode。上架前核对各市场已使用的最高版本号。旧版 1.0.0 没有商店入口，首次可在已上架的商店搜索「安伴」更新。

登录页和「我的 → 设置 → 关于安伴」均可打开商店。优先打开能处理当前详情页的安装来源。来源不可用时，只有一家就直接打开，多家则显示系统选择器。没有可用商店时会提示手动搜索。「选择其他应用商店」可绕过原来源。能打开商店不代表该商店已经收录安伴。

商店负责判断是否有新版本、下载及安装。应用内的 30 天提醒默认关闭，仅在本机记录选择和时间。覆盖升级后已登录用户首次进入主页面可选择开启，之后也可在关于页修改。此版本无需部署 APK 下载站或版本查询服务。

### 构建与验包

在 Android 目录内用 PowerShell 执行。设置 JAVA_HOME 指向 JDK 17，ANDROID_HOME 指向 SDK。沿用本机 local.properties 中的 anbanStoreFile、anbanStorePassword、anbanKeyAlias 和 anbanKeyPassword。构建脚本固定使用 `https://api.anbanhealth.top`，关闭直装更新，并核对包名、版本、正式证书和公钥、SDK、商店查询声明、敏感权限和 APK 对齐。产物及 SHA-256 文件归档至仓库根目录的 `.local/releases/`，不覆盖已有的不同文件。

```powershell
.\tools\Build-MarketRelease.ps1 -VersionName 1.1.1 -VersionCode 3
.\tools\Verify-MarketApk.ps1 -Apk ..\.local\releases\anban-1.1.1-3.apk -VersionName 1.1.1 -VersionCode 3
```

### 真机覆盖升级验证

以下脚本针对 1.1.0 → 1.1.1，手机若已有正式签名的 1.0.0 会从该版本开始。预检无需设备。使用开启 USB 调试的备用手机，替换最后一行的序列号。

```powershell
.\tools\Test-MarketUpgrade.ps1 -PreflightOnly
& "$env:ANDROID_HOME\platform-tools\adb.exe" devices
.\tools\Test-MarketUpgrade.ps1 -Serial '设备序列号'
```

1. 按提示在基线版本登录测试账号，记下昵称和一条可识别的已保存记录，例如日程。确认后在终端输入 `PASS`。如果接口连接失败或无法登录，停止测试。
2. 脚本用 `adb install -r` 覆盖安装，检查版本号、应用 UID 和首次安装时间。遇到签名不匹配、已有更高版本等情况会停止，不卸载、不清数据。
3. 在新版确认无需重新登录、账号及记录一致、关于页版本正确，并测试商店跳转。每一步只在实际核对通过后输入 `PASS`。脚本不会读取账号或业务数据。
4. ADB 安装无法模拟各市场的真实安装来源。应用在商店开放测试后，再从目标商店安装旧版，验证主按钮能回到该商店、其他商店入口可用、商店升级后账号和记录一致。

## 官网直装更新（本轮市场版未启用）

[对接文档](../docs/api/android-update.md)和[独立 OpenAPI](../docs/api/openapi-android-update.yaml)来自 dev 的 8a6c914。Android 侧默认关闭直装更新。所有构建都可在「我的 → 设置 → 关于安伴」查看系统读取的版本。仅显式启用的 liveRelease 包含检查入口、安装来源权限和更新专用 FileProvider。Demo 和 Debug 不查询更新服务。

在本机 `local.properties` 或用户级 Gradle 属性中配置 `anbanStoreFile`、`anbanStorePassword`、`anbanKeyAlias`、`anbanKeyPassword`。工程已集成签名配置，无需再添加签名代码。将下例源站替换为经确认的 HTTPS 地址，保持源站不带路径。

```powershell
.\gradlew.bat :app:assembleLiveRelease "-PanbanDirectUpdates=true" "-PanbanApi=https://api.example.org" "-PanbanVersionCode=2" "-PanbanVersionName=1.1.0"
```

版本 2 和 3 是联调示例，正式发布前核对已分发的最大版本号和证书。旧版没有更新入口，首次需从原渠道手动覆盖。第二次使用相同包名、相同签名构建版本 3，将最终包交给发布人员按契约登记。不要将测试证书、APK、签名材料或本机配置提交到仓库。

- 同意隐私政策后，登录前也可检查。匿名 GET 只带 platform、channel、version_code，检查失败不改登录态。自动检查成功后冷却 24 小时，失败退避 15 分钟，手动检查仍遵守 Retry-After。
- 在隔离环境分别返回 disabled、current、optional 和 required。验证稍后再说、手动复查、强更返回键、前台重查与暂停解除。断网重启不得因旧的强更记录阻止使用。
- 选择更新后，计费网络需再次确认。下载仅使用同源固定路径，校验大小、摘要、包名、版本、签名、系统版本和 ABI。检查安装前撤回、摘要变化、取消、拒绝安装来源授权与系统安装取消。只有新进程读到目标及以上版本才确认安装成功。
- 业务后端的版本查询、发布管理和静态包托管由后端与发布人员提供。使用隔离测试服务的结果不代替 API 26、35 真机同签名覆盖及登录态保留验收。

### 隔离验证记录

在 Android 11（API 30）模拟器上使用独立包名 `com.anban.health.updatelab`、相同测试签名、本机 HTTPS 模拟服务及虚构说明。测试包名和本机 CA 仅由临时 Gradle 初始化脚本注入，未加入发布构建。两个测试 APK 均通过 apksigner 校验。

| 测试版本 | versionCode | 测试 APK 的 SHA-256 |
| --- | --- | --- |
| 1.1.0 | 2 | `9ca88705c3c21bc9ffc484207f7ba161a1b77252c3a11056da1a91baaa066166` |
| 1.1.1 | 3 | `7a354b641086c0f012a97e292a70af70754890eca2ddb2eaff31fac79c5d0b0d` |

未登录用户勾选同意后弹出可选更新。已验证移动网络确认、下载后策略切换、强更返回键、暂停后解除、拒绝授权、授权导致进程重启、恢复已下载包、系统安装取消后继续。系统安装器完成覆盖后，PackageManager 读到 1.1.1（3），重开显示升级完成。测试服务未收到认证头或 Cookie。未接入正式发布服务，尚未验证真实账号数据保留。

## 分阶段验收

| 阶段 | 入口和接口 | 验收方法 |
| --- | --- | --- |
| 登录和偏好 | API01–02，注册、引导、我的 | 跳过引导仍进入陪伴。修改资料仅提交变更字段。换设备后旧会话收到 10002 清理凭证、任务与页面 |
| 五分钟课间 | API06、08、09，陪伴 → 探索与行动 → 反馈 | 点击“还有五分钟，想拍照”，发送并等卡片完成。接受、开始、暂停、继续、确认完成、填写评价。到时不自动结算 |
| 二次推荐 | API02、07、09，反馈 → 记忆管理 → 陪伴 | 在反馈中开启个性化，再允许本条反馈，填写“课间留在室内”。分别确认、拒绝和删除后再次发问，核对回答依据。仅填写反馈不自动保存记忆 |
| 日程和通知 | API05、10，日程、右上角消息 | 建学期、手填或截图校对，替换前核对移除项。个人日程先检查冲突。调整免打扰和暂停设置，拒绝系统权限仍能查看站内消息 |
| 穿戴验证 | API03–04，状态 | 发起华为授权，回到 App 读取状态。后端处理回调与凭证。记录取数范围、失败项和撤权后的清理状态。以 [实测清单](../docs/data-access.md) 单独验收真实记录 |

## 模块与故障处理

- app 组装 Hilt、Navigation 和两种数据源。feature 下 11 个模块通过 ClientModel、StateFlow 和 Repository 驱动页面。core 中包含网络、Room、DataStore、设计组件、模型和演示数据。演示数据模块只由 demo 引用。
- 后端负责身份、业务写入和 AI。Op 包含 130 项操作；当前 App 契约共 132 项，另有仅供服务端处理的华为回调，以及通过 access 返回 URL 交给图片加载器读取的文件二进制 content。列出操作不等于服务端已实现或所有入口已验收。用户令牌保存在 Keystore 密钥保护的加密存储中。COS 使用独立的短期上传目标，不附带业务 JWT。
- 回答先创建任务再订阅。按任务序号去重、增量追加、完整块替换。断开后先查询任务，按最后已显示序号重连。进程重启仅持久化任务标识，从头重放或查询结果。中断期间不执行卡片。旧版本冲突重新读取，需要用户再确认。
- 健康数据缺失时显示缺口。同步部分失败保留成功项。断开授权和删除历史分开选择。用户登录凭证、健康数据、签名 URL、原始对话及真实截图不得提交到仓库。

## 自动验证

```powershell
.\gradlew.bat :core:network:testDebugUnitTest :core:data:testDebugUnitTest :core:testing:testDebugUnitTest :feature:chat:testDebugUnitTest
.\gradlew.bat :feature:schedule:testDebugUnitTest :feature:notification:testDebugUnitTest
.\gradlew.bat :app:connectedDemoDebugAndroidTest
.\gradlew.bat :app:assembleDemoDebug :app:assembleLiveDebug
```

网络测试覆盖并发轮换、旧设备失效、SSE 续传与重复事件，以及模拟文件服务的原始字节、签名参数、请求头、许可失效、错误回执与重定向。聊天单测覆盖七种预览、字段选择、冲突、过期和快捷入口白名单。演示测试覆盖偏好授权对照。Compose 测试需要一台已连接的设备，覆盖注册到提交反馈、个人资料、探索进度、关怀预览确认与拒绝、旧预览失效和快捷跳转。

### 两轮体验报告回归

对应 [检测报告](../docs/安伴-两轮体验与联调检测报告.html) 和 [集成交接第 8 节](../docs/integration-handoff.md)。本轮基于 `lmk/integration` 的 `09080c1`，沿用 API02、07、08、09 和既有 App 契约。在 Android 工程目录执行。完整空闲测试需约 2 分半，普通单测使用短等待。

```powershell
node --test tools/loopback-proxy.test.cjs
.\gradlew.bat :feature:explore:testDebugUnitTest :feature:health:testDebugUnitTest :core:designsystem:testDebugUnitTest :core:testing:testDebugUnitTest
$env:ANBAN_IDLE_MATRIX = '1'
$env:ANBAN_IDLE_PROXY = '1'
try {
    .\gradlew.bat :core:network:testDebugUnitTest --rerun
} finally {
    Remove-Item Env:ANBAN_IDLE_MATRIX, Env:ANBAN_IDLE_PROXY
}
```

| 编号 | 本地验证 | Live 联调复核 |
| --- | --- | --- |
| P0-01 | MockWebServer 读取设置后等 2、6、10、30 秒，登录、推荐、保存资料、确认日程各三轮。断开响应后检查未自动重放，重试沿用原操作的幂等键。资料先读回再决定是否补交 | 复用报告中的代理和后端，核对请求到达情况与写入条数。登录、注册遇到断连由用户核实后再操作 |
| P1-05 | 在陪伴页发送「调整关怀设置」，检查回复末行、上滑阅读和回到底部 | 用长回复和不同键盘高度复测，阅读旧消息时继续接收分块 |
| P1-06 | 收藏推荐后清空客户端内存里的活动，重新读取收藏快照，按主题推荐并移除 | 用同一账号重启、重新登录，检查已过期推荐的标题和步骤，移除后核对原预约 |
| P1-07 | 记忆页可手动刷新提议。回答完成后的第 2、5、9 秒若页面在前台则复查候选与冲突，离开后停止。按 ID 去重，只有本人确认后保存 | 核对真实任务完成、延迟返回和无候选场景，检查拒绝和撤权 |
| P1-08 | 在「我的 → 反馈记录」确认单条授权，关闭总开关后仍可撤销。PATCH 传当前版本与原条目，仅改变 allow_personalization。独立确认的记忆仍保留 | 做授权、未授权、撤权三组对照，由后端和 AI 核对候选和排序 |
| P2-11 | Demo 自定 1 分钟并填写描述，空结果可改条件、原条件重试或改为 5 分钟。连接中断显示重试提示 | 检查真实空结果、推荐理由和断网重试，不能从空列表推断排除原因 |
| P2-12 | Demo 发送「帮我安排明天15点去图书馆复习」。拒绝后核对次日为空，再发送并确认后仅一条，再次发送同样内容应提示重叠并禁用确认 | 核对真实预览的跨日时间、时区、有效期及新增、变更、删除范围 |
| P2-13 | 睡眠趋势依次选 7、30、90 天，空状态可跳转自述。单测覆盖部分缺失、零值和跨日 | 用有数据的账号检查时区与末行，分别使用手势和三键导航 |
| P2-14 | 直接确认计一次，零秒明确标注。行动详情与历史取 elapsed_seconds，图鉴取 duration_seconds。Demo 用可控时钟验证暂停、继续、重复提交及逐次取整 | 对比真实历史、成长统计和 AI 回顾，计划与暂停时间不计入 |

Demo 仅使用进程内数据。设置 ANBAN_IDLE_PROXY 后，JVM 测试通过 Node 运行新版代理的 forward 函数，以本机 HTTP 转发到 MockWebServer。去掉该变量可直连模拟服务。此测试不覆盖设备 TLS、真实业务写入、数据库或生产模型。联调时只保留脱敏证据。

## 交互验收

- 对话生成期间再次发送，选择排队或中断并发送。前者保留当前回答，后者取消当前会话未完成的任务。恢复时按账号和入队顺序读取 Room 中的任务标识。断流可点「继续接收」，不重复创建消息。
- 在课程表建学期，给同一门课添加两个时段，分别设置单周、双周或自定义周次（例如 1-4,6,8）。管理课程时选择具体时段办理停课、调课或补课。多图导入默认合并，替换时只删除本人勾选的旧课。按账号和学期记住识别任务 ID，重开后从服务端重读草稿，未提交的手工校改只在当前页面保留。
- 新建日程可按日或按指定星期重复、选择截止日期、设置提醒和关怀静默。先检查首次时段，实际保存时以服务端的重复冲突校验为准。提醒时间目前只保存配置。
- 打开消息中心的关怀与设置，核对关怀类型、暂停与恢复、次数和免打扰时段。Demo 采用示例类型。Live 支持编辑已返回的类型，并提供行动预计结束时关怀（`action_due`），实际提醒依赖服务端开放。关怀通知有会话和消息标识时定位到对应对话，失效链接不跳转。
- 在「我的 → 个人资料」选择头像，调整缩放和位置后使用，保存资料时只上传 512 × 512 的 JPEG。聊天、课表截图和作品支持系统多选，按动态用途限制和单次最多 10 张、合计 40 MiB 校验。聊天和作品可逐张移除。

- Demo 注册后跳过引导，在陪伴页输入「调整关怀设置」。回答完成后勾选或取消任一免打扰时间，另一项应同步变化。取消全部选项后不能确认。只选免打扰时段并确认，在消息中心的关怀设置中核对时间，原每日上限应保留。重新提问后拒绝变更，设置应保持原值。演示预览五分钟后过期。
- 同一条演示回复提供「查看课表」「查看健康状态」「编辑个人资料」。依次打开应定位到课程表、我的状态和个人资料编辑面板。返回对话查看处理结果，跳转本身不修改资料。

- 陪伴页空会话的问候按本机时段显示。顶部书签进入记忆，对话气泡打开会话列表。点「换一组」时箭头转一圈，指示点跟随三组话题切换，已填入的草稿保留。点话题后出现勾选，发送按钮点亮，点发送或键盘发送键才提交。清空后检查勾选和发送状态。不同会话的草稿相互独立，仅保存在当前界面会话的内存中，退出账号或重建 Activity 后不恢复。
- 在探索页选择空闲时长，点「推荐活动」或「按这个主题推荐」。接受后可暂停、离开并从底部返回计时。计时环按本次接受时的计划时长显示，达到计划时长后仍需手动确认完成。
- 在日程页横滑日期行切换周次，点「回到今天」复位。新增日程需先检查冲突并确认。状态页点击指标可查看近 7、30、90 天的趋势，无数据时展示空状态。

## 联调边界

- 本轮 Android 适配已合入 `lmk/integration` 的 `c5d69a1`，沿用 [API06](../docs/api/app-api.md) 和 [API12 卡片契约](../docs/api/message-blocks.md)。App 只调用业务后端的 message-actions 确认与拒绝接口。工具权限、任务范围以及预览签发仍由服务端控制。
- local 上传仅接受与业务后端同源的 `POST /api/v1/files/upload`，原样保留 `file_id` 和 `upload_token`，按 `application/octet-stream` 发送。后端 `PUBLIC_API_URL` 应为 Android 的 `anbanApi` 源站加 `/api/v1`。课表截图上传完成后单独请求识别，若识别返回 503/20001，请检查[联调配置](../docs/integration-progress.md)中的 AI 服务、课表开关、视觉模型和可访问的 HTTPS 文件域名。
- Live 上传前读取用途限制，prepare 后按返回的 `upload_url`、method 和 headers 发送原始字节。local 保留短期许可并校验文件回执，COS 使用独立授权，两者均不传业务 JWT。complete 和文件详情校验通过后才引用文件 ID。请使用手机可访问的 HTTPS 服务和虚构图片，分别验证对话、课表与作品。后端 PUBLIC_API_URL 需包含 /api/v1。真实存储、图片解码与 COS 尚需联合验证。
- Live 预览只允许在已完成且选中的回答上操作。资料与关怀提交所选字段，其他五类整体确认。冲突和有效期只读。处理结果、未决请求的重试键仅保留在当前登录的 ViewModel 中。历史消息没有独立的操作状态字段，重启后最终状态由服务端复核。三端验收须验证日程重复提交只生效一次、源消息失效、撤权、重新生成以及记忆修改后再次预览。未开启真实模型或工具授权。
- [华为运动健康联调记录与复现步骤](HUAWEI.md)对应后端 `lmk/backend-foundation` 的 `b9031ff`。已对齐注册密码长度、华为授权状态、同步快照与清理任务。真实预览卡片、课表识别草稿、关怀类型和文件限制仍待联调。
- 未选定推送供应商。当前支持站内消息和系统权限设置，尚无厂商令牌注册、后台投递与冷启动通知跳转。主动关怀的调度、时段判断、去重由后端负责。
- 演示版只模拟指定场景，跳过华为授权即可使用。真实 AI、课表图片识别、文件存储、华为真实同步、真实推送和跨设备撤销均需另行联调。演示版不验证服务端权限、并发或数据一致性。
- 五分钟课间跨服务离线回放使用 [团队联调脚本](../docs/integration.md) 和虚构目录、模型替身。Android Demo 的行动流程与跨服务回放分别运行。Live 端到端验收仍需有模板数据和授权的业务后端、可访问的 HTTPS 地址及 AI 服务。
