# API12 受控工具实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Superpowers subagent-driven-development；TDD、systematic-debugging和verification-before-completion。用户已明确要求继续实现现有API12契约，不重复请求已授权开发许可。API12完成审查后按授权提交并推送独立分支。

**Goal:** 实现现有API12三个内部入口、22工具以及已有API06本人确认链，模型仅能查询和预览。

**Architecture:** 复用现有SQL用户锁、真实生成任务/会话、权限和业务事务；内部服务凭据独立于App和出站AI凭据，任务凭据绑定SQL持久范围。查询和确认分开，预览冻结输入及目标版本，卡片由后端签发，AI不具有执行端点。

**Tech Stack:** 既有NestJS/Prisma/MySQL/Redis/jose/Zod4.6.7；不换框架，不加运行依赖。JSON Schema定义从已确认OpenAPI生成，Zod现有fromJSONSchema可复用，个别不支持的依赖字段约束用现有域schema明确补齐。

**Spec:** docs/api/ai-tools.md、openapi-ai-tools.yaml、message-blocks.md、conventions.md、sse-protocol.md及App确认接口；均是已有团队契约。本轮属于现有业务模块与任务流程的扩展，用户明确授权按此契约实现，不另选模型或部署。

## Global Constraints

- API11已提交并推送96defbbbc6a304d25061c3b2faaa0b2bd5f582ac至origin/lmk/ai-service-bridge。API12独立分支lmk/api12-controlled-tools，基线030f8c5：本地合并origin/lmk/integration的61680a1（AI增量14d52d7），不修改共享分支。合并后现有FastAPI文字互通已通过。
- 真实模型和华为读取继续关闭。AI_SERVICE_ENABLED=false、HUAWEI_ENABLED=false，HealthSyncDriver undefined；关怀/推送/识别/推荐生产提供者不因工具实现启用。不改AI生产实现、Android、原yiliao或真实数据库，不提交密钥/备份。
- 保留106默认+194隔离SQL=300基线、前十迁移。仅追加011迁移及必要模型：ai_tool_grants、ai_tool_calls、ai_tool_previews（三表，最终74模型）；为资料/兴趣/目标补users.profile_version单调计数（默认1，既有profile保存和兴趣/目标整体替换同事务递增，App响应不变）；可必要补现有message_actions索引/外键，不重写旧迁移。迁移只应用现成随机Docker测试库。
- 本轮无需新增公开授权或执行端点。精确内部路由GET /internal/v1/tools、GET /internal/v1/tools/:name、POST /internal/v1/tools/invoke，不能误挂/api/v1/internal，也不把服务JWT当App会话。
- AI_TOOLS_ENABLED默认false；启用时配置AI_TOOLS_SERVICE_SECRET、AI_TASK_SECRET各>=32UTF8字节、独立于JWT_SECRET/AI_SERVICE_SECRET/华为凭据。AI_TOOLS_ISSUER/AI_TOOLS_CALLER/AI_TOOLS_AUDIENCE默认anban-ai/anban-ai/anban-backend；任务JWT继续按AI_ISSUER/AI_AUDIENCE及AI_TASK_SECRET校验，方向分离。HS256仅用jose现成实现，无新密码算法。
- 每个入口同时校验两份凭据及SQL真实任务主体/会话/attempt/lease/版本/遗忘/反馈/关怀来源，失败关闭。调用前授权优先于重放；未授权403/20002，未注册或参数错误422/20003；不泄露上游正文或令牌。
- 工具范围默认空，不根据用户文本自动授权，不为开发方便把22工具或健康明细全部放行。仅可信后端内部方法可给真实running任务注册不可变范围，生产无扩大范围策略。当前API11保持tools=[]；Task2只接线已由可信方法登记的scope，不新增App授权UI/端点。
- 持久范围按task+attempt唯一，字段tools、metrics、start_date/end_date、allow_details及memory_ids、健康授权id/代次及scope快照摘要、expires_at、revoked_at。grant_version沿用正整数attempt，JWT范围与SQL精确匹配；活动工具请求最多120秒且不晚于会话/绝对会话/任务lease。相同范围重入保留记录，变更/撤回不在同attempt重新升级，需新生成。
- 日期与分页沿用当前模块上限（默认20、最大100、日期最多366天）；工具调用每task/attempt最多100个唯一call_id（1–128字符），同ID不同输入409，同输入不重复预览/卡片。查询重放仍重读当前数据，不缓存健康/反馈正文。
- 查询仅显式字段投影，不返回凭据、用户内部SQL对象、其他用户、未授权字段或URL。T03–05按获准metrics/date及当前华为授权代次；T04默认无details，仅allow_details=true才能取；T06/T07/T08/T13/T14同样要求显式details与日期范围。T11只返回范围内memory_ids的有效确认记忆；T14同时满足总设置和逐条授权。
- 预览只写工具支撑元数据，不写日程/资料/记忆/行动/关怀业务。有效期最多10分钟且不晚于发起会话截止；AI请求仍受短期grant；正常grant到期不缩短已完成回答的preview期限，但scope撤回和源权限失效仍阻止确认。确认只能来自本人AppJWT、完成且当前选中回答、未失效action、实际预览及目标版本；不能要求已完成任务仍running/有lease。本人确认前再次校验来源、会话、隐私、时间、归属、目标版本和冲突；模型无确认入口。
- 所有确认业务、action终态和幂等记录同一用户锁事务；失败整体回滚，不调用另一个有独立提交的App服务，不伪造用户访问JWT。提取必要的InTransaction helper复用已有规则，不复制另一套业务引擎。
- 非文字卡只在查得本任务真实preview后签发action_id/action_version；忽略/拒绝模型自称action_id，其他未知块保持安全降级。删除/编辑源消息、重新生成废弃旧回答或换选版本、取消/退出/撤权/过期使未确认卡片失效；已本人确认的业务保留。
- 只用随机临时MySQL/Redis、HTTP替身和明确FakeLLM/真实Python ToolsClient作自动验证，不联系外部模型/华为，不部署真实服务。普通npm test不依赖Python，跨语言脚本独立可选。

