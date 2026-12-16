# 后端基础工程

当前实现 API01 的注册、登录、refresh、logout、me、改密和历史设备。认证数据落 MySQL，会话每次查库保证撤销即时生效。Redis 用于认证限流，BullMQ 与 Schedule 完成连接基础，不调度业务同步或通知。

## 本地运行

要求 Node.js 20.19 或更高兼容版本、MySQL 8、Redis。使用独立的安伴数据库。复制 .env.example 到 .env，填入连接信息与随机 JWT_SECRET。

```powershell
npm ci --legacy-peer-deps
npm run prisma:generate
npm run prisma:validate
npm run db:migrate
npm run build
npm start
```

db:migrate 会应用认证迁移，请在确认目标为独立安伴库后执行。本轮未运行该命令。服务启动时检查 MySQL 和 Redis，依赖不可用即退出。监听本机 127.0.0.1，生产 HTTPS 入口与部署由团队协商。

## 验证范围

```powershell
npm test
npm run build
```

单元和 HTTP 测试使用内存存储替代 MySQL，不加载真实环境文件。真实数据库事务并发、Redis 限流、队列任务消费和迁移尚需隔离集成验证。本机 Docker 引擎未运行，本轮没有修改现有数据库或创建模拟账号。

## 与设计稿的差异

本轮只生成认证六张表及迁移，其他候选表按各业务实施。认证实体内部采用 UUID 字符串，user_roles 使用联合主键，roles 用整数主键。数据库字典中的统一 BIGINT 是候选设计，后续关联须沿用实际目标键类型。对外仍使用字符串 public_id。

注册密码当前采用 8–128 个字符的工程默认值，账号保留名为 admin、administrator、system、anban、root。后续规则变更需同步契约。公开编号采用 AB 加八位随机数字，碰撞与账号唯一冲突均安全返回账号不可用，可重试注册。

JWT 有效期为访问30分钟、刷新滚动30天及绝对90天。刷新使用高熵随机令牌，数据库只存摘要。密码采用随机盐 scrypt。admin 不能通过注册授予。账号注销、引导资料修改及 API02 以后尚未实现，未知路由返回404。

当前通用参数校验映射90001，身份失效10001/10002，凭据无效10004。日志不输出正文或令牌。端口和连接配置均在环境文件中管理，不提交凭证。
