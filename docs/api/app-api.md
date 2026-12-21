# Android → 安伴后端 · API01–10

[全局字段与鉴权](conventions.md) · [OpenAPI 与逐接口样例](openapi-app.yaml) · [错误处理](error-codes.md)

默认要求当前设备的用户 JWT，标注“免会话”的例外按全局规范校验。标注“幂等”时必传 Idempotency-Key。返回列为 HTTP 状态和统一响应体中的 data 类型。所有示例均为模拟数据。

## 一次课间体验

学生打开 App，说“还有五分钟，想拍照”。先取主会话，再发送下列请求。服务器仅从登录态确定用户。

```http
POST /api/v1/conversations/conv_01/messages HTTP/1.1
Authorization: Bearer <access_token>
Idempotency-Key: 46bb0366-56f8-426c-b3e3-d54a498bb1fb
Content-Type: application/json

{"text":"还有五分钟，想拍照","mode":"queue"}
```

```json
{"code":0,"message":"success","data":{"id":"gen_01","message_id":"msg_01","state":"queued","last_event_id":0},"request_id":"req_01"}
```

订阅 `GET /api/v1/generations/gen_01/stream`。对已校验的活动块，用后端返回的推荐 ID 调用 accept，再用返回的行动 ID 和最新版本调用 start、complete。提交反馈可跳过。不要把 block_id 当作业务 ID。

## API01 账号与认证

| 方法与路径 | 输入 | 返回 data | 行为与约束 |
| --- | --- | --- | --- |
| `POST /api/v1/auth/register` | 免会话 · `Register` | 200 `Session` | 开放注册并登录。验证保留名、同意协议和账号唯一性，只授予普通角色，进入可跳过引导 |
| `POST /api/v1/auth/login` | 免会话 · `Login` | 200 `Session` | 账号按小写匹配，创建新会话并使旧设备登录及推送失效 |
| `POST /api/v1/auth/refresh` | 免会话 · `refresh_token:secret` | 200 `Session` | 校验并轮换刷新令牌，不延长首次登录的绝对期限 |
| `POST /api/v1/auth/logout` | 无 | 200 `Ack` | 撤销当前会话与推送绑定 |
| `GET /api/v1/auth/me` | 无 | 200 `User` | 返回当前身份，拒绝旧会话 |
| `PATCH /api/v1/auth/password` | `old_password:secret, new_password:secret` | 200 `Ack` | 核对旧密码后修改并撤销全部会话 |
| `GET /api/v1/auth/devices` | 无 | 200 `List<Device>` | 按最近活跃时间列出本人设备，采集手机不自动计入 |

## API02 资料与偏好

| 方法与路径 | 输入 | 返回 data | 行为与约束 |
| --- | --- | --- | --- |
| `GET /api/v1/users/me/overview` | 无 | 200 `Overview` | 汇总资料、兴趣、目标、设置、引导及完整度，授权与课表不计分 |
| `GET /api/v1/users/me/profile` | 无 | 200 `Profile` | 查看自愿提供的资料 |
| `PATCH /api/v1/users/me/profile` | 幂等 · `ProfilePatch` | 200 `Profile` | 只更新提交字段，头像须为本人可用文件 |
| `PATCH /api/v1/users/me/onboarding` | 幂等 · `Guide` | 200 `Guide` | 更新引导进度，允许跳过和补填 |
| `GET /api/v1/interests` | 无 | 200 `List<Tag>` | 获取预设兴趣和分类 |
| `GET /api/v1/users/me/interests` | 无 | 200 `List<Tag>` | 查看预设与个人兴趣 |
| `PUT /api/v1/users/me/interests` | 幂等 · `InterestChoice` | 200 `List<Tag>` | 替换本人兴趣，合并同名项 |
| `GET /api/v1/goals` | 无 | 200 `List<Tag>` | 列出预设成长目标 |
| `GET /api/v1/users/me/goals` | 无 | 200 `List<Tag>` | 查看个人成长目标 |
| `PUT /api/v1/users/me/goals` | 幂等 · `GoalChoice` | 200 `List<Tag>` | 替换个人目标，不建立阶段计划 |
| `GET /api/v1/users/me/settings` | 无 | 200 `Settings` | 查看用户偏好与关怀配置 |
| `PATCH /api/v1/users/me/settings` | 幂等 · `timezone?:string, preview?:full/summary/private, push_enabled?:boolean, feedback_use?:boolean` | 200 `Settings` | 更新一般设置，关怀规则通过API10修改 |

## API03 华为授权与同步

基础代码已实施，默认关闭。未获批或配置未齐时授权返回503/12003；没有有效应用授权时同步返回403/12001，有授权但缺少已验证的健康读取/入库适配时返回503/12003。OAuth成功不表示健康记录可读，Grant增加`data_access:unverified`。本轮仅通过测试上游与空分页验证任务流程，未读到真实手环数据。

state为10分钟、一次性且绑定发起安伴会话的随机值，code与error必须且只能提供一个；新流程、退出或异设备登录会使旧回调失效。撤权是安伴本地立即停止处理，未接远端撤权端点。keep/delete清理单可查询，已有导入而无删除适配时明确失败，用户仍可去华为授权管理撤回上游权限。

任务引擎支持7天优先、补齐至30天、分指标重试，手动1分钟/启动15分钟冷却；参数为工程默认，待平台限额验证。每15秒仅恢复已提交queued任务，自动周期读取频率尚待确认。SSE重连返回当前快照，不重放历史事件。详见[运行与验证边界](../../backend/README.md)。

