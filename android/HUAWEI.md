# Android 华为运动健康联调

2026-12-18，Android 工作分支 `zhangzuoxin`，对端为 [lmk/backend-foundation 的 b9031ff](https://github.com/Douglas887/anban-ai/tree/b9031ff204d102bf32c78c9d931a608178f41259/backend)。按[团队分工](../docs/team-workflow.md)，Android 负责授权入口、状态查询、进度呈现和用户确认。后端负责华为回调、凭证、取数、入库和清理。本次沿用该提交的 [API03](https://github.com/Douglas887/anban-ai/blob/b9031ff204d102bf32c78c9d931a608178f41259/docs/api/app-api.md#api03-华为授权与同步)、[OpenAPI](https://github.com/Douglas887/anban-ai/blob/b9031ff204d102bf32c78c9d931a608178f41259/docs/api/openapi-app.yaml)、[错误码](https://github.com/Douglas887/anban-ai/blob/b9031ff204d102bf32c78c9d931a608178f41259/docs/api/error-codes.md)和 [SSE](https://github.com/Douglas887/anban-ai/blob/b9031ff204d102bf32c78c9d931a608178f41259/docs/api/sse-protocol.md) 规范，无接口变更。

## 实测结果

在 Android 11 模拟器、临时 MySQL 8、独立 Redis 7 和编译后的 NestJS 服务上使用虚构账号。两个端口均仅监听回环地址。

| 环境 | 场景 | 结果 |
| --- | --- | --- |
| 18443 原版后端 | 注册、跳过引导、查看状态、确认连接 | 授权状态 none，data_access 为 unverified。未配置时授权返回 503/12003，页面提示尚未开放 |
| 18443 原版后端 | 未授权发起同步，查询最近任务 | 403/12001，暂无任务时 404/90006 |
| 18444 测试上游 | 服务端模拟 OAuth 回调，查询授权和同步历史 | active 和 3 项测试范围，仍显示可读性未验证。全程不向华为发请求 |
| 18444 测试上游 | 近 7 天和补齐 30 天，模拟心率上游故障 | 步数、睡眠任务完成，心率失败，SSE 终态 partial。仅心率可重试。手动冷却期内复用原任务，空分页无实测值 |
| 18444 测试上游 | 删除历史，重新授权，再从 Compose 页面选择保留历史 | 两次均查询到清理完成。撤权后同步返回 403，页面隐藏同步按钮。空库未验证实际记录删除 |
| MockWebServer | 流内错误、撤权请求处理中 | GET 恢复原任务并按最后应用序号续接。撤权沿用同一 UUID 和历史选项 |

## 操作及恢复

1. 进入「状态 → 华为运动健康」。确认连接后，通过浏览器打开后端给出的华为授权页。一次性状态绑定会话，有效期 10 分钟。回到应用后重查授权，也可手动刷新。授权未完成或失效时由用户重新发起。
2. 已授权时查看范围、手动同步及历史。登录或恢复会话时对有效授权请求 startup，由服务端决定是否复用任务。202 仅表示受理。同步流以同一任务的完整快照更新界面。连接中断可查询原任务，页面重开通过最近一次任务恢复。只对 12002 的失败指标提供单独重试。
3. 断开时确认保留或删除导入记录。Room 按安伴用户保存待处理的清理任务 ID，回到状态页后继续查询。安伴侧断开后仍需用户在华为授权管理撤回上游授权。

## 本机复现

使用独立的后端副本和临时库。参照上述提交的 backend/README.md 安装依赖、生成 Prisma 客户端并迁移临时库。约定本机后端目录为 `$backend`，Android 工程目录为 `$android`，二者均使用绝对路径。不要将后端副本、.env、证书私钥或数据库数据加入 Android 工程。使用 Node 24、JDK 17、OpenSSL、Android SDK 和一个已连接的测试设备。

- 后端 .env 中 DATABASE_URL 指向 127.0.0.1 的独立 MySQL，库名为 anban_test_ 加随机十六进制串。REDIS_URL 指向 127.0.0.1 上的独立 Redis 0 号库，预留 1 号库给测试上游。使用随机 JWT_SECRET，PORT 设为 18301，HUAWEI_ENABLED 设为 false。
- 从后端目录运行以下命令。独立生成本机短期证书，只把公开证书放在 res/raw。默认构建不加载这个证书。测试上游使用后端的测试注入接口，模拟回调、空分页和心率故障，仅供自动化测试。

```powershell
Set-Location $backend
npm.cmd run build
New-Item -ItemType Directory -Force tls/res/raw
openssl req -new -x509 -newkey rsa:2048 -nodes -keyout tls/localhost.key -out tls/res/raw/anban_local.crt -days 7 -subj "/CN=localhost" -addext "subjectAltName=DNS:localhost"
$services = foreach ($entry in @("dist/main.js", "$android/tools/loopback-proxy.cjs", "$android/tools/huawei-fixture.cjs")) {
    Start-Process -FilePath node.exe -ArgumentList ('"' + $entry + '"') -WorkingDirectory $backend -WindowStyle Hidden -PassThru
}
```

- 等待服务就绪后执行。仅本地 liveDebug 用专用证书信任 localhost，并在登录后默认进入状态页。演示版与正常联调地址仍从陪伴页开始。

```powershell
Set-Location $android
adb reverse tcp:18443 tcp:18443
adb reverse tcp:18444 tcp:18444
.\gradlew.bat :app:assembleLiveDebug :app:assembleLiveDebugAndroidTest :core:network:testDebugUnitTest "-PanbanApi=https://localhost:18443" "-PanbanLoopbackTls=$backend/tls"
adb install -r app/build/outputs/apk/live/debug/app-live-debug.apk
adb install -r app/build/outputs/apk/androidTest/live/debug/app-live-debug-androidTest.apk
adb shell am instrument -w -e anbanHuaweiTest closed com.anban.health.test/androidx.test.runner.AndroidJUnitRunner
adb shell am instrument -w -e anbanHuaweiTest fixture com.anban.health.test/androidx.test.runner.AndroidJUnitRunner
```

- 完成后用 `adb reverse --remove tcp:18444` 和 `adb reverse --remove tcp:18443` 移除转发，用 `$services | Stop-Process` 停止本次服务，按创建时的名称停止临时容器。

## 待团队确认

后端当前只提供 API01–04。真实华为权限、HTTPS 回调和读取适配由后端负责人准备。本轮未使用真实账号，未验证外部浏览器登录、真实数据入库、历史修订、服务端定时读取或华为侧撤权。获批后使用普通 live 构建指向团队 HTTPS 服务，依照[实测清单](../docs/data-access.md)比对首条真实记录、用户归属、单位、时区、重复同步及撤权后的停止读取情况。
