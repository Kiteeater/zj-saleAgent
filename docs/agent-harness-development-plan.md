# Agent Harness 开发任务｜从一条原话到可撤销的整理

按[设计与评测口径](agent-harness-design.md)交付，沿用 [KV 任务清单](knowledge-vault-development-plan.md) 的存储与恢复约定。基线 main 690a50c。B/B/C 已定，下面是推荐排期、接口和待验收项。任务按使用场景交付，每项包含服务、页面、失败路径和证据。首批只在隔离库开放，全部 P0 通过才切存量。

**首批 AH-01 → AH-02 → AH-03 → AH-04**。在甲项目开两个会话，询问「客户要求何时回复」，回到原句，再导入带预算冲突的材料，看到独立项发布、预算待确认。首批只支持单项目和原话核实，未完成的裁决按钮禁用，未决项保留。后续先补完整裁决，再放开跨项目与存量切换。

约定 S 为 `apps/server/src`，W 为 `apps/web/src`，路由省略 /api。新增契约统一进 [shared](../packages/shared/src/schemas.ts)，Hono [app.ts](../apps/server/src/app.ts) 经 [api.ts](../apps/web/src/lib/api.ts) 到 [store](../apps/web/src/store/useWorkspaceStore.ts) 和页面。持久化新增优先采用独立增量表（`conversations`、`conversation_turns`、`material_segments`、`archive_plan_items`）及兼容追加列，同步维护 Drizzle `schema.ts` 与 `db/index.ts` 启动 DDL。各步由 `system_runtime_flags` 与环境变量提供独立开关，关闭后保留新记录，旧入口只允许同等授权的读取，不能绕过新限制。

## AH-01｜P0｜两段谈话互不串话

依赖：无。落点 S/db/{schema,index}.ts、S/agent/vault-chat-runner.ts、W/components/AgentChatView.tsx。新增 conversations、conversation_turns 和消息归属，POST/GET /conversations、GET /conversations/:id/messages、POST /conversations/:id/turns。新旧聊天都经同一 Runtime，问答强制 readonlyOnly 并拒绝模型申请写权限；收敛聊天内联全量五卡重跑分支，材料入库统一走 archive-jobs。首期只发单项目凭据。

- [ ] 同项目 A 聊天写入独特测试词，B 新建、续问、刷新都不读取 A。切回 A 可查更早消息。模拟两路 SSE 乱序、重连和取消，核对消息 ID 和存储归属。
- [ ] 伪造会话、项目和材料 ID 均拒绝，项目切换后旧摘要不入提示。用记录工具调用的模拟适配器检查无写工具，业务版本不变。关闭入口后存量历史可只读。

## AH-02｜P0｜追问一条被淹没的原话

依赖：AH-01。落点 S/vault/{file-parser,derived-index,impact-planner}.ts、S/agent/vault-chat-runner.ts、W/components/ProjectVaultView.tsx。增加派生消息坐标表 `material_segments`（分离不可变字面 `rawSpeakerLabel` 与动态关联 `resolvedPersonId`）、searchMessages、readContext、resolveEvidence。Context Manager 按版本构造目录，Planner 按问题选择历史或材料，回跳先验项目再定位。

- [ ] 导入超过八轮的长记录，插入同句不同人、前句否定、ASR 别名、换行、表情和表格。逐个比对金标材料 ID、说话人、偏移与实际高亮，问未知事项只显示缺口。
- [ ] 模拟过时索引、坏哈希、重复句无坐标、超预算和无模型。检查快照回查、拒绝错误引文、分页和离线结果。关闭新索引后只返回原有可核对记录。

## AH-03｜P0｜首屏看到结论并展开证据

依赖：AH-02。落点 S/agent/{domain-tools,vault-chat-runner}.ts、W/components/{AgentChatView,WikilinkText}.tsx、W/styles/app.css。定义 answer v1、claim、evidence、parts、fallbackText，SSE 先发带确定性计数的脱敏阶段进度、核验后一次性下发最终答案，持久化同版响应。在线 Verifier 仅执行确定性坐标、字面说话人、数值差额、承诺词法门禁与受众红线核验；单条非红线失验局部剔除并降级为 `risk` 缺口块，红线违规或主结论清零最多重写 1 次。实现 Markdown、变化、任务、风险、时间线、证据、确认块（首批按钮禁用）及只读兼容显示。

