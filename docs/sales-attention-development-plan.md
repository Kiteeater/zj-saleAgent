# 销售注意力开发计划｜四批纵向交付

依据[业务影响分析](business-impact-engine.md)与[注意力管理](attention-management.md)。目标是让销售少整理、少漏事、少改稿。基线为 GitHub main 223232c89d3ce14272d021756d6e134f6cfb8b48。合并记录 ec16c40、749123e、943eff8、a904377、8368708 分别带入待办、简报、沟通准备、决策链与 Harness 文档。[AH 计划](agent-harness-development-plan.md)中四条业务线未合入的描述属于历史基线，合入文档不代表 AH 功能已验收。

已只读对照 8ebde1b37da1a1048a36c370e52a1a487e437c6b，分支仍基于 223232c。下列任务按新版已有能力列增量。新版专有模块用路径标示，本地链接仍指基线文件。详见[业务链路核查](business-impact-engine.md)和[交互边界](attention-management.md)。

## 派工边界

[KV 计划](knowledge-vault-development-plan.md)负责原件、事实、版本和恢复，[AH 设计](agent-harness-design.md)及任务负责会话、引用、分组、裁决和安全渲染。下列依赖指复用其能力，开工先对照现有实现，未满足时以固定样例开发，真实链路放行前必须补齐。每项由一人贯通服务、页面、失败路径和证据。建议新增接口与模块均未交付。

统一链路为 [shared Zod](../packages/shared/src/schemas.ts) → [Hono](../apps/server/src/app.ts) → [hc 与 SSE](../apps/web/src/lib/api.ts) → [工作区](../apps/web/src/store/useWorkspaceStore.ts) → 页面。S 指 apps/server/src，V 指 S/vault，W 指 apps/web/src/components。路由省略 /api，P 指 /projects/:projectId。读带授权范围和版本，写带基线、目标、幂等键与服务端身份。每项只开放已验收路径。

**首批最小闭环**限隔离库、单项目、单次粘贴。预置有原话的 180 万估算、一条清理承诺和两份依赖不同的稿件。按 SA-01 → SA-02 → SA-03 导入 m2–m4，现有任务详情能看前后值和原句，查坝独立推进，预算逐项确认，相关稿禁复制。确认、撤销各一次，重投不重复出项。再用 m5 证明局部更新。无需先改导航、跨项目聊天或接外部消息。

## 第一批 P0｜事件、依赖与草稿失效

### SA-01｜导入后看见业务变化

依赖 KV-03、KV-07、AH-02。S/agent/archive-extractor.ts 保留现有 commitment，V/archive-jobs.ts 复用检查点，V/impact-planner.ts 按事实生成事件候选。扩展任务详情返回前后事实、时间语义、证据 ID 和候选状态。W/AgentChatView.tsx 从现有归档任务打开原句，未发布不显示成功。

- [ ] 回放 m1–m3 和倒序材料。核对原估 180 万、新上限 150 万、−30 万及两条引文。周三前无绝对日期，意向不转承诺。同源重投事件数不增，同值异源只补证。

### SA-02｜确认一项，独立项先更新

依赖 SA-01、AH-04、AH-05、KV-06、KV-10。V/impact-planner.ts 输出读写集，V/publish-service.ts、V/sales-actions.ts、V/vault-manager.ts 和 S/daily-briefing.ts 接同版事件。任务 decide/undo 回传生效、挂起、补偿目标及原因。W/ProjectVaultView.tsx 与人物抽屉按版本刷新，沿用行动卡与人工保护。

- [ ] m4 使清理暂缓、查坝独立推进，原承诺仍在。m5 水深 11–12 米只消对应范围缺项，缠绕风险保留。复用手动补参和撤销入口，验证同名异点位不误消、撤销后 01 原值不再有效。比对 01–04、人物、行动、简报及无关块哈希。
- [ ] 模拟同块人工改动、双击和提交后断线。409 可重新比较，恢复无重复通知，撤销保留后续人工稿与历史。

### SA-03｜截住不能继续用的草稿

依赖 SA-02、KV-09、KV-12。V/publish-service.ts 增加依赖失效和待决限制，V/vault-manager.ts 与 S/agent/cangting-skill.ts 共用审核。扩展 /vault/check-redlines 返回绑定凭据，新增 P/drafts/:id/prepare-copy 服务端复核。W/ProjectVaultView.tsx 保留新版全受众违规锁定及本地替换，替换后须重验，提取共用编辑与复制控件，显示失效句、原因和重审入口。