| 方法与路径 | 输入 | 返回 data | 行为与约束 |
| --- | --- | --- | --- |
| `POST /api/v1/huawei/authorize` | 无 | 200 `authorize_url:string, expires_at:date-time` | 发起绑定，授权状态与当前账号绑定 |
| `GET /api/v1/huawei/callback` | 免会话 · 查询 `state:ID, code?:string, error?:string` | 200 `Grant` | 校验一次性状态及回调结果，授权码仅服务端兑换，实际回调参数待实测 |
| `GET /api/v1/huawei/status` | 无 | 200 `Grant` | 查看授权范围与最近同步时间 |
| `DELETE /api/v1/huawei/authorization` | 幂等 · 查询 `history:keep/delete` | 202 `Job` | 立即撤权并使任务失效，明确保留或清理导入数据，返回处理任务 |
| `GET /api/v1/huawei/cleanup/{id}` | 无 | 200 `Job` | 用撤权响应中的任务 ID 查询清理进度，仅需有效的安伴本人会话 |
| `POST /api/v1/health/sync` | 幂等 · `trigger:manual/startup, metrics?:NonEmptyList<metric>` | 202 `Sync` | 创建或复用同步任务，启动时仅在需要时读取 |
| `GET /api/v1/health/sync/status` | 无 | 200 `Sync` | 查询最近一次同步。无记录返回404 |
| `GET /api/v1/health/sync/{id}` | 无 | 200 `Sync` | 查询分指标覆盖范围与失败项 |
| `GET /api/v1/health/sync/{id}/stream` | 无 | 200 `SSE` | 订阅指定任务的进度，可通过任务详情恢复 |
| `GET /api/v1/health/sync/history` | 查询 `cursor?:ID, limit?:positiveInt` | 200 `Cursor<Sync>` | 倒序查看历史同步任务 |

## API04 健康记录

本轮接入应用侧规范化健康记录与自述接口，不安装真实华为读取适配。没有已导入记录时返回明确missing及空列表，不生成示例数据。自述sleep/nap/exercise/energy/fatigue独立存储，不进入穿戴摘要、趋势或基线。

时长对外为min、内部为秒，心率bpm、步数steps。日期按用户设置时区解释，含首尾日；范围最多366天，列表默认20/最多100，单次统计最多50000条明细，超限明确13001。游标绑定本人、指标、日期过滤及查询时区，改变条件须重新分页。1y窗口为365个自然日。小时粒度仅支持最多31天的心率点样本，按当地日界开始的实际经过小时分桶；其他小时请求返回13001。

睡眠按醒来日计；心率日值为样本均值；步数和活动仅加总不重叠的有效区间，跨日累计不按匀速拆分。缺结束时间的记录仍在起始日可见，统计不可比，不被静默忽略。覆盖窗口未知时partial，区间不可靠或冲突时incomparable，省略无法确认的数值。周/月返回aggregation：睡眠有效日均值、心率样本量加权均值、步数/活动有效日合计；缺日或非完整周/月保留partial。

7/30天基线排除对比日，valid_days仅统计有有效值且查询窗口完整的自然日。完整窗口才返回描述性mean，涨跌/稳定阈值尚未确认，label不作判断；当天步数和活动不使用历史全天mean冒充同截止时刻比较。没有数据missing，样本不足insufficient_data。

订正先核对本人来源、指标和Reading.version，保存独立原值与当前订正引用；replace/invalid/note互斥，计数/心率为整数，时长最多四位小数，不能超出已知区间。新订正替代旧订正，撤销当前订正恢复原值；被替代或已归档的原始记录返回13002。Correction.current区分当前与历史，record_version为该次变更完成时版本，应通过明细重查当前版本。订正与缓存失效同事务。手动记录删除后正文物理清除，创建幂等快照改为删除标记，旧创建键返回409，不能重放已删除正文。

| 方法与路径 | 输入 | 返回 data | 行为与约束 |
| --- | --- | --- | --- |
| `GET /api/v1/health/overview` | 查询 `date?:date` | 200 `Health` | 获取指定自然日的有效摘要与来源 |
| `GET /api/v1/health/summaries` | 查询 `start_date:date, end_date:date` | 200 `List<Health>` | 按日查询，缺失值不填零 |
| `GET /api/v1/health/baselines` | 查询 `date:date, metric:Metric` | 200 `List<Baseline>` | 查询不含对比日的7天和30天基线 |
| `GET /api/v1/health/trends` | 查询 `metric:Metric, range?:RangePreset, start_date?:date, end_date?:date, granularity?:Granularity` | 200 `Trend` | 预设窗口与自定义日期二选一，返回实际统计粒度 |
| `GET /api/v1/health/sleep` | 查询 `start_date:date, end_date:date, cursor?:ID, limit?:positiveInt` | 200 `Cursor<Reading>` | 查询睡眠明细，区分设备值、纠正值与无效标记 |
| `GET /api/v1/health/heart-rate` | 查询 `start_date:date, end_date:date, cursor?:ID, limit?:positiveInt` | 200 `Cursor<Reading>` | 查询心率明细，区分设备值、纠正值与无效标记 |
| `GET /api/v1/health/steps` | 查询 `start_date:date, end_date:date, cursor?:ID, limit?:positiveInt` | 200 `Cursor<Reading>` | 查询步数明细，区分设备值、纠正值与无效标记 |
| `GET /api/v1/health/activities` | 查询 `start_date:date, end_date:date, cursor?:ID, limit?:positiveInt` | 200 `Cursor<Reading>` | 查询活动明细，区分设备值、纠正值与无效标记 |
| `POST /api/v1/health/corrections` | 幂等 · `CorrectionInput` | 200 `Correction` | 校验原记录版本与指标，保留原值并重算摘要 |
| `GET /api/v1/health/corrections` | 查询 `cursor?:ID, limit?:positiveInt` | 200 `Cursor<Correction>` | 查看纠正历史 |
| `GET /api/v1/health/corrections/{id}` | 无 | 200 `Correction` | 查看纠正详情 |
| `POST /api/v1/health/corrections/{id}/revoke` | 幂等 · `Version` | 200 `Correction` | 撤销本人纠正并重算，原始明细已归档时提示不可重建 |
| `POST /api/v1/health/manual-records` | 幂等 · `ManualInput` | 200 `Manual` | 手动补录，标明自述来源，不写入穿戴基线 |
| `GET /api/v1/health/manual-records` | 查询 `start_date:date, end_date:date, cursor?:ID, limit?:positiveInt` | 200 `Cursor<Manual>` | 独立查询手动记录，与设备补传并存 |
| `DELETE /api/v1/health/manual-records/{id}` | 幂等 · 无 | 200 `Ack` | 删除本人手动记录并清理关联缓存 |

