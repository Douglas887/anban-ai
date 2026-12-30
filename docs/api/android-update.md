# 安伴 Android 版本管理与在线更新对接文档

**状态**　已实现 Android 直装客户端、后端查询与发布命令。正式环境托管及真机联调待验收。见[后端部署说明](../../backend/README.md#android-直装更新)。

[接口契约及模拟响应](openapi-android-update.yaml) · [构建指南](../app-build-guide.md) · [接口通则](conventions.md) · [错误码](error-codes.md)

## 1. 交付目标与首次升级

用户能在登录前收到更新提示，也能在「我的 → 设置 → 关于安伴」查看当前版本、手动检查并安装新版。发布人员能登记、发布、暂停、恢复版本，调整最低支持版本，追溯每次操作。

当前 [Gradle 配置](../../android/app/build.gradle.kts) 默认为 `com.anban.health`、1.1.0（2）、minSdk 26、targetSdk 35。正式源站由 `anbanApi` 注入。下文的 2、3、4 均为演示版本号，发版前核对历史最高值。

**第一次必须有人把带更新功能的包交到用户手里。** 已安装的旧包没有检查入口。先通过原分发渠道手动覆盖安装 1.1.0（2），再用 1.1.1（3）验收在线更新。不能依赖新接口让版本 1 自动弹窗。备案拦截期间在隔离测试环境联调，生产域名恢复后再做真实下载验收。

| 负责人 | 本期交付 |
| --- | --- |
| Android | 版本展示、自动和手动检查、提示、下载校验、系统安装、失败恢复 |
| NestJS / Prisma | 匿名查询、版本表、策略表、审计、受限发布命令与测试 |
| 发布人员 | 正式签名、静态包托管、发布与撤回演练、历史包留档 |
| 测试 | 两个连续版本的真机覆盖升级、异常场景及数据保留验证 |

首期只给官网直装的 `liveRelease` 启用，构建参数 `-PanbanDirectUpdates=true` 默认关闭。demo、debug 不访问生产更新服务。商店版使用对应商店更新方式，移除直装权限及入口。首期不做管理网页、灰度、热修复、静默安装或增量包。管理操作通过服务器内的 CLI 完成。

## 2. 客户端与后端契约

`GET /api/v1/app/version?platform=android&channel=direct&version_code=2`

无需登录，在认证拦截器之外注册，不传令牌、账号、设备标识或健康数据。三个参数必填，前两项首期仅接受示例值，版本号为十进制正整数。服务端返回 `Cache-Control: no-store`，按请求生成 request_id。客户端只比较系统读取的 versionCode，versionName 仅展示。

以下为可选更新示例，文件大小和摘要都是模拟值。其他状态见 [OpenAPI examples](openapi-android-update.yaml)。

```json
{
  "code": 0,
  "message": "success",
  "request_id": "req_update_003",
  "data": {
    "status": "optional",
    "min_supported_code": 2,
    "release": {
      "version_code": 3,
      "version_name": "1.1.1",
      "notes": ["修复登录后偶发的白屏", "优化健康记录加载速度"],
      "size_bytes": 40475034,
      "sha256": "abababababababababababababababababababababababababababababababab",
      "download_url": "https://api.anbanhealth.top/releases/android/3/anban-3.apk",
      "published_at": "2026-12-30T09:00:00+08:00"
    }
  }
}
```

服务端按下表从上到下判断。C 为客户端版本，L 为当前已发布目标，M 为最低支持版本。启用时必须满足 1 ≤ M ≤ L。策略与目标取自同一次一致性读取。

| 条件 | status | min_supported_code / release | 客户端动作 |
| --- | --- | --- | --- |
| 未发布或主动暂停 | disabled | null / null | 清除旧提示与拦截，手动查显示“暂未开放更新” |
| C ≥ L | current | M / null | 不降级，手动查显示“当前已是最新版本” |
| C < M | required | M / 完整对象 | 显示必须更新页 |
| M ≤ C < L | optional | M / 完整对象 | 提供“稍后再说”和“立即更新” |

禁止再添加含义重复的 force_update 布尔值。策略损坏、数据库异常应返回 500，不能误报 current。400/90001 参数错误，429/90007 遵循 Retry-After，500/90008 服务异常。错误体沿用通则，data 为 null。检查失败不能触发刷新登录、退出账号或清空本地数据。

## 3. Android 交互与安装

1. 在 `core/network` 增加匿名请求，在 `core/data` 统一管理检查状态，由 app 层负责全局弹窗和安装。用户同意隐私政策后，冷启动异步检查，登录页也可触发。自动检查距上次成功至少 24 小时。手动检查忽略冷却，共享进行中的请求。建议总超时 5 秒，失败后自动请求退避 15 分钟。
2. 弹窗显示当前版、目标版、纯文本更新说明、按字节换算的大小和网络提示。点击“稍后再说”对该目标静默 24 小时，手动检查仍显示。新目标或 required 不继承该选择。自动检查失败静默放行，手动失败提示“暂时无法检查更新，请稍后重试”。
3. required 隐藏跳过入口，提供“立即更新”“重新检查”“退出应用”。返回键不能进入业务页。每次冷启动及强更页回到前台时绕过冷却重查。仅在本次进程获得有效 required 后拦截，重查失败保留本次提示并允许重试或退出，收到新策略立即重算。新进程离线时不依赖旧缓存锁死。此方案只约束支持更新的客户端，不能保证所有旧客户端停止调用 API。
4. 仅在用户确认后下载，移动网络再次确认。单任务下载到私有缓存 `updates/<code>.apk.part`，显示进度、取消和重试。流式写入并限制实际字节数，空间不足提前提示。取消或失败删除残片，进程重启清理残片并允许重下。可选更新取消后返回原页，强更取消后留在更新页。
5. 只接受构建配置指定的 HTTPS 同源地址和固定路径 `/releases/android/<code>/anban-<code>.apk`，拒绝重定向、查询串、外部主机及路径异常。下载不带业务凭证。校验实际大小、SHA-256、APK 包名、目标版本号、与本机正式包一致的签名证书及系统兼容性。首期只支持同一签名，API 26–27 与 28+ 分别适配签名读取。任一失败删除文件并停止安装。
6. 校验通过后原子改名为 .apk。安装前重新查询策略，若已暂停、目标或摘要变化则丢弃旧包并刷新界面，网络失败允许重试。检查 [canRequestPackageInstalls](https://developer.android.com/reference/android/content/pm/PackageManager#canRequestPackageInstalls())，仅直装构建声明 REQUEST_INSTALL_PACKAGES。未授权时说明用途，引导到当前应用的安装来源设置，返回后重查权限与策略。拒绝后不循环跳设置。
7. 用 [FileProvider](https://developer.android.com/reference/androidx/core/content/FileProvider) 仅共享 updates 子目录，使用 content URI 和临时读权限调用系统安装器，由用户确认。用户取消后可再次安装。发起安装不计成功，下次启动读取实际版本确认并清理缓存。不得通过卸载旧版解决签名不匹配。

## 4. 后端版本管理与发布

独立控制器在[后端入口](../../backend/src/app.ts)注册。迁移位于 [backend/prisma](../../backend/prisma/migrations/202612300012_android_updates/migration.sql)。

| 表 | 关键字段与约束 |
| --- | --- |
| app_release | id、platform、channel、version_code、version_name、notes、size_bytes、sha256、artifact_path、signer_sha256、created_at、published_at。平台、渠道、版本号联合唯一。登记后内容不可改 |
| app_update_policy | platform + channel 唯一、active_code 可空、min_supported_code、enabled、revision、updated_at。目标必须属于同一渠道。初始关闭 |
| app_release_audit | 操作人、动作、时间、原因、变更前后快照、revision。随策略事务追加，不记录凭证 |

**管理入口**　授权发布人员在服务器执行 `npm run release:android -- <动作>`，不开放公网写接口。每次写操作要求受控环境注入 `ANDROID_RELEASE_OPERATOR` 并传入 `--reason`，失败返回非零退出码。示例省略执行环境注入的身份。

```bash
npm run release:android -- list
npm run release:android -- stage --manifest ./release-3.json --reason "登记候选包"
npm run release:android -- publish --code 3 --min 1 --revision 0 --reason "开放可选更新"
npm run release:android -- set-min --min 3 --revision 1 --reason "停止支持旧版"
npm run release:android -- pause --revision 2 --reason "安装异常"
npm run release:android -- resume --revision 3 --reason "下载服务已恢复"
```

- list 输出历史版本、当前目标、最低版本、启停状态、revision。stage 清单取第 2 节 release 对象，去掉服务器生成的 published_at 和 download_url，增加 signer_sha256（64 位小写十六进制）。服务端按版本号生成路径。相同内容重复登记复用原记录，不同内容占用相同版本号则拒绝。stage 不改变策略。
- publish 要求目标已登记且高于历史已发布最高版本，首次发布设置 published_at。set-min 可升可降。pause 保留目标并关闭策略，resume 重新验证原包。发布、恢复、提高门槛前校验目标文件可下载并匹配清单。策略变更以 revision 做乐观锁，成功加一，冲突拒绝并提示重新 list。写入策略和审计必须同时成功。
- 直装包由发布人员用原签名构建，使用 apksigner verify --verbose --print-certs 检查签名，用 aapt dump badging 核对包名、版本及 SDK。只上传最终 APK，私钥、密码和签名文件不进入发布目录。保持 minSdk 26，首期提供覆盖现有设备架构的通用 APK。
- 按 [现有 Nginx 根目录](../../deploy/nginx/anban-api.conf) 建议落盘至 `/var/www/anban/releases/android/3/anban-3.apk`。临时文件先放在非公开目录，同盘原子移动。禁止目录列表与覆盖旧文件，配置 APK MIME 类型。静态文件独立持久化，避免网站重新部署清空安装包。上线前从外网完整下载核对摘要，不能只判断 HTTP 200。
- 首次先发布可选更新，确认真机安装成功后再考虑提高 M。出现坏包立即 pause，必要时停止分发该文件。**已经安装新版的设备不能靠降低服务器版本号回退**，应从稳定代码构建更高版本修复包并发布。后端保留旧接口兼容性。日志仅记录版本、结果、错误类别与追踪号。

## 5. 联调与验收

用隔离库和相同测试签名的两个连续版本验收。测试地址由构建参数注入，生产签名和真实用户数据不进入测试环境。

| 场景 | 操作或输入 | 通过条件 |
| --- | --- | --- |
| 首次接入 | 旧版手动覆盖到 2，再发布 3 | 版本 2 可检测到 3，未登录也能检查 |
| 策略边界 | L=3，M=2，C 分别为 1、2、3、4，使用接口模拟 | 依次 required、optional、current、current |
| 可选更新 | 2 选择稍后，再手动查 | 自动不重复弹，手动仍可更新 |
| 强制更新 | M 提至 3，版本 2 重新检查，随后 pause | 不可跳过，重新检查后解除限制 |
| 发布并发 | 两人使用相同 revision 变更 | 只有一次成功，审计与最终策略一致 |
| 网络异常 | 超时、429、500、HTML 拦截页、断流 | 无崩溃、无误报最新版、无残包安装，可重试 |
| 文件异常 | 错包名、错签名、错版本、错摘要、跨域跳转 | 各自独立验证，均不得启动安装 |
| 安装中断 | 空间不足、权限拒绝、系统取消、进程被杀 | 有明确恢复入口，不丢失原有账号和数据 |
| 发布撤回 | 下载后、安装前 pause 或切换目标 | 旧目标不会再提交给系统安装器 |
| 真机覆盖 | API 26 和 API 35 各完成 2 → 3 | 版本正确，登录态与本地设置保留，注册、登录、对话回归通过 |

交付时附数据库迁移、CLI 帮助、接口测试报告、两个版本的构建信息及真机升级记录。合并时把本契约同步至 [主 OpenAPI](openapi-app.yaml)，避免长期维护两份不同定义。
