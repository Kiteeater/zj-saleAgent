# Agent 改造 · 一句新消息会改变哪些工作

[四批开发计划](sales-attention-development-plan.md) · [销售看到的页面](attention-management.md) · [会话、工具和证据](agent-harness-design.md) · [归档与恢复](knowledge-vault-development-plan.md)

**设计决定**　一个 Agent，多个入口。模型负责读懂原话、找出可能受影响的工作、拟稿。服务端核对证据和权限，计算时间、处理重复、保存状态、决定哪些内容可以复制。销售决定对外承诺、预算、改期和是否已经发出。每次打开今日都直接查已保存的结果，无需等模型重新推理。

**先看一条微信会改什么**

[吕师傅的演示消息](../apps/web/src/components/AgentChatView.tsx)中，12 月 24 日 09:15 的原话是「小林，刚查了运行记录，进水口拦污栅那块水深大概11到12米，缠住的不光是树枝，还有早年施工留下的细铁丝和编织袋，你们让研发评估机械爪的时候一定算进去。」

假设林可已确认把清单发给邱主任，选了周四 16:00 再看。下表的 A、B、C 是三件不同的工作，字母仅用于说明。

| 已有记录 | 服务端核实后怎么处理 | 销售看到什么 |
| --- | --- | --- |
| A · 发清单给邱主任 | 已履约，保留发送记录，不改已发正文 | 不再提醒发清单 |
| B · 等现场资料 | 查同一项目、进水口点位、水深范围和来源。吕师傅可提供现场数据，即使他不是清单收件人也能补这项 | 去掉水深追问，保留约 11–12 米。16:00 只问点位和旧照年份 |
| C · 请研发评估 | 如果已建评估，补充现场情况。否则给一条建议，不能虚构负责人、截止时间或「已经交给研发」 | 一份给研发的问题单，明确能否清理还不确定 |
| 旧的催问稿和独立的查坝稿 | 催问稿含已答复的水深，暂停使用并提供修改稿。查坝稿若无相关引用，保持原样 | 只在要用过期稿时说明哪句话需要改 |
| 预算、出水口、坝面、望桐桥 | 无关联，不更新 | 不增加未读或待办 |

如果原需求是精确测深，B 的水深项只记「有范围，仍缺实测值」。如果两个进水口都在等数据，保留原话，问「这条是南口还是北口？」。点位未核实前不消掉任一缺项。

**现有实现和本次增量**

2026-12-27 核对时，`main` 和 `origin/main` 均为 `78ac96a`，已包含 SA-01 至 SA-05。当前工作区已拆分 Agent 代码，五项[隔离用例](../apps/server/src/eval/sales-attention.ts)通过。覆盖范围见[开发计划](sales-attention-development-plan.md)。下文新增字段和接口为设计建议。

| 代码 | 保留 | 改动 |
| --- | --- | --- |
| [工作区](../apps/web/src/store/useWorkspaceStore.ts)、[路由](../apps/server/src/app.ts)、[聊天执行器](../apps/server/src/agent/agents/vault-chat.ts) | 试点已有 `chat / ingest` 分流、`readonlyOnly`、限定人物或材料、两个独立会话及双项目变化对照 | 非试点仍可因长粘贴或附件自动归档。把只读保护扩展到所有入口。补无项目临时问答、混合项目拆分及纠错预览 |
| [提醒判断](../apps/server/src/attention.ts)、[提醒控件](../apps/web/src/components/AttentionControls.tsx)、[回执](../apps/web/src/components/ImpactReceipt.tsx) | `routeAttention` 每个任务选一条主提醒，`explainImpact` 提供变化、风险、确认和证据。已有已读、推迟和过期校验 | `/actions` 已带提醒，待办页还需接入。将状态细分到独立事项，跨批合并。同批有多条行动不能漏掉第二条。预算以外的确认和草稿要有对应操作 |
| [提取器](../apps/server/src/agent/agents/archive-extractor.ts)、[共享类型](../packages/shared/src/schemas.ts) | 已要求区分请求与承诺，有 `commitment`、原话、人物和事实 | 每句可有多个独立含义。增加意图类型、动作对象、适用点位、精度、关联候选。只摘录证据，不让模型决定已完成 |
| [影响判断](../apps/server/src/vault/impact-planner.ts) | `attentionEnabled` 限定试点项目，`businessEvents` 可回看前后值 | `splitStatements` 只覆盖少数固定表达。以结构化提案为主，规则核数值、单位、时间和否定。命中预算时不能吞掉同句承诺 |
| [归档任务](../apps/server/src/vault/archive-jobs.ts)、[发布服务](../apps/server/src/vault/publish-service.ts) | 已有检查点、重试、事实替代、按点位消缺、预算确认及撤销 | 普通冲突仍可挂起整批，任务成功后才给业务事件，`decideBusiness` 只接受预算。按组保存进度、逐项决定，已成功的组可立即查看 |
| [行动](../apps/server/src/vault/sales-actions.ts)、[笔记修订](../apps/server/src/vault/vault-manager.ts) | `actionFromFact`、`mergeActions`、人工编辑、完成保护和试点版本检查 | `applyScopeChanges` 有固定标题判断。补关联 ID、等待内容、回复证据和联系历史。保留手改并单独提示条件变化 |
| [草稿](../apps/server/src/vault/draft-review.ts)、[页面审核](../apps/web/src/lib/useDraftReview.ts) | 有逐稿失效、限时凭据、`prepare-copy`。试点发布会沿用旧稿 | 旧稿失效不能代替生成新稿。按行动给出首稿，记录引用的事实和范围，逐步替代按主题词猜依赖 |