- [ ] 用旧报价稿、独立查坝稿及人工稿比对失效集合。预算待决不能用旧报价，拒绝后仍须重验。改字、换人、撤权、零规则、超时、乱序和明确违规均不能调用剪贴板。合法稿恢复后只复制正文。

## 第二批 P0｜注意力分流与聊天混排

### SA-04｜一批材料只提醒必要事项

依赖 SA-03、AH-06。建议 S/attention.ts 在权限过滤后将影响分为静默、背景、简报、待办、决策。S/daily-briefing.ts 与 /actions 共用变化键，任务响应附主入口、原因、唤醒点。W/DailyBriefing.tsx 和聊天回执共享处理状态。

- [ ] 五级各投一例，模拟跨页面已读、重连、稍后处理及风险升级。核对一次主提醒、无重复待办，逾期不隐藏，未授权项目不入计数。

### SA-05｜随手交件，直接处理变化

依赖 SA-04、AH-01、AH-03、AH-05、AH-06。S/agent/vault-chat-runner.ts 接 explainImpact 与只读模式，S/app.ts 在进入 submitArchiveJob 前验证意图和项目。W/AgentChatView.tsx、apps/web/src/App.tsx 沿用 pendingAgentPrompt 预填和 focusChatCitation 的 materials 跳转，接范围选择与 AH answer v1，将变化、原因、操作和证据按顺序混排，轨迹折叠。

- [ ] 附文件问答零写入，明确归档仅写目标项目。两个会话切换、同名 @、跨项目只读、撤权回放均不串话。手机与桌面各从变化一键回原句，旧确认按钮不可提交，伪造 Markdown 操作无效。

## 第三批 P1｜今日与承诺

### SA-06｜一条承诺跟到解决

依赖 SA-05、AH-07 的待办适配。沿用 V/sales-actions.ts 和 P/actions/:actionId，为原行动增加联系记录、等待对象、复查时间、回复证据和状态转换命令。V/publish-service.ts 校验转换与版本，W/SalesTodos.tsx 与项目行动区显示同一历史。将新版复制后勾选提示改为按 actionId 核对并记录联系，姓名或类别匹配不直接结项。旧 completed/manual 保留，未知联系历史留空。

- [ ] 固定时钟走周五等待贺工，覆盖提前回半份、到点未回、改约、确认解决和条件变化。复制不算发送，发送不算解决，重放无二次催办，人工完成不复活。

### SA-07｜打开今日就能开始

依赖 SA-06、AH-07 的简报适配。S/daily-briefing.ts、V/sales-actions.ts 复用 shared/action-date.ts，建议 GET /today 返回前三、评分依据、逾期总数、等待与全部列表游标。apps/web/src/App.tsx 与 W/ObsidianRail.tsx 保留人物全局计数，将待办入口升级为今日并前置，W/SalesTodos.tsx 保留编辑筛选并嵌入简报。

- [ ] 分别单独命中 30/25/20/15/10，核对组合分、四件逾期、稳定同分、跨午夜、未知日期和空态。前三与全集同一 ID，编辑后重新排序。无权项在排序前排除。

## 第四批 P1｜项目、人物与交付物

### SA-08｜从真实里程碑找到下一位联系人

依赖 SA-07、KV-13、AH-07 的决策链适配。V/decision-chain.ts 与 P/vault-overview 按已发布事件返回节点、证据、阻塞行动及成员 ID。复用 GET /projects 的 stats 和 W/ProjectVaultView.tsx 已有五阶段、准备度、时间条与首要行动。S/app.ts 的 computeProjectPipelineMeta 和新版 apps/web/src/lib/projectProgress.ts 的阶段估算仅作提示，parseTimelineMilestones 拆分摘要所得节点不能证明已达成。用事件 ID 和原话补足时间条，目录与详情从按紧急度选首项改为复用 SA-07 的项目内排序，经 W/DecisionChainView.tsx 直达人物，返回保留项目位置。

- [ ] 用仅有录入时间、实际范围确认、同名成员和人工改角色四例，核对未知空态、已发生与计划区分、联系人与原话一致，其他项目不变。