## API05 课表与个人日程

十八个入口已实现基础能力，仅在独立临时库验证。所有资源绑定本人当前会话；写入UUID幂等，先锁本人、重验会话，再在同一事务比较学期/日程版本及保存变更记录。课程写入的version是学期聚合版本。查询日期成对提交、含首尾自然日，最多366天；课程和日程按声明时区展开，时刻存UTC，相邻区间不冲突。

学期最多52周、24节，starts_on为教学第1周起点；weekday为周一1至周日7。课程最多32时段、周数不得超出学期。带日期GET课表增加occurrences；CourseItem增加version。调停课可用schedule_index从0定位course.times，同日多次课时必须指定，避免误改其他课次。

个人日程支持daily/weekly；weekly省略weekdays时使用起始星期，until省略表示持续重复。单次最长7天，单次展开最多20000实例。重复保持当地墙钟，夏令时重叠选较早时刻，不存在的时刻返回422/14003，allow_conflict不能跳过时间校验。写入冲突检查最多覆盖起点后366个自然日，并覆盖末次跨日实例尾部；Event.checked_until说明已检查的实例日期截止，不保证无限未来。GET实例及single修改返回occurrence_date，标识原实例日期而非改动后日期。future拆分并迁移后续例外，新规则不能承载时409；删除保留已开始历史，同时移除尚未开始的移动例外。提醒目前仅保存配置与更新代次，尚无实际投递。

空档仅是候选。建议优先morning/afternoon/evening显式偏好，随后提供其他候选，不创建日程。场景仅依据真实课次、日程与关怀设置；空学期仍unknown，上课muted=true，不从标题猜测考试或自习。

截图识别生产适配器尚未接入，POST recognize默认503/20001且不造任务。基础队列仅在注入识别器后工作；临时测试使用测试替身。图片元数据须本人ready、purpose=timetable、未过期，支持JPEG/PNG/WebP，最多10张、每张10MiB、合计40MiB；实际文件上传和本体验证仍待API06。草稿24小时过期、最多3次尝试、单次上游超时30秒，运行前后核验会话、文件、学期版本与尝试代次。只生成字段问题、可验证冲突和diff，不直接写课表。

Import.version为识别时base_version；确认须当前版本相同。草稿新课ID为new:UUID；已有课程只能用本人课程ID。merge保留未列课程；replace也不自动删除，只有显式remove_ids列出的预览absent课程才移除，merge不接受删除。个人日程保持。导入和文件引用释放同事务，过期草稿正文与文件引用定时清理。

| 方法与路径 | 输入 | 返回 data | 行为与约束 |
| --- | --- | --- | --- |
| `GET /api/v1/semesters` | 无 | 200 `List<Term>` | 列出学期和作息 |
| `POST /api/v1/semesters` | 幂等 · `TermInput` | 200 `Term` | 建立学期，检查节次顺序及周数 |
| `GET /api/v1/timetable` | 查询 `semester_id:ID, start_date?:date, end_date?:date` | 200 `Table` | 返回指定学期课程、例外与课表版本 |
| `POST /api/v1/courses` | 幂等 · `CreateStudent` | 200 `CourseItem` | 按当前课表版本添加课程 |
| `PATCH /api/v1/courses/{id}` | 幂等 · `course:Course, version:positiveInt` | 200 `CourseItem` | 修改课程并递增课表版本 |
| `DELETE /api/v1/courses/{id}` | 幂等 · 查询 `version:positiveInt` | 200 `Ack` | 删除指定课程并重新计算空档 |
| `POST /api/v1/timetable/exceptions` | 幂等 · `Exception` | 200 `Table` | 新增或更新调课、停课或补课例外 |
| `POST /api/v1/timetable/recognize` | 幂等 · `semester_id:ID, file_ids:NonEmptyList<id>` | 202 `Import` | 启动识别，图片须已校验且未超动态限制 |
| `GET /api/v1/timetable/imports/{id}` | 无 | 200 `Import` | 返回识别草稿、低置信字段、冲突与增删改差异 |
| `POST /api/v1/timetable/import` | 幂等 · `import_id:ID, version:positiveInt, mode:merge/replace, courses:List<CourseItem>, remove_ids?:List<ID>, confirmed:true` | 200 `Table` | 提交已校对最终清单，版本冲突拒绝，缺失课程不自动删除，保留个人日程 |
| `GET /api/v1/personal-events` | 查询 `start_date:date, end_date:date` | 200 `List<Event>` | 展开范围内日程并应用例外 |
| `POST /api/v1/personal-events` | 幂等 · `ScheduleInput` | 200 `Event` | 创建日程，重叠须显式确认 |
| `PATCH /api/v1/personal-events/{id}` | 幂等 · `EventUpdate` | 200 `Event` | 按本次、未来或全部范围修改，更新提醒代次，投递待接入 |
| `DELETE /api/v1/personal-events/{id}` | 幂等 · 查询 `scope:single/future/all, occurrence_date:date, version:positiveInt` | 200 `Ack` | 按范围删除并保留已发生历史 |
| `POST /api/v1/schedules/check-conflicts` | `start:date-time, end:date-time, exclude_event_id?:ID` | 200 `Conflict` | 仅检测冲突和备选时段 |
| `GET /api/v1/schedules/free-time` | 查询 `date:date, min_duration_minutes?:positiveInt` | 200 `List<Period>` | 计算候选空档，不推断本人一定有空 |
| `POST /api/v1/schedules/suggestions` | `date:date, duration_minutes:positiveInt, preferences?:List<s>` | 200 `List<Period>` | 按场景排序备选，不直接创建日程 |
| `GET /api/v1/schedules/current-scene` | 无 | 200 `Scene` | 返回当前场景与免打扰标志 |