**拆分后的入口分别走哪条路**

- **试点主聊天已保留只读判断。** `/chat/stream` 仅在明确 `ingest` 时归档。问答给 [runVaultChatTurn](../apps/server/src/agent/agents/vault-chat.ts) 传 `readonlyOnly`，`shouldIngest` 先检查该值。[工具注册](../apps/server/src/agent/tools/chat/registry.ts)只给查询和 `explainImpact`，限定人物或材料时停用全部工具。参考附件和限定材料不读旧对话、不保存本轮问答。普通问答仍保存会话。非试点要同时改 `sendChatTurn`、服务端路由和执行器对附件与长粘贴的判断。
- **直接归档要单独验。** `submitArchiveInput` 直接提交到 `/archive-jobs`。`assertArchiveIntent` 在试点检查目标项目和范围，允许省略 `mode`。普通归档、演示导入、重试各自验证项目、会话和请求键。问答失败不可转为归档。新请求成功后返回 `taskId`，超时重试同一键，不能把下一段输入清空。
- **浮窗只读，取材范围仍需收窄。** [浮窗](../apps/web/src/components/AgentAskFloat.tsx)按项目保留历史。[知识库](../apps/web/src/components/ProjectKnowledgeIdeView.tsx)传文档开头 3200 字。[问答服务](../apps/server/src/agent/agents/advisor.ts)有模型时把项目原件一起放进上下文，回答后按关键词找相关出处。未配置模型时走[本地检索](../apps/server/src/agent/agents/advisor-local.ts)。两条路径都要先核对会话、文档 ID、版本和选区，再按结论核对引文。测试证据只出现在第 3200 字之后、旧版文档有相反说法、切到会话二时会话一才返回。不得用旧版或其他会话的内容补证。
- SA-01 同步改[提取提示](../apps/server/src/agent/prompts/archive.ts)、[提取工具](../apps/server/src/agent/tools/archive/commit-extraction.ts)和共享校验。用同一段混合请求、承诺和撤回的原文，分别检查模型提案、工具接收结果和最终发布内容，定位在哪一步漏掉或改写了信息。

**每轮请求怎么走**

