# 三端统一联调说明

本轮建立`lmk/integration`，整合三端最新已提交代码。代码汇合与各模块验证不等于真实三端业务闭环已验收；真实华为数据读取继续关闭，不部署实际服务。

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

1. 业务后端的AI提供者仍未装配。AI工程已有API11实现，但服务发现、服务/任务凭据、SSE及提供者适配尚需三方接线。
2. API12受控工具、业务预览与确认执行仍待后端实现/对接，不能让AI绕过后端直接写业务。
3. Android真实图片上传仍有旧multipart实现与最新原始字节上传契约不一致，上传、文件complete、课表识别需联合复验。
4. 华为真实读取驱动仍undefined，HUAWEI_ENABLED=false。此前Android记录是虚构账号与测试上游，不是手环真实取数证据。
5. 生产关怀来源、手机推送渠道、COS及真实部署未启用。本轮不新增这些提供者或变更各负责人部署方案。

下一轮先选一条不依赖穿戴的文字体验：App登录→对话→推荐→本人确认行动→反馈→再次推荐。确认授权、拒绝和删除后的行为，再单独安排真实华为审批与取数验证。