## API06 对话、生成与文件

现有23个入口和受控文件本体读取基础已实施。列出对话时建立唯一main，main可清空但不可删/改名；主题最多100个、标题1–128字。消息分页按seq倒序，默认20、上限100；游标必须同一本人会话。用户文字最多16000字，附件只接受本人ready且purpose=chat的JPEG/PNG/WebP，最多10张/40MiB。所有写入UUID幂等，先锁本人、核验当前会话再修改；版本冲突409/15005。

POST受理创建用户消息、助手版本和持久任务，202只表示受理。生产ChatProvider未安装，任务最终failed/20001，不捏造回答；详情error_code说明失败。每会话串行，queue等待，interrupt取消既有在途任务，最多20个本人在途任务。Worker生成前后核对发起会话、源版本及会话内容代次。上游已运行不自动重试，进程中断或超时保留有效片段并失败，由本人重新生成；仅未运行的队列投递可恢复。

回答最多64000字/64块、2000上游事件、1MiB重放载荷。每次生成保留独立回答version_no，完成后唯一选中；重生成失败不替换旧答案，重选只影响后续上下文。上下文按原提问顺序配对当前选中回答，不按后来生成的回答时间错排。只可编辑最近本人提问；源变化使旧答案和待执行卡失效。清空/删除清除正文、附件、摘要、事件和幂等正文副本，独立已确认业务保持。删除上下文时取消同会话在途生成，阻止旧上下文迟到复现。

SSE使用SQL持久generation_events，事件与消息/任务同事务，24小时重放窗口；Last-Event-ID只恢复，不启动新任务。过期旧游标410/15003，任务详情仍可读取最终结果。断线不等于取消；取消保留有效片段并标interrupted。每次读取重验当前用户会话，慢客户端逐条等待drain，10秒仍无法排空关闭连接，可之后续传。

当前仅校验text及受限suggested_actions（view_timetable/view_health/edit_profile）。工具预览、健康依据、活动落库和记忆/反馈能力未接入时，相关块降级为固定文本，不给模型伪造action_id/recommendation_id的机会。message-actions拒绝能保存，确认尚无API12执行器，明确503/20001且不改业务或卡片状态；不能描述成已支持AI操作日程、记忆或偏好。

文件当前仅local模式，COS适配未接入。prepare得到15分钟、会话绑定的二进制上传URL；按返回headers用POST上传原始字节，无须另传JWT，不能改签名或file_id。complete才真实检查字节数、解码格式、最多40M像素及非动画JPEG/PNG/WebP，单张10MiB，不能只信Content-Type。未完成对象24小时过期；ready默认无过期，不因临时上传许可失效删除聊天附件。keep_original为保留偏好，自动归档/压缩策略尚未启用。

GET access返回5分钟受控本体URL，`GET /api/v1/files/{id}/content?access_token=...`返回图片二进制；每次校验当前会话，退出/换设备失效。不公开静态目录。删除先检查头像、消息、课表导入和通用引用，仍引用时409；先标pending_delete，物理失败可恢复扫描，不返回读取已删本体。上传未提交的暂存文件和过期无引用对象按批恢复清理。测试目录、对象及SQL夹具均独立临时创建，不提交真实图片。

