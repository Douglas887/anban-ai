# 安伴 Anban AI

面向大学生的智能穿戴与 AI 生活陪伴应用。

[隐私政策](https://douglas887.github.io/anban-ai/) · 本仓库于2026年12月16日经负责人确认设为公开，政策页面通过 GitHub Pages 发布。

> “昨晚睡得少，离下一节课还有十分钟。我能做点什么？”

安伴希望帮助学生看懂自己的作息和精力变化，在有限的时间里尝试感兴趣的小事，再根据实际感受找到适合自己的生活节奏。

用户在 Android App 里与 AI 对话。经用户授权，安伴结合手环记录、当下感受和个人偏好，解释建议的依据。用户可以选择、修改或跳过建议，也可以决定哪些反馈用于下次推荐。

**当前进入后端基础工程阶段。** [backend 运行说明](backend/README.md)记录首批认证接口、迁移与验证范围。首版仍需验证两件事：服务端能否读到现有手环的真实记录，以及学生的反馈能否改善下一次建议。华为数据权限尚未获批，真实数据同步与 App 尚未实现。

## 文档导航

| 想了解什么 | 阅读入口 |
| --- | --- |
| 为谁设计，怎样判断体验有价值 | [产品定位与首版范围](docs/product.md) |
| 从注册到再次推荐，用户会经历什么 | [九条业务链路](docs/business-flow.md) |
| 现有手环绑定 iPhone，Android 端如何获得数据 | [穿戴数据接入与验证](docs/data-access.md) |
| 对话、工具调用和主动关怀如何跨模块协作 | [系统架构](docs/architecture.md) |
| 哪些技术已经选定，哪些仍由各模块决定 | [技术选型](docs/tech-stack.md) |
| 谁负责什么，首次联调怎样交接 | [团队协作](docs/team-workflow.md) |
| 十个业务域如何划分，数据如何保存和清理 | [数据库总体设计](docs/database-design.md) |
| 每张候选表有哪些字段、索引和约束 | [数据字典](docs/database-dictionary.md) |
| 跨模块数据如何关联 | [数据库 ER 图](docs/database-er.md) |

## 接口与联调

从 [API00–API12 导航](docs/api/README.md)进入。Android 负责人可先读 [App 接口](docs/api/app-api.md)，AI 负责人可对照 [AI 服务](docs/api/ai-service-api.md)与[受控工具](docs/api/ai-tools.md)。

数据库评审稿覆盖 D01–D10 的 66 张候选表。认证迁移、MySQL事务、Redis限流和BullMQ执行已在独立临时容器中验证，其余接口仍为设计契约。尚未部署项目实际服务。

## 团队分工

总工程师负责业务链路、服务端、数据权限与集成。AI 负责人设计独立 AI 服务，Android 负责人设计 App。三方共同确定接口，各模块负责人自行提出部署方案，联调前协调运行环境。

本项目独立开发，原安伴 yiliao 项目单独保留。