## Task 1: 内部鉴权、注册表与15个查询工具

**Files:** 新增backend/src/tools/{config,auth,registry,definitions,service,queries,routes}.ts及按查询职责必要拆分；backend/scripts/generate-tools-contract.py；backend/test/tools.test.ts、backend/test/integration/tools.integration.test.ts；prisma/schema.prisma与追加011；app/main/.env.example及既有profile/health/calendar/activity/feedback/memory必要事务只读helper。root独占所有README/docs，agent不写Git。

**Interfaces:** 输出ToolsService，trusted registerTaskGrant(task_id,attempt,scope)、读回现有scope及verifyTaskScope(tx,user,task)（纯检查、不得递归调用ChatService.verifyTask）、三个路由、registry中22个工具定义，其中15个query可执行。预览表和calls创建好供Task2复用，七个preview先不宣称可执行；未实现项不列入发现可用集合。输出报告给Task2列清最终签名。

- [x] RED写配置默认关闭、错误方向/受众/主体/工具/过期/attempt、相同call_id不同参数、Schema额外user_id与地址、发现只列已获准且已注册工具用例；再最小实现配置/jose/SQL校验。
```ts
expect(readToolsConfig({})).toBeUndefined();
// 真实任务+当前会话创建短期范围，错误AppJWT、错误服务方向和篡改scope均拒绝。
expect(await list(allowed(['get_user_profile']))).toMatchObject({tools:[{name:'get_user_profile'}]});
```
- [x] 用Python yaml从已有OpenAPI为每tool生成静态TS元数据，解析本地ref，输出可独立使用的input/output JSONSchema，--check可重复。运行时不读YAML。用锁定Zod.fromJSONSchema编译输入/输出；dependentRequired不被Zod支持，CarePatch等用已有carePatch或明确相同约束补齐，不默默丢验证。每个注册项同一输入/输出validator供发现与invoke使用。
- [x] 15个查询逐一接到实际域事务helper，禁止通过铸造AppJWT绕过事务。health overview投影Health而非多余App字段；trend返回{trend,details?}且无授权拒绝，日期/指标交集。记忆过滤active/valid_until/范围ID，反馈双授权且删除/版本变化不重放旧正文。无数据返回真实空态，缺失不置0。
- [x] 调用/权限检查与结果查询在同一个用户锁事务；call记录只存名称/摘要/时间等元数据，不存原查询结果。健康scope绑定当前active华为授权、generation及scopes快照摘要（刷新可在不增代次时收窄scope，不能沿用旧范围）；撤权或代次/scope变化停止相关工具和后续生成，手动记录不要求华为授权。T13/T14按持久记录created_at的本地自然日限定（不是完成/修改时间），游标保留同样过滤；该既有内部字段不新增对外响应，口径同步文档。
- [x] 追加011仅加三张支撑表/关联；--generate后再运行SQL，不与活跃Prisma SQL进程争用DLL。完整SQL回归覆盖每个查询成功/空态、本人隔离、所有范围拒绝、反馈/记忆撤回、会话失效、并发call与SQL故障回滚；保持300旧基线。
- [x] 新增ChatService可选工具scope纯守卫并接到verifyTask，默认未安装兼容所有既有provider。main只显式开关装配内部工具；实际grant默认空；尚不改变出站工具事件/卡片（Task2）。模块和路由用HTTP测试证明精确internal路径，不绕过全局错误信封。

## Task 2: 七种预览、后端卡片与本人确认