### SA-09｜见人前拿到合适的交付物

依赖 SA-08、SA-03、AH-07 的沟通准备适配。V/contact-prep.ts 扩展 /people/:personId/contact-prep 的项目片段，返回目标、禁谈、缺口和推荐稿 ID。保留 W/PeopleGraphView.tsx 的关系网和名录，W/PersonDetailDrawer.tsx 复用关联行动和草稿，先按项目、成员及当前版本过滤，再从跟进直达已有 W/ContactPrep.tsx 标签，与聊天共用 SA-03 控件，正文与内部依据分离。

- [ ] 从两种视图打开同一跨项目人物，核对权限和已完成行动不回流。切换业主、渠道、现场、研发，核对范围微信、催询、点位单、评估单。禁止泄露 16 万、望桐桥、保证清干净或索要整套涉密照片。失效禁复制，无外发请求，无自动完成。

## 如何测量是否省注意力

以下均为**建议目标，尚无实测结果**。在基线和候选版本用相同设备、权限、模型、脱敏材料和固定业务时钟。由两人预标承诺、对象、期限、影响范围及可接受动作，分歧先裁决。建议至少五名销售各做两套等难度任务，交叉版本顺序，保留未见措辞。记录首屏、操作、回执和审核时间，按场景报告样本数、成功率、P50/P95、失败和不可用能力。计时含等待，超时、放弃计失败，另报后台耗时和人工操作时长。

| 建议目标 | 起止或分母 |
| --- | --- |
| 首要行动 P50 ≤ 10 秒 | 打开应用至正确指出首件、原因并进入对应操作 |
| 沟通准备 P50 ≤ 15 秒 | 选定联系人至找到正确对象、禁谈项和可用稿 |
| 整理 P50 ≤ 30 秒 | 开始粘贴至看懂已更新与待决定项并可操作，另记最终发布时刻 |
| 重复录入为零 | 同一已提供字段被迫再次填写的次数，另列真正缺失与冲突裁决 |
| 明确承诺遗漏为零 | 对照金标逐条匹配行动或明确待核项，报告漏项数 / 明确承诺总数，错方、错期单列 |
| 交付物少改可用 ≥ 80% | 仅称呼、语气或排版调整即可使用且审核合格的份数 / 全部要求交付的份数。缺稿、改事实、改范围、补红线均失败 |

## 定向验证与灰度

- 未来开发按[根脚本](../package.json)、[共享包](../packages/shared/package.json)、[服务端](../apps/server/package.json)、[前端](../apps/web/package.json)执行。根无 test。契约改动先跑 `pnpm --filter @cangting/shared build`，按实际改动串行选择 `pnpm --filter @cangting/server typecheck`、`pnpm --filter @cangting/web typecheck` 与 `pnpm exec biome check <变更文件>`。改表需对齐 Drizzle 和启动 DDL。页面开发前读 frontend-design-kit，代码不加注释。
- 参考[隔离库](../apps/server/src/eval/kv-batch2.ts)、[行动](../apps/server/src/eval/sales-actions.ts)及[沟通](../apps/server/src/eval/contact-prep.ts)用例，先设独立绝对路径 DATABASE_URL、VAULT_DIR 和 ARCHIVE_WORKER_AUTOSTART=0。建议新增驱动后按项跑 `pnpm --filter @cangting/server exec tsx src/eval/sales-attention.ts SA-01`，替换末尾编号。每项留脱敏请求、事件、版本差异、截图及失败恢复结果。完整 pnpm eval 仅用于隔离整体验收。本文未执行这些未来开发命令。
- 每批先影子计算对照金标，再按项目白名单开放，先只读后写入。首批限隔离库，存量切换前执行 KV-08、AH-08/09 的备份、回切和真实验收。统计漏更、多改、误提醒、漏承诺及受众泄露。发生越权、红线漏拦、静默覆盖或承诺丢失立即停写。
- 回退按批关闭新入口。第四批回档案，第三批回全部待办并保留到期清单，第二批回核验文本，第一批停自动发布只留提案。保留审计、人工稿和待决队列，禁止回到无校验复制或旧写旁路。数据不兼容时按 AH-08 成对恢复并核对增量，复测失败项后再放量。