| 方法与路径 | 输入 | 返回 data | 行为与约束 |
| --- | --- | --- | --- |
| `GET /api/v1/conversations` | 查询 `cursor?:ID, limit?:positiveInt` | 200 `Cursor<Topic>` | 返回主陪伴会话与本人主题 |
| `POST /api/v1/conversations` | 幂等 · `title:string` | 200 `Topic` | 创建独立主题 |
| `PATCH /api/v1/conversations/{id}` | 幂等 · `title:string, version:positiveInt` | 200 `Topic` | 修改主题标题 |
| `DELETE /api/v1/conversations/{id}` | 幂等 · 查询 `version:positiveInt` | 200 `Ack` | 仅删除主题及其消息，保留独立确认的记忆 |
| `GET /api/v1/conversations/{id}/messages` | 查询 `cursor?:ID, limit?:positiveInt` | 200 `Cursor<Message>` | 查询历史消息和回答版本 |
| `DELETE /api/v1/conversations/{id}/messages` | 幂等 · 查询 `version:positiveInt` | 200 `Ack` | 清空历史与摘要，保留会话 |
| `POST /api/v1/conversations/{id}/messages` | 幂等 · `PostMessage` | 202 `Generation` | 创建消息和生成任务，同会话排队或显式中断 |
| `PATCH /api/v1/messages/{id}` | 幂等 · `version:positiveInt, text?:string, file_ids?:List<id>` | 202 `Generation` | 仅编辑最近本人消息，旧卡片与摘要失效并重新生成 |
| `DELETE /api/v1/messages/{id}` | 幂等 · 查询 `version:positiveInt` | 200 `Ack` | 删除指定消息，处理依赖摘要及未执行卡片 |
| `POST /api/v1/messages/{id}/regenerate` | 幂等 · 无 | 202 `Generation` | 保留原版本，生成新回答，已执行动作不重放 |
| `POST /api/v1/messages/{id}/select` | 幂等 · `Version` | 200 `Message` | 选定回答版本，后续只引用该版本 |
| `GET /api/v1/generations/{id}` | 无 | 200 `Generation` | 查询任务状态和持久化结果 |
| `GET /api/v1/generations/{id}/stream` | 无 | 200 `SSE` | 按事件序号续传，不重新调用模型 |
| `POST /api/v1/generations/{id}/cancel` | 幂等 · 无 | 200 `Generation` | 取消排队或运行任务，保留已输出有效片段 |
| `POST /api/v1/message-actions/{id}/confirm` | 幂等 · `CardDecision` | 200 `Ack` | 复核归属、版本和时效，按所选字段执行已保存的提案 |
| `POST /api/v1/message-actions/{id}/reject` | 幂等 · `Version` | 200 `Ack` | 拒绝卡片，之后不可执行 |
| `GET /api/v1/files/config` | 无 | 200 `List<UploadConfig>` | 获取每种用途的动态数量、大小、格式与保留规则 |
| `POST /api/v1/files/prepare` | 幂等 · `Prepare` | 200 `Upload` | 校验用途后返回本地或COS上传目标 |
| `POST /api/v1/files/upload` | `binary` | 200 `file_id:ID` | 本地分支上传文件本体，直传COS跳过本步 |
| `POST /api/v1/files/complete` | 幂等 · `file_id:ID` | 200 `File` | 复核归属、实存大小、类型和用途，成功后才可引用 |
| `GET /api/v1/files/{id}` | 无 | 200 `File` | 查询文件元数据 |
| `GET /api/v1/files/{id}/access` | 无 | 200 `Access` | 返回短期受控访问URL |
| `GET /api/v1/files/{id}/content` | 查询 `access_token:string`，由access返回 | 200 图片二进制 | 绑定本人当前会话的短期许可，不能当作公共静态链接 |
| `DELETE /api/v1/files/{id}` | 幂等 · 无 | 200 `Ack` | 存在其他业务引用时拒绝直接删除 |

## API07 记忆与画像

本轮沿用十个既定入口。资料、兴趣、目标和作息继续由API02管理；这里保存本人明确确认的长期或限时记忆，不自动生成另一份画像。所有接口需本人当前JWT，写入UUID幂等并核对版本；候选和冲突均不可跨用户读取，不返回聊天原文跳转。

MemoryInput为完整内容：category去首尾空白1–40字、content 1–2000字；填写valid_until须是未来有效时刻，省略表示长期。手动录入source=manual，主动修改source=edit；聊天候选确认后source=chat。列表分页默认20、最多100。到期记忆可由本人查看及主动修改，生成上下文只使用active且尚未到期的确认记忆；删除后正文清除且不可读取。

候选只由服务端可信来源建立，不提供任意user_id或公开候选写入入口。聊天来源须关联本人已完成且选中的回答，核对原提问、回答版本及发起任务；生产AI提取尚未接入时不会制造候选。候选默认7天有效，不晚于提议记忆的截止。确认可编辑后保存；拒绝、失效、到期或已确认后清除候选正文。

有target_id的候选须通过冲突裁定，不能用普通confirm绕过。冲突id复用候选id；replace采用候选内容，merge必须本人提交merged_content，keep保留原记忆并拒绝候选，defer只暂缓且提升候选版本。目标变化同时使旧候选预览版本失效，客户端重新获取双方内容后再裁定，不覆盖期间发生的修改。

删除/到期后清理相关候选、摘要和幂等正文副本，旧来源不能再次自动提议恢复；重新生成旧问题不视为新的用户表达。其他独立确认记忆保持。任务生成使用有效记忆快照，并在片段提交前检查版本与截止，旧快照失效后不再接受迟到输出。API09已补反馈来源守卫；向量索引、真实AI提取及API12工具预览仍待接入。