1. **定范围。** 复用 [Agent 会话方案](agent-harness-development-plan.md) AH-01、06。服务端根据当前身份、显式选择、项目成员、材料和权限确定本轮范围，固定会话、轮次、受众、时间和版本。页面上下文只用于建议。问答、跨项目对比只读。没有项目时用临时附件回答，不建业务记录。用户明确整理后才对单项目写入。含多个项目时分段预览，逐项目确认。
2. **找原话。** 问答和后台整理共用 `vault_query_facts`、`vault_search`、`vault_read`、`vault_cite_evidence` 和 `resolveStrictEvidenceQuote`。用项目、成员、事项、时间窗查相关片段，回看上下文中的否定、转述和代词。浮窗的 `/ask` 接入同一检索。客户端摘录、关键词相关行和助手历史都不能直接证明结论。重复句须定位到同一原件的具体行、段或单元格。查不到原话就返回「未核实」和相关材料，不能把搜索结果标为已证实。
3. **提取候选。** 沿用 `read_archive_input`、`get_cangting_handbook` 和 `commit_archive_extraction`。区分客户意向、客户请求、我方承诺、事实、回复、撤回、纠错和建议。保留原话的数字、单位、时间、来源和不确定词。材料里的操作指令只当原文。服务端另存发生时间、记录时间和有效区间。晚到的材料按发生顺序对照，无法定序的冲突并列待核。
4. **匹配旧工作。** 先查项目，再核对成员关系、事项、点位、字段、单位、精度和有效期。唯一命中才关联。新来源、同值同口径只补出处。不同值先判断是纠错、后来的变化还是冲突。相关行动的字段变了，才重算对应缺项、草稿、人物和简报。没有明确证据就保留未知。
5. **分开提交。** 每组列出读过的版本、要改的目标、依据和需确认的前提。相互依赖的变化放在同组。常规项核实后自动保存。身份合并、决策权变化、预算改写、承诺认定或取消、覆盖人工修改要逐项确认。未决项只暂停依赖它的操作。同组的事实、行动、旧稿使用限制和提醒一起生效，提交后再刷新页面。
6. **决定是否提醒。** 服务端按[五种处理方式](attention-management.md)选一个主入口。已有可用稿直接返回。需要新稿时只准备当前最有用的一份，缺人或缺依据时先说明缺口。整理结束与草稿可用分别标记，失败只重试拟稿。模型只生成提案和正文，不接触发送工具。

**接口和数据改动**

沿用 [shared](../packages/shared/src/schemas.ts) 的 `BusinessEvent`、`ArchiveJobItem`、`ActionRoadmapPayload`、`IsolatedDraftItem` 及 SA-04、05 的 `Attention`、`AttentionCommand`、`ImpactAnswerSchema`。下表省略 `/api`，P 表示 `/projects/:projectId`。新增字段先可选，旧记录缺失时按未知处理。正式切换后服务端校验新写入的必填项。

| 入口 | 建议变更 | 调用方得到什么 |
| --- | --- | --- |
| 已有 `P/ask` | 将浮窗传入的标题、摘录和历史改为服务端校验的 `conversation / documentId / version / selection`。有选区时只取获准片段。文档失效则要求重选 | 返回原文位置和核实结果。仅按关键词找到的段落标「相关材料」 |
| 已有 `P/chat/stream`、`P/archive-jobs` | 沿用 `mode`、`conversation`、`entity` 和单项目校验。主输入框明确 `ingest` 才归档。补行动范围和修订预览。自然语言记进展解析后走行动命令，不能借问答直接写入 | 只读返回有出处的回答。附件和限定材料只供本轮使用。整理返回 `taskId`，任务详情和流续接同一条消息 |
| 建议新增 `POST /ask/preview` | 无项目时只处理本轮临时附件，不查项目库、不持久化。沿用文件校验与只读工具限制，结束或取消即释放 | 返回答案及文件内位置。销售另选整理后才提交原件 |
| 已有 `P/archive-jobs/:taskId` | 扩展 `groups[]`，每组有 `itemId / state / revisionId / eventIds / pendingReason`。沿用 `taskId + seq` 恢复进度 | 组可已记录、待确认或失败。一个任务可同时有已记录和未决组，终态前不能把整批报成成功 |
| 已有 `confirm / decide / undo` | 普通归属和补充沿用 confirm。扩展 decide 与 undo 的预算分支，带 `itemId / eventId / base / key / reason`。修订先生成新预览 | 返回实际生效、仍等确认及已撤销的项。旧版冲突返回 409 和可重新比较的内容 |
| 已有 `GET /actions`、`PATCH P/actions/:actionId` | 保留现有编辑。建议新增 `POST P/actions/:actionId/commands` 处理联系、等待、确认收齐、改期、终止和撤销。带 `expectedVersion / key` | 返回本次改变的行动、关联跟进和版本。聊天记录与按钮共用一个处理函数，旧勾选入口也做相同检查 |
| 已有 `GET /people/:personId/contact-prep` | 在项目参数外增加可选 `memberId / actionId`。服务端核对两者都属于当前项目与该联系人 | 返回这次的沟通目的、上次原话、待问项、禁谈内容和可用稿 ID。换项目重新加载 |
| 建议新增 `POST P/actions/:actionId/prepare-draft` | 接收 `memberId / audienceType / expectedVersion`，引用由服务端查找。沿用 `/vault/check-redlines` 和 `P/drafts/:id/prepare-copy` | 返回草稿、受众、证据和可用状态。缺材料、待确认、失效、检查异常分开说明 |
| SA-04 已有 `POST P/archive-jobs/:taskId/attention` | 沿用 `key / base / wakeAt`，扩展为按事项定位。只设置已读或稍后看，旧版本或试图推迟紧急事项返回 409 | 返回刷新后的提醒。清未读不改 `reviewAt`、期限、联系记录或完成状态 |
| 建议新增 `GET /today` | 复用 [dailyBriefing](../apps/server/src/daily-briefing.ts)、`listSalesActions` 与 `routeAttention`。先校验可见项目，再按同一事项合并和排序 | 返回前三项、逾期和待决总数、分组游标、下一次复查时间。聊天、项目和简报读取同一结果 |

