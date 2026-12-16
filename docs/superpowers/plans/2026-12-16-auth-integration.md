# 认证真实基础链路实施计划

依据 [认证接口](../../api/app-api.md) 与 [后端首轮说明](../../../backend/README.md)。
按 Superpowers writing-plans、executing-plans、test-driven-development、systematic-debugging 与 verification-before-completion 在当前会话执行。

本轮在 lmk/backend-foundation 同步 main 后开展，不改原项目数据。部署方案仍由团队决定，Docker 只用于可销毁集成测试。

- [x] 同步 main，运行现有测试与构建，确认初始状态。
- [x] 创建 backend/scripts/test-integration.mjs，启动带随机口令、随机库名、随机本机端口的 MySQL 8 与 Redis 7，应用迁移后通过实际监听端口调用编译后的后端。finally 删除仅该脚本创建的容器及匿名卷。
- [x] 创建 backend/test/integration/auth.integration.test.ts，验证迁移重复应用、注册及角色、重启后登录、单设备、并发登录与刷新、改密、退出、30天与90天期限、数据库事务回滚。
- [x] 用真实 Redis 验证 HTTP 限流、数据依赖无响应的错误返回及恢复。使用真实 BullMQ Worker 和事件等待验证执行与重试，再关闭连接验证资源释放。
- [x] 先复现失败并定位边界，再补回归修复，不将外部服务替换成内存实现。复现了 close 返回早于 Redis 连接结束和命令无响应导致登录悬挂，分别修复为等待 end 和3秒命令超时。
- [x] 运行全部单元、HTTP、集成测试、Prisma 校验和构建。原有8项与真实集成8项通过。更新 backend/README.md 说明已验证与未验证范围。代码本轮不自动推送或合并 main。

独立测试不读取 .env，测试配置只在进程内传递，不在日志中输出随机口令或令牌。基础测试不依赖华为或 AI 服务。