| 方法与路径 | 输入 | 返回 data | 行为与约束 |
| --- | --- | --- | --- |
| `GET /api/v1/memories` | 查询 `page?:positiveInt, page_size?:positiveInt` | 200 `Page<Memory>` | 分页查看记忆来源类型和确认时间，不提供原文跳转 |
| `GET /api/v1/memories/{id}` | 无 | 200 `Memory` | 查询本人记忆 |
| `POST /api/v1/memories` | 幂等 · `MemoryInput` | 200 `Memory` | 主动录入长期或限时记忆 |
| `PATCH /api/v1/memories/{id}` | 幂等 · `version:positiveInt, entry:MemoryInput` | 200 `Memory` | 更新内容和有效期，原索引失效 |
| `DELETE /api/v1/memories/{id}` | 幂等 · 查询 `version:positiveInt` | 200 `Ack` | 删除记忆并立即阻止继续检索 |
| `GET /api/v1/memories/candidates` | 查询 `page?:positiveInt, page_size?:positiveInt` | 200 `Page<Candidate>` | 查询待确认提案 |
| `POST /api/v1/memories/candidates/{id}/confirm` | 幂等 · `version:positiveInt, entry?:MemoryInput` | 200 `Memory` | 逐条确认，允许编辑后保存 |
| `POST /api/v1/memories/candidates/{id}/reject` | 幂等 · `Version` | 200 `Ack` | 拒绝写入，清除候选正文 |
| `GET /api/v1/memories/conflicts` | 查询 `page?:positiveInt, page_size?:positiveInt` | 200 `Page<MemoryConflict>` | 查询候选与当前记忆的冲突 |
| `POST /api/v1/memories/conflicts/{id}/resolve` | 幂等 · `Resolution` | 200 `Ack` | 按选择替换、合并、保留或暂缓，合并须确认最终文本 |

## API08 兴趣探索与行动

本轮按二十个既定入口实现。活动库提供版本化参考模板；确定性模板筛选会说明来源，不冒充AI理解或生成。生产AI推荐尚未接入，自由描述需要模型时明确503/20001；不满足条件可返回空数组，不忽略用户约束。候选最多5条、24小时有效，保留内容、推荐理由、类别和方向快照；方向只依据明确兴趣及目录映射，不推断情绪或疾病。

所有资源仅本人当前JWT可见，写入UUID幂等。每个推荐最多建立一个行动；明确skip才记录跳过，无响应到期不当作不喜欢。收藏不等于接受或完成，取消收藏不删除已安排日程。已接受行动独立于原推荐TTL，过期推荐不能新接受，但不会让已接受实例失去开始、恢复或完成权限。

安排须本人确认起止时间、时区及allow_conflict，复用API05冲突计算，日程、行动、状态日志和幂等同事务。已经安排或开始的实例不能被无版本请求覆盖；当前未接提醒投递。接受、安排及重试不会重复创建行动或日程。

start首次开始、pause暂停、resume恢复；只有显式switch_from和switch_version匹配当前行动，才可原子暂停旧行动并启动目标。同用户最多一个running。实际时长来自服务端有效计时片段，暂停期间不计；预计时长不替代实际值，到点不自动完成。complete需confirmed=true，未计时直接确认的实际时长为0；cancel为中止，不计入完成，终态不可重新开始。

完成可附最多2000字说明及本人ready用途匹配图片（最多10张、合计40MiB），由文件引用保护。完成记录及徽章去重保存，重试不重复计数。成长只统计本人真实completed记录、实际时长及当前时区下的完成自然日，不把收藏、接受、跳过或中止计作完成。当前仅有首次本人确认完成徽章，不新增连续打卡或健康评分。

upcoming列出accepted待执行，current只返回running、无则404；history保留所有非running实例以恢复暂停或待执行状态。Action可补充活动快照、计划分钟和完成记录，收藏可补充推荐快照。API09已接反馈存储与授权守卫；真实模型生成、华为数据辅助和业务消息卡片仍待接入，通知按API10范围推进。

| 方法与路径 | 输入 | 返回 data | 行为与约束 |
| --- | --- | --- | --- |
| `GET /api/v1/activities/categories` | 无 | 200 `List<Tag>` | 查看活动类别 |
| `GET /api/v1/activities/templates` | 查询 `category_id?:ID, page?:positiveInt, page_size?:positiveInt` | 200 `Page<Template>` | 自主浏览活动库 |
| `POST /api/v1/activities/recommendations` | 幂等 · `Filters` | 200 `List<Rec>` | 按条件混合推荐已有、关联及新兴趣，数量受约束 |
| `POST /api/v1/recommendations/{id}/accept` | 幂等 · `planned_minutes?:positiveInt` | 200 `Action` | 接受有效推荐，可调整时长 |
| `POST /api/v1/recommendations/{id}/skip` | 幂等 · 无 | 200 `Rec` | 明确跳过，未响应不记为跳过 |
| `POST /api/v1/activities/favorites` | 幂等 · `recommendation_id:ID` | 200 `Favorite` | 收藏不计入行动完成 |
| `GET /api/v1/activities/favorites` | 查询 `page?:positiveInt, page_size?:positiveInt` | 200 `Page<Favorite>` | 查看本人收藏 |
| `DELETE /api/v1/activities/favorites/{id}` | 幂等 · 无 | 200 `Ack` | 取消收藏，不影响已安排日程 |
| `POST /api/v1/recommendations/{id}/schedule` | 幂等 · `start:date-time, end:date-time, timezone:string, reminder_minutes?:nonnegativeInt, allow_conflict:boolean` | 200 `Action` | 确认后建立日程和待执行行动，返回关联ID |
| `GET /api/v1/actions/upcoming` | 查询 `cursor?:ID, limit?:positiveInt` | 200 `Cursor<Action>` | 查看已安排且未执行的行动 |
| `GET /api/v1/actions/current` | 无 | 200 `Action` | 查询计时中的唯一行动，无则404 |
| `GET /api/v1/actions/history` | 查询 `cursor?:ID, limit?:positiveInt` | 200 `Cursor<Action>` | 倒序查询行动历史 |
| `GET /api/v1/actions/{id}/progress` | 无 | 200 `Action` | 恢复行动状态及有效累计秒数 |
| `POST /api/v1/actions/{id}/start` | 幂等 · `version:positiveInt, switch_from?:ID, switch_version?:positiveInt` | 200 `Action` | 首次开始，显式切换时原子暂停旧行动 |
| `POST /api/v1/actions/{id}/pause` | 幂等 · `Version` | 200 `Action` | 暂停并冻结有效时长 |
| `POST /api/v1/actions/{id}/resume` | 幂等 · `version:positiveInt, switch_from?:ID, switch_version?:positiveInt` | 200 `Action` | 恢复计时，切换前核对旧行动 |
| `POST /api/v1/actions/{id}/complete` | 幂等 · `version:positiveInt, confirmed:true, note?:string, file_ids?:List<id>` | 200 `Action` | 本人确认完成并结算有效时长，穿戴记录仅辅助 |
| `POST /api/v1/actions/{id}/cancel` | 幂等 · `Version` | 200 `Action` | 中止且不计入完成 |
| `GET /api/v1/achievements` | 查询 `page?:positiveInt, page_size?:positiveInt` | 200 `Page<Badge>` | 获取成就与获得时间 |
| `GET /api/v1/growth/overview` | 无 | 200 `Growth` | 按实际完成记录统计次数、时长、活跃天数和类别 |