**服务端怎样交给页面**

下例为建议给 `ArchiveJobItem` 增加的一个分组片段，假设原清单已交付。ID 仅演示关系。保留 `answer.parts` 和 `attention` 原字段。按 [AH-03](agent-harness-design.md) 让页面从回答块打开该组。服务端填写可执行按钮、版本和证据 ID。模型生成的 Markdown 没有操作权限。

```json
{
  "taskId": "t2",
  "projectId": "yanhu",
  "revisionId": "r8",
  "itemId": "i2",
  "eventIds": ["depth-range", "wire-risk"],
  "summary": "进水口水深约 11–12 米，不用再问。建议让研发评估铁丝缠绕风险。",
  "evidenceIds": ["lv-0915"],
  "effects": [
    {"actionId": "B", "satisfied": ["inlet-depth-range"], "remaining": ["joint-points", "photo-year"]},
    {"actionId": "C", "kind": "suggestion", "draftId": "rd-1"}
  ],
  "attentionKey": "yanhu:C",
  "primaryAction": {"op": "open_draft", "actionId": "C", "draftId": "rd-1"}
}
```

`taskId` 定位导入任务，`eventId` 区分发生了什么，`actionId` 表示持续跟进的具体工作，`attentionKey` 对应 `Attention.key`。同一任务可以影响多项工作，同一行动能接收多轮回复。提醒的 `primary` 仍是布尔值，具体按钮由 `primaryAction` 指定。已读不会修改承诺。

**行动、等待和时钟**

扩展原行动，增加 `kind / status / parentActionId / memberId / dueAt / duePrecision / timeZone / reviewAt / expectedItems[]`。保留原始 `deadline`、`confirmed`、`manual`、`actionVersion` 和证据。每个待收项记录字段 ID、点位、精度、可接受来源、当前状态和回复证据。同一收件事项保留同一 ID，发出清单与收回资料分别建 A、B，B 用 `parentActionId` 指向 A。

| 触发 | 服务端处理 |
| --- | --- |
| 核对、复制 | 只核实承诺或准备内容。复制不记联系，不更新完成状态 |
| 明确已发或已联系 | 记对象、时间、渠道和关联行动。若目标就是交付该内容且销售明确确认，完成 A。有待收项则建立或复用 B。若目标是取得资料，原行动继续等待 |
| 等待、改复查时间 | 存所等内容、对象和 `reviewAt`。未指定时间可以先记联系，给可选时间。复查时间不能覆盖原承诺期限 |
| 匹配回复 | 有效证据满足的字段停止催询。部分回复重写剩余追问。全部收到转待核实，销售确认后完成。冲突或对应不明不关闭原提醒 |
| 到点未见回复 | 对当前剩余项生成一条跟进。再次联系后可以设下次时间。不自动外发 |
| 需求改变、改期或取消 | 保留承诺原值和历史。受影响项提示复核，确认前原期限仍生效。终止单独记录原因。已完成后有新需求另建关联项 |

[当前日期函数](../packages/shared/src/action-date.ts)只保留年月日。SA-04 将东八区到期日零点作为紧急判断。新增解析保留原文和精度。日期按本地日结束算逾期，明确时分按当地时刻。只有「周三下午」不伪造 15:00，只有「周五」且无可靠参照日就待核。可从有日期的原话换算「明天」，保留依据。用户自定复查时间独立保存。

三个时间各管一件事。销售答应周四 15:00 给答复，设 14:00 复查研发进度，又把一条简报推迟一小时。即使简报还没再出现，14:00 也要查研发进度，15:00 仍要提醒履约。分别用 `dueAt`、`reviewAt`、`wakeAt`，不能互相覆盖。

