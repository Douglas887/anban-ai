# 对接正式云服务器的 Android 构建指南

本文说明如何在本机构建对接已部署云服务器的安伴 Android App（`liveRelease`）。后端与 AI 功能层已部署在腾讯云 CVM，域名 `api.anbanhealth.top` 已启用 TrustAsia 正式 DV 证书。App 签名 JKS 只保留在构建机本地，不上传服务器。

## 一、已部署后端信息

| 项 | 值 |
|---|---|
| App 源站（`anbanApi`） | `https://api.anbanhealth.top`（不带路径、不带端口） |
| 接口前缀 | `/api/v1`，例如 `https://api.anbanhealth.top/api/v1/auth/me` |
| 文件签名链接 | 同源 `https://api.anbanhealth.top/api/v1/files/...` |
| SSE 流式 | `GET /api/v1/generations/{id}/stream`，Nginx 已关闭缓冲 |
| 隐私政策 / 用户协议 / 备案信息 | `https://api.anbanhealth.top/privacy.html`、`/terms.html`、`/icp.html` |
| HTTPS 证书 | TrustAsia DV TLS ECC CA 2024，90 天有效期，系统 CA 可信 |
| 登录会话 | 访问令牌 30 分钟、刷新滚动 30 天、绝对 90 天；单设备登录，新登录使旧会话失效 |
| 认证限流 | `/api/v1/auth` 每分钟 30 次，超限返回 429 / `90007` |

当前服务端状态：文字对话、工具调用、活动模板与推荐、记忆、反馈、关怀的后端代码已就绪；首版仅打开基础文字桥接与活动目录工具（`AI_SERVICE_ENABLED`、`AI_TOOLS_ENABLED`、`AI_CHAT_ACTIVITY_TEMPLATES_ENABLED`），聊天上下文、预览卡、记忆提取、反馈分析、关怀等扩展开关默认关闭，待三端验收后再开启。`HUAWEI_ENABLED=false`，无真实手环读取、无手机推送渠道、无 COS 适配、无生产账号注销入口，App 侧文案与上架材料不得宣称这些能力已开放。

## 二、构建环境准备

1. JDK 17（`java -version` 应为 17.x）。
2. Android SDK 35，设置 `ANDROID_HOME` 或 `android/local.properties` 中的 `sdk.dir`。
3. Gradle 8.10.2 由 `gradle/wrapper/gradle-wrapper.properties` 自动下载并校验 SHA-256；依赖仓库为 `google()` 与 `mavenCentral()`。
4. 本地 Android 签名 JKS 文件、alias、storePassword、keyPassword。建议离线备份；首次发布后不可更换，否则无法覆盖升级。

**不要对服务器 TLS 证书或公钥做固定（certificate pinning）**：免费证书每 90 天轮换一次，绑定后会中断所有已安装用户。App 只需信任系统 CA；`AndroidManifest.xml` 已设置 `usesCleartextTraffic="false"`，强制 HTTPS。

## 三、配置源站与签名

### 1. 填写源站

在 `android/gradle.properties` 增加（或命令行传 `-PanbanApi=https://api.anbanhealth.top`）：

```properties
anbanApi=https://api.anbanhealth.top
```

`android/app/build.gradle.kts` 会校验该值匹配 `https://[a-zA-Z0-9.-]+(:[0-9]+)?/?`，并写入 `BuildConfig.API`；`android/app/src/live/kotlin/com/anban/app/Source.kt` 直接以 `BuildConfig.API` 初始化后端网关。不要设置 `anbanLoopbackTls`，该属性仅用于 `liveDebug` 自签证书的本机联调。

### 2. 配置 release 签名

仓库当前没有 `signingConfigs`。在 `android/app/build.gradle.kts` 的 `android { }` 块中加入：

```kotlin
signingConfigs {
    create("release") {
        storeFile = file(findProperty("anbanStoreFile") as String)
        storePassword = findProperty("anbanStorePassword") as String
        keyAlias = findProperty("anbanKeyAlias") as String
        keyPassword = findProperty("anbanKeyPassword") as String
    }
}
buildTypes {
    getByName("release") {
        signingConfig = signingConfigs.getByName("release")
        isMinifyEnabled = false
    }
}
```