## API09 行动反馈

本轮沿用六个既定入口。反馈是自愿记录，不改变行动完成状态、计时或徽章；只有本人已completed/cancelled行动可从action路径反馈，推荐路径仅允许明确skipped。未接受或未响应到期不能伪装成已完成或已跳过，outcome由服务端读取。

rating可选1–4，tag_ids最多20个唯一已知原因，text去首尾空白1–2000字；至少一项实质反馈，allow_personalization须显式布尔。PATCH entry完整替换，省略值清除。每推荐一份有效反馈，重复新key应通过修改接口处理；删除后可用新key明确重建并递增版本，旧key不能恢复旧正文。历史只列本人未删反馈，倒序游标默认20、最多100。

总设置feedback_use与逐条allow_personalization同时为true，反馈才可参与分析和后续个性化；默认关闭仍可保存和查看反馈。修改、删除或撤回授权使旧分析、待确认来源候选、相关摘要及旧幂等正文副本失效，迟到结果提交前重新核验。已独立确认的记忆和已接受的行动保持独立管理。

生产AI分析器尚未安装，不编造分类、追问或偏好。内部分析严格区分temporary/preference/environment/time/quality，只有preference可形成API07候选，仍须本人确认；追问可忽略，本轮不自动投递。聊天与推荐适配器只获得仍有效授权的近期反馈，生成逐片段及异步推荐提交前核对版本，撤回后不继续复用旧反馈历史或生成未接受的派生推荐。

| 方法与路径 | 输入 | 返回 data | 行为与约束 |
| --- | --- | --- | --- |
| `POST /api/v1/actions/{id}/feedback` | 幂等 · `FeedbackInput` | 200 `Feedback` | 完成或中止后自愿反馈，可跳过追问 |
| `POST /api/v1/recommendations/{id}/feedback` | 幂等 · `FeedbackInput` | 200 `Feedback` | 仅记录明确跳过的原因 |
| `GET /api/v1/feedback/tags` | 无 | 200 `List<Tag>` | 列出可选原因 |
| `GET /api/v1/feedback/history` | 查询 `cursor?:ID, limit?:positiveInt` | 200 `Cursor<Feedback>` | 查询反馈历史 |
| `PATCH /api/v1/feedback/{id}` | 幂等 · `version:positiveInt, entry:FeedbackInput` | 200 `Feedback` | 更新原反馈并使旧分析失效 |
| `DELETE /api/v1/feedback/{id}` | 幂等 · 查询 `version:positiveInt` | 200 `Ack` | 删除关联标签和分析，停止基于该反馈的后续个性化 |

## API10 通知与关怀

沿用十个既定入口，通知均由服务端可信业务来源建立，不提供App任意发布通知、指定其他user_id或直接生成关怀的接口。通知查询只返回本人未删除记录，按created_at/id倒序；游标须属于本人当前分类，默认20条、最多100条。五类未读之和为total，同一关怀在主对话与消息中心只计一次。

关怀正文以有效关联聊天消息为准，通知保留安全提示；删除提醒不删除对话，删除聊天后通知不能继续恢复原文或提供失效跳转。read/read-all在同事务同步关联消息已读，不把后台列表GET当作用户已经阅读。写入继续使用本人当前JWT与UUID幂等键，外人资源404，旧事件或旧键不能复活删除的通知。

Care与API02的settings.care使用同一user_settings，默认关闭；显式关闭也表示完成关怀设置。CarePatch仅修改提交字段，types最多20个唯一已注册类型；daily_limit/min_gap_min允许0。免打扰起止同时提交、同时为null或均为有效HH:mm，起止相同不形成静默区间；paused_until可用null清除。更改设置使待投递旧关怀失效，重新开启不补发旧任务。

关怀遵循规则初筛、事务外AI评估与生成、发送前再次复核。缺适配器时不编造关怀或标记发送成功，AI返回send=false不再生成。额度、间隔、用户时区、课表/静默日程、来源版本、有效期及当前授权均由后端检查；关怀暂停不阻断用户主动对话，明确的日程提醒独立于关怀额度。

关怀使用真实主对话消息，不制造用户提问或普通生成任务。用户直接回复时，后续Chat历史按seq纳入仍有效的关怀；任务持续核验引用来源，消息清除、来源变化或授权撤回后不继续使用旧关怀上下文。当前只校验文本关怀块，不自动执行卡片、日程或偏好写入。

