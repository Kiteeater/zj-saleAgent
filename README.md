# 沧汀水下科技｜AI 销售项目知识库 Agent（砚湖水库场景 C）

> 为水下机器人销售「林可」打造的 **多源碎片信息同步 → 项目知识卡片仓库 → 强口径隔离草稿** 全栈 AI Agent 工作台。

## 核心设计理念（第一性原理）

工业 ToB 销售现场的真实痛点不是“写一篇会议纪要”，而是把**带 ASR 错词的录音、过时的旧项目卡、手机随记、多方微信聊天、以及跨项目串台杂事**，结合沧汀「汐眼 S2」的产品/研发/工程边界，实时编译成一个**可溯源、可增量更新、强口径隔离**的「项目知识卡片仓库」。

工作台将全部信息沉淀为 5 张可交互知识卡片：
1. **项目真相与冲突对账卡**：自动揪出新旧冲突（如“16 万”业主未听过、查坝与清杂物拆分、周四短会取消）并彻底剥离跨项目噪声（如贺旭夹带的望桐桥 7 号墩表格 PDF）。
2. **人物立场与口径红线卡**：还原录音匿名说话人（A=邱主任 / B=林可 / C=吕师傅 / D=贺旭），提取 5+ 条硬性沟通与保密红线。
3. **技术转译与能力边界卡**：纠偏 ASR 错词（`栏屋山→拦污栅`、`捞水草→缠绕杂物`），翻译技术术语并标定 S2 标准能力 vs 工程排期 vs 研发评估边界，列出阻塞报价的缺失参数。
4. **分阶段推进路线卡**：按 DDL 紧迫度排序的可勾选项行动清单，每条均可点击证据胶囊反查原文。
5. **分口径沟通与交付草稿卡**：按 **业主（邱主任）/ 代理商（贺旭）/ 内部研发团队** 物理隔离生成可直接复制的草稿，并经过 **确定性红线 Verifier** 审核——若触发违规（如泄露 16 万、越权承诺“保证清干净”、混入望桐桥、索要外发涉密整套图纸），Agent 将自动拦截打回并重写修正。

---

## 技术架构

```
React 19 + Vite + Zustand + Native CSS (apps/web)
        │  Hono RPC (端到端类型安全) + POST SSE (实时推理轨迹流)
        ▼
Hono (@hono/node-server) + Zod + Drizzle ORM + SQLite (apps/server)
        │
        ▼
DeepSeek Harness 内核 (@deepseek-ai/dsh-agent-loop@0.3.0-rc.5, 无 Shell 隔离态)
 ├── OpenAICompatibleLlmAdapter (兼容任意 OpenAI Chat Completions 接口)
 ├── 5 个纯业务领域 Tools (严禁挂载 bash/fs/pty 沙箱工具)
 │    ├── get_cangting_handbook       (沧汀 S2 手册与流程边界)
 │    ├── list_project_materials      (全量原始 + 新同步补充材料)
 │    ├── commit_truth_and_stakeholders
 │    ├── commit_tech_and_roadmap
 │    └── commit_and_verify_drafts    (内置确定性 Policy Verifier 阻塞重写闭环)
 └── Vault Diff Engine (跨运行版本对比：added / updated / resolved)
```

---

## 快速本地运行

### 1. 环境准备
- Node.js >= 22
- pnpm 10+

### 2. 安装依赖并配置模型 API

```bash
pnpm install
cp .env.example .env
```

编辑 `.env`，填入任意 OpenAI 兼容模型服务（如 DeepSeek / 通义千问 / 豆包 / OpenRouter / 自建代理等）：

```env
PORT=3001
DATABASE_URL=./data/knowledge-vault/cangting.db
LLM_BASE_URL=https://api.deepseek.com
LLM_MODEL=deepseek-chat
LLM_API_KEY=sk-your-api-key
```

> 也可以暂不填 `.env`，直接启动服务后在页面右上角「模型设置」弹窗中临时配置本次会话的 Base URL / Model / API Key（仅存于当前浏览器内存，不落盘）。

本地默认使用服务工作目录下的 `data/knowledge-vault/cangting.db` 与同目录的 `vault/`，首次启动为空库。旧版 `data/cangting.db` 和 `data/vault/` 保持独立。迁移前先在副本验证。显式设置的环境变量 `DATABASE_URL` 和 `VAULT_DIR` 优先。仅在独立演示库设置 `ENABLE_DEMO_SEED=1` 加载示例。

### 3. 启动开发或生产服务

```bash
# 本地开发（前端 Vite + 后端 Hono 热更新）
pnpm dev

# 或单进程生产构建运行（与 Docker / 云端形态完全一致）
pnpm build
pnpm start
# 访问 http://localhost:3001
```

### 4. 在线体验动态重跑
1. 打开页面即展示「砚湖水库大坝水下检查及进水口杂物清理（CT-26114）」完整原始材料与初始知识卡片仓库。
2. 点击左侧 **「+ 同步新信息」**，可直接点选预设场景（如 *“吕师傅补测 12 米水深与渔网材质”*、*“邱主任确认只报查坝”*）或自由编辑/修改任意材料。
3. 点击顶部 **「重新整理知识库」**，右侧实时流式展示 DeepSeek Harness 工具调用轨迹、Policy Verifier 红线自检过程，以及本次运行的 **知识卡片变更 Diff**。
4. 点击任意卡片中的 **证据胶囊**，左侧自动定位并高亮原文段落；点击 **「恢复场景 C 初始材料」** 可一键重置。

---

## Agent 效果评测与验证（Eval）

```bash
pnpm eval
```

评测套件（`apps/server/src/eval/`）包含两部分：
1. **确定性单测与红线对抗测试（离线即可运行）**：
   - 8 条红线 Verifier 对抗用例（验证对 16 万泄露、越权清理承诺、望桐桥串台、索要整套涉密照片、重复发公司介绍的 100% 拦截率，以及对合法否定表达与代理口径的 0% 误报率）。
   - Diff 引擎状态流转测试（验证缺失参数补齐后卡片自动标为 `resolved`）。
   - 场景 C 12 项黄金业务断言（总计 100 分，含 100% 证据链 ID 溯源校验）。
2. **在线 LLM A/B 评测（配置 `.env` 后自动运行）**：
   - 对比 `V1 Single-Prompt Baseline` vs `V2 DeepSeek Harness + Policy Verifier` 在场景 C 原始材料与动态增量变更（Mutation #1）上的得分、耗时与红线拦截次数，并生成 `eval-report.md`。

---

## 一键部署（Docker / Render / Railway）

```bash
# 本地或云主机 Docker Compose 一键拉起
docker compose up -d --build
```

仓库根目录已提供 [`Dockerfile`](./Dockerfile)、[`render.yaml`](./render.yaml) 和 [`railway.toml`](./railway.toml)，可直接关联 GitHub 仓库部署至 Render / Railway / Fly.io，并配置环境变量 `LLM_BASE_URL`、`LLM_MODEL`、`LLM_API_KEY`。

---

## 更多文档
- [AI 使用与开发过程说明](./docs/AI_DEV_NOTES.md)
