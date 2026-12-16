# 后端基础与认证实施计划

采用 Superpowers writing-plans、test-driven-development 与 executing-plans，在本会话逐项执行。
依据 [API01](../../api/app-api.md) 和 [数据库设计](../../database-design.md)。

本轮交付 backend 工程、认证 Prisma 模型、MySQL/Redis 适配、BullMQ 与 Schedule 连接、七个认证接口。AI、Android、推送及华为真实读取继续由既定边界控制。

- [x] 建立 npm、TypeScript 和 Vitest 配置。在 test/auth.test.ts 验证账号规范化、重复注册、单设备失效、刷新轮换、绝对过期、改密与退出。
- [x] 记录缺少实现时的失败。实现 AuthService 与持久化接口，隔离测试只替换外部存储。
- [x] 用 Prisma MySQL 事务实现用户行锁和会话更新。Redis 用于限流，认证以数据库为准。建立只生成不应用的迁移 SQL。
- [x] 用 Nest 控制器与统一异常处理提供七个认证接口。HTTP 测试检查响应、非法字段、未登录与未知路径，服务测试检查旧会话。
- [x] 执行 npm run build、npm test、prisma validate 与 generate。记录真实数据库、Redis、队列尚未验证的状态。
- [x] 更新运行说明，检查无凭证和模拟身份进入仓库。本轮不自动推送或合并代码。测试中使用明确隔离的虚构身份，不生成业务 seed。

验证命令在 backend 目录执行。服务通过环境变量连接，测试不读取真实 .env，不触碰原 yiliao 数据。