系统推送只绑定当前有效会话和当前设备，令牌在服务端独立加密，不回显。每次投递及重试前重验绑定代次、会话、开关、预览等级和消息时效；失败重试不重复创建站内通知。生产AI、推送渠道和实际触发源的接通状态见后端运行说明，不因接口存在而视为手机通知已经可用。

| 方法与路径 | 输入 | 返回 data | 行为与约束 |
| --- | --- | --- | --- |
| `GET /api/v1/notifications` | 查询 `category?:Category, cursor?:ID, limit?:positiveInt` | 200 `Cursor<Notice>` | 查询时间流，关怀关联主对话消息 |
| `GET /api/v1/notifications/unread-count` | 无 | 200 `Unread` | 返回全局与五类未读数，关怀去重 |
| `GET /api/v1/notifications/{id}` | 无 | 200 `Notice` | 校验本人归属后返回跳转信息 |
| `POST /api/v1/notifications/{id}/read` | 幂等 · 无 | 200 `Ack` | 同步关联消息的已读状态 |
| `POST /api/v1/notifications/read-all` | 幂等 · `category?:Category` | 200 `Ack` | 未指定分类则全部标为已读 |
| `DELETE /api/v1/notifications/{id}` | 幂等 · 无 | 200 `Ack` | 删除提醒，保留对话 |
| `POST /api/v1/push/devices` | `Push` | 200 `PushBinding` | 返回`changed:boolean,id:ID`，id为绑定记录ID，同会话/通道重复注册保持一致 |
| `DELETE /api/v1/push/devices/{id}` | 幂等 · 无 | 200 `Ack` | 使用注册返回的绑定记录ID解绑，不能用登录设备ID替代 |
| `GET /api/v1/care/settings` | 无 | 200 `Care` | 读取与个人设置共用的关怀配置 |
| `PATCH /api/v1/care/settings` | 幂等 · `CarePatch` | 200 `Care` | 更新类型、频率、暂停与免打扰，复核待投递任务 |

## 关键边界与验收点

| 范围 | 联调时检查 |
| --- | --- |
| 账号 | 用户名 4–32 位，英文字母开头，后续仅英文字母、数字、下划线。统一小写、排除保留名。公开编号与数据库主键分开。登录后允许跳过资料、兴趣、目标、授权、课表、关怀设置 |
| 资料 | overview 用于展示，各模块独立修改。建议只有用户主动选择时记录反馈个性化授权。AI 只能提议修改基本资料、兴趣、目标、作息及关怀设置，不得直接写入。关闭关怀同样算已设置 |
| 授权 | 处理 state 与 code 或 error 二选一。回调只报告结果，不向 App 暴露上游令牌。撤权 history 必填，keep 受平台实际要求约束。两种模式均立即停止读取，清理任务结果见下文 |
| 同步 | 首批近 7 天，后台补齐至近 30 天，之后增量。手动、启动和后台定时共用同一调度；按指标独立推进。部分成功时展示有效范围，未授权项跳过，临时失败才重试 |
| 健康 | Metric 包含 sleep_duration、heart_rate、steps、activity_duration。RangePreset 支持 1d、7d、30d、90d、1y，或成对传起止日。Granularity 支持 auto、hour、day、week、month。按实际留存能力聚合，无法重建则拒绝。invalid 标记无效、replace 须同单位数值、note 须说明。自述补录与设备纠正分开 |
| 课表 | 低置信字段须核对。导入提交草稿内稳定行号及校对结果，merge 保留未出现课程，replace 先明确展示待移除项并取得用户确认。任何版本冲突重新预览。课表变更不删除个人日程 |
| 日程 | 范围 single、future、all 均以原课次当地日期定位。若冲突，先查询替代时段，再由用户明确允许重叠或更改时间。保留冲突仍执行免打扰，日程提醒不占关怀额度 |
| 对话 | 文本或非空图片至少一项。每会话只运行一个任务，queue 排队，interrupt 请求优先中断。最近本人消息可编辑。回答版本只选一个，不建历史分支。旧卡片不能因切换版本重复执行。详见 [SSE](sse-protocol.md) |
| 文件 | 先取动态限制，再 prepare。本地按返回的upload_url、method和headers发送原始二进制，保留URL中的file_id/upload_token，不附加业务JWT；COS按返回的短期授权目标直传。两者都须complete。头像裁剪不留原图，课表导入后清理临时图，聊天按选择，作品可保留，反馈默认压缩。临时读取URL不能当作持久文件标识 |
| 记忆 | 候选需确认，valid_until 缺省代表长期。冲突处理 replace、merge、keep、defer，合并必须提供最终文本。当前明确要求优先，其次为日程环境、获准近期反馈、长期记忆、基础偏好 |
| 行动 | 自动推荐、浏览和条件生成并存。熟悉、关联与探索类型受时间限制。切换传 switch_from 与 switch_version，两者必须成对。暂停时长不计。穿戴和计时器均不能代替用户确认 |
| 反馈 | 仅实际完成、中止、明确跳过可反馈。至少一项评价、标签或文字。评分按 1 不喜欢至 4 很喜欢递增。拒绝或删除后停止使用该反馈，不自动覆盖已单独确认的偏好 |
| 通知 | Category 取 care、schedule、activity、achievement、system。站内与主对话关联同一关怀，未读只计一次。预览 full 完整、summary 简略（默认）、private 仅提示有消息。系统权限仍优先 |

## 常见失败分支

失效会话处理 10001，新设备挤下线处理 10002。课表版本过期、行动切换冲突和失效卡片均先重新读取，不能自动强制提交。文件校验失败不进入对话。同步或生成任务即使断流也先查状态，避免重复创建。