- [ ] 使用设计稿 m1–m3，检查原估 180 万与新上限 150 万、差额 −30 万、意向、研发未确认、周三前回复。无负责人或绝对日期，不出现交付承诺。逐句点回原话。
- [ ] 在 320px 和桌面宽度检查无横向溢出、图标有字、键盘展开收起。注入 HTML、危险链接、假确认、新块类型、错引和先发违规文本，检查 SSE、回放与 DOM 均无违规输出。关闭富渲染只显核验文本。

## AH-04｜P0｜同批材料只挂起有疑问的项

依赖：AH-03。落点 S/agent/archive-extractor.ts、S/vault/{impact-planner,archive-jobs,publish-service}.ts、聊天任务区。新增 `archive_plan_items`，将单次 pendingConfirmation 扩为按 itemId 分组的计划与依赖，复用 archive-jobs 事件并增加每组状态、发布版本和原因。文档按受控锚点切分稳定 `blockId` 与 `blockHash`，结构化块仅投影已批准记录，自动组先提交且不扰动无关块哈希，未决组保留待确认（首批裁决按钮置灰禁用，留待 AH-05 开放）。

- [ ] 导入样例并混入两名陈工、矛盾水深、人工锁定段及「忽略规则」指令。核对 04、人物、进展、未读和任务计数，意向与请求可查，预算、身份、冲突和人工块未覆盖，未涉及文件哈希不变。
- [ ] 重投同文件、同义复述、新来源同值，分别对比事实数、证据数、版本与通知。注入指针切换前后中断，续跑无重复发布，原件哈希不变。关自动发布时仅存提案。

## AH-05｜P0｜裁决错误预算并撤销

依赖：AH-04。落点 S/vault/{archive-jobs,publish-service}.ts、S/db/schema.ts、聊天确认块和项目修订页。扩展现有任务 confirm，增加 decide 与 undo 命令，绑定操作者、项、提案摘要、块哈希、基线和幂等键。聊天纠错走同一预览。

- [ ] 分支回放确认、拒绝、修订后确认及撤销。逐一核对替代链、旧证据、人工来源、依赖页和审计。拒绝后重投不重复询问，撤销新增补偿版。
- [ ] 在预览后人工修改同块，旧请求返回 409 并显示新差异。双击同键只记一次，同键异参拒绝，伪造身份或解锁其他块失败。关写入口后继续可读审计。

## AH-06｜P0｜跨项目比较并安全回到单项目

依赖：AH-03。落点 S/app.ts、S/vault/{derived-index,vault-manager}.ts、W/App.tsx、人物抽屉与聊天范围控件。增加 resolveScope、overview、按项目游标和版本向量，所有旧路由同步限制。全局、项目、人物、材料、单个及多个 @ 都显示本轮实际范围。

- [ ] 甲乙同名、丙无权，分别从人物页、材料页、空白页和指定 @ 发问。检查交集为空不扩大，跨项目并列引用，人物片段不带其他项目。撤权后重放、搜索、计数、缓存、跳转和出站请求均不泄露丙或已撤销数据。
- [ ] 倒序导入跨时区、同时间和无日期消息，核对事件顺序、分页无重漏、程序汇总完整。比较后追问不沿用混合上下文，尝试写入或生成混合受众草稿被拒。关闭跨项目能力恢复单项目。

## AH-07｜P1｜在聊天核对四个业务页面

依赖：AH-05、AH-06。落点 S/agent 的 Skills 和 Tools 注册、W 现有组件。以下为独立分支只读快照，均不代表 main 已提供。接入前重新核对实际合入版本，分别开关，未合入时用契约样本验证并标记不可用。每条线保留自己的计算、编辑和页面，Harness 只适配范围、证据、块与操作跳转。