**Files:** 新增backend/src/tools/{previews,execute,cards}.ts（可按域拆分），ToolsService注册七项；ChatService.action、GenerationRunner/protocol、AiChatProvider/auth及必要域事务写helper；新增tools-preview测试和可选真实Python ToolsClient互通夹具/脚本。不得修改AI生产代码；root独占docs。

**Consumes:** Task1真实SQLscope/authority、registry/validator/routes、calls/previews表与纯守卫、现有message_actions、App action confirm/reject、calendar EventOperations/Memory/Activity/Profile/Care域规则。

**Produces:** 完整22工具注册；同call幂等预览；可信preview转卡片；本人确认7类业务写入并同事务终态。模型及真实数据仍关闭，空scope不自动扩大。

- [x] RED覆盖七种preview只产生工具记录、不改任何目标业务；重复call仅一个preview；另一用户/任务/attempt/参数/版本/过期均不能借preview形成action。
```ts
const p=await invoke('preview_care_settings',{daily_limit:2});
expect(await careSettings()).toEqual(before);
// 用真实preview转profile_card，只有后端签发action_id。重复块/调用不重复action。
await confirmAsOwner(action,{version:1,selected_fields:['daily_limit']});
expect((await careSettings()).daily_limit).toBe(2);
```
- [x] 预览保存规范输入/摘要/changes/conflicts/目标快照版本/时区依赖，expiry最多10分钟并界于session。创建/更新日程复用展开/冲突引擎；single/future/all准确保留范围和历史；显式allow_conflict语义不放宽；确认重新检测冲突，出现新冲突且未允许需重预览。
- [x] profile preview只允许ProfilePatch/Choice，不能涉及密码、JWT、第三方授权或feedback_use等隐私开关。字段比较使用规范值；selected_fields只允许所展示字段子集（文档明确profile./interests/goals或平铺规则，与实际changes一致）。确认不覆盖未选字段，相关目标任一冲突拒绝。carePatch字段子集仍满足静默成对约束和registered types/未来暂停。
- [x] memory preview只创建候选元数据，新建或memory_id+version成对更新；本人确认才insert/replace并记录memory版本/日志。不得直接写长期记忆，不伪造API07模型来源；源任务/反馈/关怀权限变化阻止执行。activity_schedule仅本人既有推荐，复用accept/schedule同事务，不完成行动或伪造推荐。
- [x] 只在后端拿到真实preview并校验任务/参数快照后持久action，替换客户端可见block中的action_id/action_version，不信任模型字段。preview只绑定一个有效action；不能复用到别的回答或多个block制造重复执行。text/原快捷动作兼容，未核验卡仍安全降级。
- [x] 支持API11上游tool_start/tool_end有限元数据转换（已登记且scope允许，call_id匹配，不能传参/令牌）；只把获准工具名放Context与taskJWT，范围仍由Task1可信登记，默认[]。现有SSE事件数量/大小/UTF8/终态守卫保留。将合法preview卡接入已有后端Protocol，AI未声明或不支持的能力不伪称已接通。
- [x] App confirm保留原接口/UUID幂等；先验证资源/权限和已选完成回答，再执行冻结输入；重复同键结果稳定，过期/重选/删除/退出不重放失效成功。拒绝只终态化action和preview，不改业务；执行失败回滚全部。完成后清理preview敏感payload，源删除/过期/隐私失效清理未确认payload及旧幂等正文，不生成新的敏感副本。
- [x] SQL回归包括七类确认、局部选择、拒绝、并发确认一次成功、版本竞态、真实冲突、故障触发器整体回滚、删除/重选/取消/权限撤回、迟到流、注销和scope撤销。API12三接口与原App confirm的HTTP端到端覆盖。
- [x] 已裁定本轮不运行可选Python预览互通；以下保留原可选验证说明：独立Python ToolsClient互通检验真实Node端点（随机SQL用户/任务、临时密钥）；若HTTPS标签由测试transport转本机HTTP须明确仅测试协议不验证TLS，生产不放宽HTTPS。不得使普通Node测试要求Python或真实模型。完成默认/build/prisma与完整隔离SQL、既有真实FastAPI文字互通；报告精确计数及未接通范围。

## Task 3: 文档与交付核对（root）

- [x] 更新README/backend说明、API12说明、message-blocks/SSE、数据库设计/字典及integration，原22工具契约不擅自改字段。记录精确开关、身份方向、默认空授权、L3范围、预览与确认规则、实际验证及剩余AI/App交接。
- [x] 按任务独立只读审查再整体验证，重要问题先RED回归修复，最后文档引用/示例/本地链接、所有新文件和staged-equivalent EOF/空白检查。只清理本计划临时目录，保持真实模型及华为关闭。

## 审查后的日期边界细化

