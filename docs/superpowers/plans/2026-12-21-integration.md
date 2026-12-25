# 三端统一联调分支整合计划

> **For agentic workers:** 使用Superpowers subagent-driven-development与verification-before-completion；执行已授权的分支整合，不扩展产品功能。

**Goal:** 建立lmk/integration，汇合最新业务后端、AI和Android代码，真实华为读取继续关闭。

**Architecture:** 以最新后端fc500dd为基线，合并AI的dev分支4df346c。Android最新929f877已是dev祖先，不重复套入；整合后验证三者均在历史中、三端目录都在工作树中。只解决合并及兼容性问题，不启用生产提供者或实现新的联调业务。

**Tech Stack:** 保留已选Node/NestJS/Prisma、Python/FastAPI/uv、Kotlin/Compose/Gradle，不升级依赖、不选择实际模型或推送渠道。

**Spec:** 用户明确要求统一联调分支；[架构](../../architecture.md)、[App契约](../../api/app-api.md)、[AI契约](../../api/ai-service-api.md)、[工具契约](../../api/ai-tools.md)。各模块的最新已提交代码是本轮整合输入，讨论稿不自动变成新需求。

## 约束

- 使用既有独立安伴目录的新lmk/integration分支；main、lmk/backend-foundation、dev、zhangzuoxin保持各自历史，不改原yiliao。
- 仅提交整合结果并交付新的共享联调分支，不合并main、不强推、不部署，不发送队友消息。
- HUAWEI_ENABLED=false，生产HealthSyncDriver仍undefined；AI/推送/关怀来源默认提供者保持原后端未安装状态，不调用真实模型、手环或推送。
- 保留最新后端API01–10、71模型及十迁移，前十迁移和依赖文件不因合并被旧版本覆盖。
- 不提交.env、供应商凭据、local.properties、SDK、编译产物或临时数据库；依赖按各自锁文件安装。
- 后端验证只用随机隔离MySQL/Redis；Android仅本机单测/构建，不安装到用户手机，不执行真实华为授权。
- 缺SDK或其他无法完成的验证如实登记，代码整合不描述成三端端到端验收。

## Task 1：合并与来源核对（主执行者）

**Files:** Git分支、README.md、.gitignore、docs/tech-stack.md、本计划及必要冲突文件。

- [x] 获取远端并确认起始工作区干净，记录fc500dd/4df346c/929f877；证明Android head已包含于dev。
- [x] `git switch --no-track -c lmk/integration origin/lmk/backend-foundation`，保留原目录和模块分支。
- [x] `git merge --no-ff --no-commit origin/dev`，逐项读取冲突；保留最新后端描述并补AI/Android入口，保留队友选型，不采用过时“App尚未实现”等状态。
- [x] 核对backend源码/依赖/迁移与fc500dd一致，ai与dev、android与929f877一致；差异若为必要兼容修复，逐项记录原因。

## Task 2：独立模块验证

**Files:** backend、ai、android及其测试/运行说明；主执行者拥有跨模块契约与整合说明。

- [x] 后端运行`npm test`、`npm run build`及`npm run test:integration`，预期83默认+187隔离=270，十迁移重复及diff无差异，清理临时容器。
- [x] AI按uv.lock安装，`uv run --locked python -m pytest -q`、`uv run --locked ruff check .`、`uv run --locked ruff format --check .`，禁止`probe --live`或付费模型调用。失败先定位最新契约或环境差异，不回退后端契约。
- [x] Android核对JDK17/SDK环境，运行可用的网络/演示单测和demo/live构建；若SDK未安装或下载受阻，记录命令与缺项，不伪称构建已过。
- [x] 必须修复的合并兼容问题先用已有失败/回归定位，最小修复；不借整合开发API12、真实华为、生产模型连接或新页面。

## Task 3：交付与检查

**Files:** README.md、docs/integration.md、docs/tech-stack.md、本计划。

- [x] 记录模块来源、启动/验证命令、已过与未过检查，明确“代码已汇合”与“真实接口已接通”的边界。
- [x] 检查所有冲突标记、文档链接、空白、凭据排除及华为关闭；独立只读审查整合没有丢失模块变更。
- [x] 创建保留来源历史的整合提交，验证三个源head均为祖先；使用新lmk/integration分支，不更改原模块分支与main。

## 记录

- dev中backend与共同祖先d81ea01（API05）相同；本轮以fc500dd（API10）为基线，避免旧后端覆盖最新能力。
- 本机默认PATH java为8，但JAVA_HOME指向已存在JDK17；默认用户Android SDK目录未发现，进一步核对可用环境后验证。
- 唯一Git冲突为README；后端逐文件保持fc500dd。AI仅feedback.py的preference guard与test_memory.py兼容回归不同；Android源码不变，仅README更新操作数量和已确认的上传/SDK边界。
- AI锁安装最初因本机镜像与原lock的PyPI源不同失败；进程级UV_DEFAULT_INDEX匹配原源后locked安装成功，未改依赖/锁文件。混合环境/时间反馈旧行为违反新API11：先红后绿修复，754项完整测试通过，Ruff/59文件格式通过。
- 后端83默认+187隔离=270通过，构建及十迁移重复/schema diff通过，随机容器已清理。Android Gradle在SDK解析阶段失败，单测及两种构建均未执行，未写无法验证的上传实现。
- 主执行者独立复核AI记忆81项通过，537处OpenAPI引用/362个示例/283处本地链接检查通过。独立只读审查未见Critical/Important，SDK与真实上传缺口明确保留，生产华为仍关闭。
- 整合提交a7c92e9以fc500dd和4df346c为双亲；fc500dd、4df346c及929f877三个源head均验证为祖先。main与原模块分支引用不变，联调分支统一交付名为lmk/integration。
