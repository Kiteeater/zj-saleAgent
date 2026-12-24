# AI 使用与开发过程说明

> 对应提交要求第 3 项：技术方案、设计思路、与 AI 的分工、关键决策调整案例、收获与后续演进方向。

---

## 1. 业务拆解与产品设计思路

在通读竹间科技给出的三组拜访材料后，我没有把项目做成泛泛的“会议纪要摘要页”，而是先回归第一性原理：**工业 ToB 销售（林可）在拜访后真正卡住的，不是没记笔记，而是多方碎片信息彼此矛盾、技术术语与产品能力边界不清、以及“对业主 / 对代理 / 对内部”三条口径绝对不能串台。**

因此我选择信息密度最高、冲突与雷区最密集的 **场景 C（砚湖水库大坝水下检查及进水口杂物清理，CT-26114）** 作为主攻场景，并将产品形态定义为 **「项目知识卡片仓库（Knowledge Card Vault）」**：
- 左侧是**多源证据池**（原项目卡、匿名说话人录音转写、手机随记、多方微信聊天、以及销售随时同步的新消息），支持原地编辑、增删、一键重置；
- 右侧是 Agent 编译出的 **5 张结构化业务知识卡片**（冲突对账、人物与口径红线、技术转译与能力边界、DDL 推进路线、分口径隔离草稿），每条判断都绑定可点击溯源的原文证据胶囊，并在每次增量重跑后自动高亮 **Diff 变更**。

---

## 2. 技术方案概览

采用全栈 TypeScript Monorepo（`pnpm Workspaces + Biome`）：
- **Schema 单一事实源**：`packages/shared` 用 Zod 定义 5 张卡片与 SSE 追踪事件的强类型契约；`apps/server` 使用 `Drizzle ORM + SQLite`（配合 `drizzle-zod` 与 `drizzle-kit` 自动派生校验与迁移），做到零手写 SQL、二期可平滑切换 PostgreSQL + pgvector。
- **Agent 内核**：基于 **DeepSeek Harness（`@deepseek-ai/dsh-agent-loop@0.3.0-rc.5` + Cordis）** 构建**无 Shell 隔离态**纯领域工具编排内核，自研 `OpenAICompatibleLlmAdapter` 适配任意 OpenAI 兼容模型接口。
- **通信与前端**：后端用 `Hono` 提供类型安全的 Hono RPC 接口和 `POST SSE` 推理流（支持客户端断开自动 `AbortSignal` 中断 Agent）；前端用 `React 19 + Vite + Zustand + 原生现代 CSS` 构建左右分栏知识工作台。
- **验证与优化（Eval）**：在 `apps/server/src/eval/` 中构建了离线确定性红线对抗测试（8 条用例）+ 12 项业务黄金断言（100 分制）+ 在线 `V1 单轮 Prompt Baseline` vs `V2 DeepSeek Harness + Policy Verifier` A/B 对比脚本与动态增量变更用例。

---

## 3. 与 AI 工具的分工方式

开发过程中，我与 AI 编程助手（Antigravity）形成了清晰的 **“人定边界与验收、AI 负责脚手架与并行编码、共同排障与压测”** 分工：
- **我负责**：业务场景第一性原理抽象、选定场景 C 与“知识卡片仓库”产品模型、确定全栈技术栈与安全边界（禁用 Shell/FS 沙箱）、审阅每个关键架构决策与交互细节、准备评测用例与最终验收。
- **AI 负责**：快速下载并解析飞书原始附件、搭建 Monorepo 工程骨架与 Drizzle/Zod 强类型代码、实现 DeepSeek Harness 适配器与前端 5 张卡片组件、编写自动化 Eval 脚本与 Docker 部署文件。

---

## 4. 具体案例：我如何判断、调整并改进 AI 给出的方案

### 案例一：推翻 AI 初始引入的 `dsh-sdk-minimal` 全家桶，重构为“无 Shell 隔离态” Harness 内核
- **AI 最初的方案**：按照技术栈偏好，AI 最初直接在 `apps/server/package.json` 中安装了 `@deepseek-ai/dsh-sdk-minimal` 和 `@deepseek-ai/dsh-tools`。
- **我的判断与发现**：
  1. 实测安装后发现 `dsh-sdk-minimal` 通过 `cordis.patch.yml` 捆绑了近 70MB 的 `libreoffice-kit`、`node-pty` 以及 `bash`/`filesystem` 沙箱工具，且不同子包 RC 版本存在 ESM 导出不兼容（`buildForkSeed` 缺失）；
  2. 更关键的是**安全与业务边界问题**：这是一个面向公网评审人员开放、允许自由输入文本重跑的在线作品，一旦挂载 bash/文件工具，就存在 Prompt Injection 越权执行命令的风险，而销售知识整理本质上只需要纯内存/数据库领域工具。
- **调整与改进**：我要求移除 `dsh-sdk-minimal` 与全部系统级工具包，改为精准锁定 `@deepseek-ai/dsh-*@0.3.0-rc.5` + `@deepseek-ai/cordis@4.2.1` 的最小运行时集合，在 `harness-runner.ts` 中手动注册 8 个核心 Cordis 服务并仅挂载 5 个纯业务 `defineTool` 工具。结果依赖安装时间骤降至 2.6 秒，容器启动约 150ms，且彻底消除了公网 Prompt Injection 触达宿主机命令行的隐患。

### 案例二：从“Prompt 提醒红线”升级为“确定性 Policy Verifier 阻塞重写闭环”
- **AI 最初的方案**：早期设计中，渠道隔离与保密红线（如严禁对邱主任提 16 万、严禁承诺“保证清干净”、严禁混入望桐桥 7 号墩）主要靠 System Prompt 约束 LLM 生成草稿。
- **我的判断与发现**：在真实多源冲突材料下，LLM 很容易在总结上下文时“好心办坏事”——例如给业主的微信草稿里顺口带出“关于 16 万的报价”或“望桐桥表格已一并处理”，仅靠 Prompt 无法提供可量化的安全下限。
- **调整与改进**：我将 `commit_and_verify_drafts` 工具设计成 **“生成 → 确定性规则引擎校验（`verifyDraftsAgainstPolicy`） → 违规拦截打回 → Harness 自动重写修正（最多 2 轮）”** 的硬闭环，同时加入了否定语境识别（防止把内部研发草稿里的“绝不承诺保证清干净”误判为违规），并用 8 条正反对抗用例在 `pnpm eval` 中持续回归验证（拦截率 5/5、误报率 0/3）。

---

## 5. 学到了什么 & 后续演进方向

### 收获
1. **Agent 工程化的核心是“可控性”而非“堆 Prompt”**：把开放文本拆成有先后依赖的领域 Tool 调用 + 确定性 Verifier 门禁 + 结构化 Diff 反馈，才能让 Agent 在真实 ToB 场景里稳定交付。
2. **端到端强类型契约极大降低全栈迭代成本**：Zod Schema + Hono RPC + Drizzle 让前后端联调几乎零字段错位，改动一处契约即可全栈编译期暴露问题。

### 后续演进方向
1. **接入场景 A（高校科研）与场景 B（桥梁巡查 + Excel 表格）**：当前数据库表结构与知识卡片 Schema 均为通用设计，后续可直接扩展项目切换器与表格结构化解析工具。
2. **持久化向二期云架构演进**：将 SQLite 无缝切换为 PostgreSQL 17 + `pgvector` + Redis，支持跨历史项目的案例语义检索与多销售并发协作。
3. **更细粒度的评测集**：扩充更多多轮增量变更（Mutation）和边界噪声测试，沉淀持续回归的 Eval Scorecard。