T05及T04附带的7/30天基线必须在读取前确认前30个自然日也获授权，不足则403，不缩成伪基线。T07使用学期timezone统一课程与例外日期，相关调课的原日期和完整目标区间均须在grant内，并保留可解释的课程关联。T08及T04原始明细的完整原区间须在grant内，跨出则403，不裁剪后仍沿用原整段数值；既有App查询与日摘要归属口径不变。查询区间可以小于grant区间，范围检查依据grant，不能把合法宽授权误当未授权。

## 实施裁定与代价

1. 范围默认空，仅可信后端内部登记；不新增公开授权/执行端点，不自动授予L3。后续授权界面与授予策略由三方单独接入。
2. 追加011三张持久支撑表，复用message_actions；资料增加内部单调profile_version以识别ABA变化，不改变App响应。后续结构变更继续增量迁移。
3. 健康范围同时绑定授权代次及OAuth scopes摘要，避免刷新收窄后沿用旧权限；不推定任何真实华为字段映射。
4. 任务JWT最长120秒，完成卡片按10分钟/session截止与当前来源/撤权校验；两者分开以支持正常阅读后确认，不延长工具HTTP权限。
5. 基线要求完整前30天授权；课表使用学期时区，其他日期用用户时区；原始区间完整在grant外则拒绝。窄授权可能需要重新取得更宽的明确同意，不自动扩展。
6. T13/T14按持久created_at自然日限制，不代表完成量或修改量；未来调整口径须同步筛选、游标与说明。
7. 预览继承记忆ID、明细与完整日期影响范围；有限授权不执行无界future/all，合法single实例可用且隐藏整条重复规则。范围不足可使用既有App直接操作流程。
8. 七种确认复用域内事务helper，模型无确认权限；不通过模拟App令牌或真实业务写入后回滚来制作预览。已接受的行动沿用原快照，可在未开始/未安排时继续计划。

## 验证与交付记录

- API11提交96defbbbc6a304d25061c3b2faaa0b2bd5f582ac已推送origin/lmk/ai-service-bridge。API12本地分支基线030f8c5纳入61680a1；不修改共享分支、AI生产源码、Android、依赖和前十迁移。
- Task1最初审查发现基线授权窗口、调课目标及原始跨界区间问题，新增10项失败回归后修复，16项相关回归通过；独立复核通过。最终129默认+209 SQL=338项通过。
- Task2审查发现已接受行动被推荐状态校验拦截、七类确认缺少实际业务正向断言。行动回归观察到1失败/4通过，修复后5/5通过；七类SQL均断言真实目标、版本、日志及重放无额外写入，新增已有行动安排与禁止状态回归。
- 最终默认152项通过（24文件），隔离SQL226项通过（19文件，101.01秒），合计378，保留API11原300项。十一迁移首次及重复应用无待执行项，实际schema diff无差异，本轮随机MySQL/Redis容器和匿名卷已清理。74模型；无项目实际库迁移。
- 构建、Prisma validate（虚拟连接配置，仅结构校验）、生成注册表--check、Python生成器Ruff/格式检查通过。既有Node→真实FastAPI发现/双JWT/记忆Schema/文字SSE/拒绝场景再次通过，明确FakeLLM；Python只读ToolsClient原15项通过，可选真实Python预览互通未执行。
- 537处OpenAPI引用、362个示例和328处本地链接检查通过；所有新文件另查EOF/行尾空白，避免仅检查tracked diff遗漏新文件。
- 过程中的两次SQL夹具失败已按实际原因修正：重复系列占用旧冲突测试日期，以及负例重复占用唯一planned_event_id；不改变生产业务规则或削弱断言。
- 整轮审查另发现同一回答多卡批量失效时，旧消息快照可恢复前一张卡片展示；2项单测观察到1失败/1通过，按消息汇总action ID一次性过滤后2/2通过。真实SQL撤权回归覆盖三卡先部分后批量清理、无关文字保留、全部参数/卡片/SSE/幂等副本清除、确认拒绝及重复撤销不恢复；完整回归随之更新为378项。
- 限制：一次既有通知SQL测试等待provider进入超时，后续完整回归未复现，根因未明。保留状态诊断和原断言，不将后续通过描述为已解释该超时。
- 真实模型、华为读取和工具开关继续false，生产任务scope为空。AI当前仅有只读调度，七预览调度/卡片输出、Android真实确认体验、授权策略与生产凭据轮换尚待接入，不把后端自动测试当成三端或真实业务验收。
- 2026-12-22最终整轮审查与针对性复核通过：多卡清理I1已解决，无剩余Critical/Important。Task1与Task2各自审查及修复复核均已通过；整轮新增问题在单次修复批次中完成真实RED→GREEN和SQL验证。本次交付范围仅为独立分支。
- 按授权将代码、测试和文档交付至 GitHub 分支 `lmk/api12-controlled-tools`。仅清理本计划的忽略临时审查目录，实施裁定、测试证据与限制保存在本文及后端说明。