把实际密钥写入 `android/local.properties`（`local.properties` 已在 `.gitignore` 中，不会提交）：

```properties
sdk.dir=你的Android SDK路径
anbanStoreFile=你的JKS绝对路径
anbanStorePassword=你的store密码
anbanKeyAlias=你的alias
anbanKeyPassword=你的key密码
```

也可改用环境变量结合 `-P` 传入，避免把密码写入文件。`git status --short` 应确认没有 `.jks`、`.keystore`、`local.properties` 或未预期的 `.env` 被纳入。

## 四、构建与产物

在 `android/` 目录执行：

```bash
./gradlew :app:assembleLiveRelease --console=plain --no-daemon
```

如需应用市场 AAB 包：

```bash
./gradlew :app:bundleLiveRelease --console=plain --no-daemon
```

产物：`android/app/build/outputs/apk/live/release/app-live-release.apk` 或 `android/app/build/outputs/bundle/liveRelease/app-live-release.aab`。

核对包信息：`applicationId=com.anban.health`（**不带 `.demo` 后缀**），`versionCode=1`、`versionName=1.0.0`，`minSdk=26`、`targetSdk=35`。`demo` flavor 仅供本地虚构数据演示，不用于上架。若启用 `isMinifyEnabled = true`，需补充 ProGuard 规则保护 kotlinx.serialization 与 Hilt 生成类，并做完整回归。

## 五、真机验收清单

安装 `liveRelease` 后逐项确认：

1. 证书无告警，网络请求走 `https://api.anbanhealth.top`，无明文 HTTP。
2. 注册/登录、刷新令牌、退出与单设备登录生效。
3. 主对话发送文字，SSE 流式片段逐条到达并能正常结束。
4. 发送「还有五分钟，想拍照」，核对活动卡与推荐 ID、接受、计时、暂停/继续、本人确认完成、反馈保存。
5. 头像/图片等文件 prepare→上传→complete→access 的签名链接指向 `https://api.anbanhealth.top/api/v1/...`，其他设备可打开。
6. 隐私政策、用户协议入口可打开 `https://api.anbanhealth.top/privacy.html` 与 `/terms.html`。
7. 已知未接通链路（华为运动健康读取、系统推送、COS、账号注销）在 UI 中如实标注，不出现伪造成功响应。

## 六、上架前需补齐

- 完成 ICP 备案、App 备案与生成式 AI 算法备案/登记，替换 `deploy/www/icp.html`、`privacy.html`、`terms.html` 中的备案号占位并同步服务器静态目录 `/var/www/anban`，然后重新构建或确认 App 内政策链接指向已更新的页面。
- 补齐账号注销功能（当前后端尚未实现，国内应用市场与隐私合规要求提供便捷注销入口）。
- 补充应用市场所需的高密度 PNG/自适应启动图标（当前 `app/src/main/res` 仅有矢量 `drawable/mark.xml`）。
- 修复 Android 旧 multipart 上传与后端原始字节上传契约不一致的问题（`docs/integration.md`），再开启图片聊天与课表识别。
- 如后续后端域名或 `PUBLIC_API_URL` 变化，需同步修改 `anbanApi`、重新打包并确认证书覆盖新域名。

## 七、常见问题

| 现象 | 处理 |
|---|---|
| Windows `cmd` 中 `\` 续行报「Access is denied」 | `cmd` 不支持 `\` 续行，把命令写在一行，或改用 PowerShell |
| 构建报 SDK location not found | 设置 `ANDROID_HOME` 或在 `android/local.properties` 写 `sdk.dir` |
| 构建报签名配置缺失或密码错误 | 检查 `local.properties` 的 `anbanStoreFile` / alias / 两个密码，确认指向本地 JKS；服务器没有 JKS |
| 真机提示证书不受信任 | 确认未设置 `anbanLoopbackTls`，且访问的是 `https://api.anbanhealth.top`（正式 CA 证书） |
| 续期后老用户连不上 | 检查是否在 App 中做了证书/公钥固定，应移除并仅信任系统 CA |
