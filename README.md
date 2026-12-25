# 安伴 Anban AI

面向大学生的智能穿戴与 AI 生活陪伴应用。

[隐私政策](https://douglas887.github.io/anban-ai/) · 本仓库于2026年12月16日经负责人确认设为公开，政策页面通过 GitHub Pages 发布。

> “昨晚睡得少，离下一节课还有十分钟。我能做点什么？”

安伴希望帮助学生看懂自己的作息和精力变化，在有限的时间里尝试感兴趣的小事，再根据实际感受找到适合自己的生活节奏。

用户在 Android App 里与 AI 对话。经用户授权，安伴结合手环记录、当下感受和个人偏好，解释建议的依据。用户可以选择、修改或跳过建议，也可以决定哪些反馈用于下次推荐。

**当前进入三端代码整合与受控工具联调准备阶段。** `lmk/integration`汇合[后端基础](backend/README.md)、[AI独立服务](ai/README.md)与[Android开发版](android/README.md)，来源与检查见[统一联调说明](docs/integration.md)。API11文字桥接已推送`lmk/ai-service-bridge`；API12后端在分支`lmk/api12-controlled-tools`实现22项工具、预览卡片与本人确认，默认关闭且任务授权默认空。Android区分虚构数据演示版与需配置服务地址的联调版；真实模型、真实穿戴链路及反馈改善建议的效果仍待分别验证。

## 文档导航

| 想了解什么 | 阅读入口 |
| --- | --- |
| 三端来源、启动方式、验证结果与当前联调缺口 | [统一联调说明](docs/integration.md) |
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

数据库覆盖D01–D10的66张业务候选表和八张持久支撑表，共74张物理表、十一份迁移，使用独立临时MySQL/Redis容器验证。文件支持本地图片校验，记忆需本人确认；行动支持模板筛选、日程、计时和本人确认完成。反馈支持保存、修改和删除，只有总设置与逐条授权均允许时才用于个性化。通知支持本人查询、已读及共享关怀设置。API12复用既有App确认接口，在同一事务完成业务变更、卡片终态和幂等记录。AI端预览工具调度与卡片输出、App真实确认体验仍需三方接线验证。真实模型、华为读取、截图识别、COS、关怀来源、推送渠道及项目实际部署尚未接通。

## 团队分工

总工程师负责业务链路、服务端、数据权限与集成。AI 负责人设计独立 AI 服务，Android 负责人设计 App。三方共同确定接口，各模块负责人自行提出部署方案，联调前协调运行环境。

本项目独立开发，原安伴 yiliao 项目单独保留。