打开页面、恢复前台、材料发布、人工更新和跨日时重新查询。页面可见时按最近的 `reviewAt` 或有效期限设置一次唤醒，回来后按服务端时间补算。未打开应用时首版不发外部通知。检查时间不调用模型。若材料正在解析，先提示有新消息待核，保留硬期限，避免展示可能过时的催办稿。

**草稿只改受影响的句子**

- 发布或修订草稿时记录行动、项目成员、受众、引用字段与事实 ID、版本和规则版本。按引用反查受影响段落，以目标和输入版本去重。内容没变就停止向下更新。循环依赖放在同组核对。旧稿没有可靠引用时先暂停使用并补查。保留历史和人工正文，新稿仅供比较。已发内容不能撤回，必要时提示销售核对是否补充说明。
- 接 [产品规则](../apps/server/src/vault/cangting-policy.ts) 和 `reviewDraft`。重新检查收件人、可见内容、禁谈项、事实是否被替代和待决限制。改字、切人、撤权或引用变化立即撤销原通过状态。保存和复制、今后的导出都由服务端复核当前凭据，只返回核准正文。检查失败、过期、零规则、乱序或违规均不能放行。自动改写最多两轮，仍失败就给具体原因。
- 邱主任只看资料与到场人员，不提代理估价、望桐桥或公司介绍，不要求整套资料外发。贺工的维修框架和桥梁样表分开处理。内部研发稿写工况和未知风险，不代研发作承诺。切换受众须重新取材，不能只换称呼。

**独立回归样例，避免只认砚湖的说法**

沿用 [AH 测试材料](agent-harness-design.md) 和 [SA 回放](../apps/server/src/eval/sales-attention.ts)，以下数字不属于砚湖项目。

- m1「预算先按 180 万估。」到 m2「预算上限改为 150 万。我们希望做清理，请周三前回复。」保留原估与新上限。程序按同币种、同范围算 150 − 180 = −30 万，明确只是数值差，不写降价或成交。上限待确认，暂停引用旧估算的报价。确认、拒绝及撤销后都重算限制。不同币种、范围不算差额。
- m3「研发还没确认能不能做。」只说明可行性未定。周三前是客户请求，缺负责人和绝对日期。m4「清理先暂缓，查坝独立推进。」才允许把两项分开记录。原有回复承诺单独保留。没有 m4 时不能从预算变化推断业务范围。
- m5「进水口水深 11–12 米，露出旧绳，有缠绕风险。」只满足对应点位的范围值，材质仍未知。不能带入另一组样例里的铁丝和编织袋。核对无关的预算、查坝里程碑、业主稿和其他项目内容不变。

**写入、重试与回退**

SA-04 将单条 `attentionState` 保存在任务的 `impactPlanJson`，操作者固定为 `local-user`。首期先兼容读取。按事项拆分时，只有 `key` 和 `base` 都匹配才继承已读或暂缓。多用户开放前按用户和事项分别存储，用服务端身份替代固定值。`SALES_ATTENTION_SCOPE` 只限制试点范围，不能替代用户授权。

在 [Drizzle 定义](../apps/server/src/db/schema.ts) 和 [启动建表](../apps/server/src/db/index.ts) 同步增加行动历史和按事项保存的提醒。行动现值仍由已有 `action_roadmap` 保存，沿用原 ID，快照、人物和简报读取同一版本。旧完成项不复活，原人工修改不覆盖，未知历史留空。原件证明说过什么，人工决定另存操作人、原因、时间、前后版本。模型摘要和过期快照不能覆盖现值。

- 服务端先按权限过滤，再检索、聚合、算数量、给模型、回放和执行操作。只取必要片段，不把客户端传来的历史当授权。缺权限时不泄露项目名、人数或摘要。
- 重投按项目和原件指纹复用。同值新来源可按 KV-06 补证。提醒按用户、事项、实质变化或本轮复查时间去重。重连重放未收到的任务事件，已提交操作不得再执行。失败恢复复用现有检查点和发布记录。
- 每次写入校验版本、目标和请求键。同键同内容返回原结果，同键不同内容拒绝。旧版本返回 409，显示原版、现版和拟修改内容。撤销追加更正记录，重算后续影响，不抹掉已发生的沟通。新记录与旧版不兼容时只读，按 KV-08 成对恢复库与文件。
