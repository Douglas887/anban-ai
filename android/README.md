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
.\gradlew.bat :core:network:testDebugUnitTest :core:testing:testDebugUnitTest
.\gradlew.bat :app:connectedDemoDebugAndroidTest
.\gradlew.bat :app:assembleDemoDebug :app:assembleLiveDebug
```

网络测试覆盖并发轮换、旧设备失效、SSE 续传与重复事件。演示测试覆盖偏好授权对照。Compose 测试需要一台已连接的设备，覆盖从注册到提交反馈的主流程，包括切换快捷提问、切换标签保留聊天草稿、选择时长和暂停后返回计时。

## 交互验收

- 在陪伴页点「换一组」，任选提问填入输入框，确认编辑后才发送。演示版提供摄影、放松、散步、音乐、计划、绘画六类本地样例。不同会话的草稿相互独立，只在当前界面会话的内存中保留，退出账号或重建 Activity 后不恢复。
- 在探索页选择空闲时长，点「推荐活动」或「按这个主题推荐」。接受后可暂停、离开并从底部返回计时。计时环按本次接受时的计划时长显示，达到计划时长后仍需手动确认完成。
- 在日程页横滑日期行切换周次，点「回到今天」复位。新增日程需先检查冲突并确认。状态页点击指标可查看近 7、30、90 天的趋势，无数据时展示空状态。

## 联调边界

- 统一整合分支汇合后端 `fc500dd`（API01–10）与 Android `929f877`。这是代码汇合，尚未完成两端真实接口验收。API06 已确认存在上传兼容缺口：当前客户端 local 分支仍使用 multipart 和业务 JWT，最新后端要求按 prepare 返回的 `upload_url`、短期许可及 headers 发送原始二进制；修复及回归前，不能将真实图片上传标为已接通。新增的文件 content 由返回 URL 读取，PushBinding 的 `id` 为绑定记录 ID；当前未实现厂商令牌注册入口。
- [华为运动健康联调记录与复现步骤](HUAWEI.md)对应后端 `lmk/backend-foundation` 的 `b9031ff`。已对齐注册密码长度、华为授权状态、同步快照与清理任务。卡片字段、课表识别草稿、关怀类型和文件限制仍待联调。
- 未选定推送供应商。当前支持站内消息和系统权限设置，尚无厂商令牌注册、后台投递与冷启动通知跳转。主动关怀的调度、时段判断、去重由后端负责。
- 演示版只模拟指定场景，跳过华为授权即可使用。真实 AI、课表图片识别、文件存储、华为真实同步、真实推送和跨设备撤销均需另行联调。演示版不验证服务端权限、并发或数据一致性。
- 当前交付为开发版。多张图片、头像裁剪、课表多节次编辑、复杂重复日程、生成排队/中断切换及完整通知跳转仍需完善。