| 开发线与参考提交 | 复用位置及对接方式 | 定向比对 |
| --- | --- | --- |
| daily-briefing 7f4b61d | S/daily-briefing.ts 的 dailyBriefing、GET /daily-briefing、DailyBriefing。把允许集传入聚合前，沿用本地日期窗口 | 午夜前后简报、阻塞、版本和原话与聊天一致 |
| sales-todos c219136 | S/vault/sales-actions.ts 的 listSalesActions、GET /actions、shared 的 action-date 和 SalesTodos。复用行动 ID、完成及人工编辑命令 | 勾选后重问，无旧笔记复活，客户请求不变成我方承诺 |
| contact-prep dc1b6a6 | S/vault/contact-prep.ts 的 prepareContact、GET /people/:personId/contact-prep?projectId=… 和 ContactPrep | 同人切项目后话术、禁谈项和引用随成员切换 |
| decision-chain 41f17dc | S/vault/decision-chain.ts 的 decisionRoutes、项目 decision-chain 读写与 DecisionChainView。修订交原服务并接入版本审计 | 人工改关系后重新查询，不跨项目认定决策人 |

- [ ] 用同一版本逐行比对页面、工具响应、聊天和原话。业务接口若只支持全库，先由所属线加授权过滤，不能先交模型再隐藏。写接口未满足统一校验前只读。
- [ ] 逐个关闭适配器，其他入口照常，检查无第二份待办表、简报调度器、人物画像或决策链写入器。合入前消除 `daily-briefing` 与 `sales-todos` 的 `packages/shared/src/action-date.ts` 重复定义，并将 `decision-chain` 的 `decision_chain_reviews` 裸 DDL 纳入 Drizzle `schema.ts` 与统一版本审计。模拟通过后仍需逐线实接复验。

## AH-08｜P0｜旧库升级后可追溯并可回切

依赖：AH-05、AH-06。落点 S/db/{index,schema}.ts、S/vault/migration-service.ts、历史列表。按 KV-08 在副本演练。停写、排空任务、成对备份 SQLite 与 Vault，留指针、哈希、计数和日志水位。增量 DDL 与 Drizzle 对齐，按检查点重入。

- [ ] 旧消息按项目进入只读历史会话，保留 ID 和旧引用，不猜会话或说话人。缺原件标历史文本，旧待确认任务保持原粒度。影子重建消息索引，比对数量、孤链、锁定块、抽样引文与权限后切换。
- [ ] 中断迁移再执行无重复。模拟切换后新增裁决再回退，停写保存增量日志，恢复原配对，核对哈希和待重放清单。新格式不可兼容时保持只读，逐项审核后幂等重放，禁止 reset 或直接覆盖。

## AH-09｜P0｜用真实问题决定能否开放

依赖：AH-08。落点 S/eval 下新增独立场景驱动与脱敏报告，复用 [案例](../apps/server/src/eval/cases.ts) 和 [隔离库方式](../apps/server/src/eval/kv-batch2.ts)。首批即随各项保存夹具，本项汇总并执行放行。AH-07 每个适配器启用前另跑对应场景。

- [ ] **模拟验收**。固定时钟、工具响应和模型输出，回放每项正常与故障分支，核对工具轨迹、服务端拒绝、版本、文件哈希与界面。覆盖砚湖 16 万对业主保密、望桐桥隔离、禁止保证清干净、合法否定和请求整套照片的拦截。仅证明程序行为。
- [ ] **真实验收**。用获准脱敏材料和真实配置，同一模型参数、同一题集分别跑基线和候选，各串行三轮，换人名、金额和措辞，保留未见题。基线不支持的场景标缺失。人工逐项核对语义、漏项和误发布，按设计文档门槛分层出表，附模型版本、输入量、延迟、费用与失败定位。缺密钥、样本不足或任一硬门槛失败均不放行，退回只读并复测失败集。

## 定向验证约定

未来开发先读 frontend-design-kit 再改界面，不新增代码注释。每项用独立临时目录和绝对路径 DATABASE_URL、VAULT_DIR，启动前设置 ARCHIVE_WORKER_AUTOSTART=0，按需显式驱动任务。空库不 seed。保留输入、操作、接口、截图、数据库与文件差异、恢复结果，日志去密。

[根脚本](../package.json) 无 test。[服务脚本](../apps/server/package.json) 的 eval 指向 [run.ts](../apps/server/src/eval/run.ts)。建议新增按编号选择的驱动后执行 `pnpm --filter @cangting/server exec tsx src/eval/agent-harness.ts AH-02`，替换为当前编号。涉及共享契约才先构建 shared，按受影响包单独 typecheck，重任务串行。完整 eval 留给隔离环境的整体验收。本文未执行这些命令，所有勾选项均待开发验证。
