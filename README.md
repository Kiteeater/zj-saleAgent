# 沧汀水下科技 · AI 销售项目助手

给水下机器人销售「林可」用的项目资料整理与沟通助手：把杂乱的现场录音、旧项目卡、手机随记和微信记录丢进来，自动整理成清楚的项目档案、待办和分开写的沟通草稿。

**这个项目解决什么问题**

一线销售跑完现场，手里往往是一堆带错字的录音转写、过时的旧项目卡、手机便签、几波人的微信聊天，还经常混着别的项目的催办。这个工具结合沧汀「汐眼 S2」的产品边界和内部规矩，把这些碎片整理成 5 块信息：

- **项目现状与冲突**：挑出新旧矛盾（比如代理口头估了 16 万但业主没听过、查坝和清杂物要分开、周四短会不用去），并把别的项目的杂事（比如望桐桥 7 号墩表格）单独拎出去。
- **相关人员与沟通红线**：认出录音里每个人是谁、什么态度，列出不能说的话（比如别对业主提 16 万、别再发公司介绍、别要整套资料室老照片外发）。
- **技术评估与能力边界**：纠正听错的词（`栏屋山 → 拦污栅`、`捞水草 → 水下缠绕杂物`），用大白话写清哪些 S2 标准包能做、哪些要找工程排期、哪些必须找研发评估。
- **下一步待办**：按截止时间排好先后顺序，每条都能点回对应原话。
- **沟通草稿**：按业主、代理、内部研发分别写好能直接复制发微信的草稿，保存前自动过一遍红线检查，踩线会直接拦下并要求改好。

**技术栈**

- 前端：`apps/web`（React 19 + Vite + Zustand + 原生 CSS）
- 后端：`apps/server`（Hono + Zod + Drizzle ORM + SQLite）
- Agent 运行时：DeepSeek Harness（`@deepseek-ai/dsh-agent-loop`，只挂载项目业务工具，不开放 shell/文件系统），支持任意 OpenAI 兼容模型接口。
- 表达规范：内置说人话规则（`.agents/skills/humanizer-zh`、`.agents/skills/plain-human-chinese`、`.agents/rules/plain-human-chinese.md` 及 `apps/server/src/agent/plain-language-skill.ts`），保证项目文案和 Agent 输出精简直白、不堆砌二级三级标题。

**本地运行**

环境要求：Node.js >= 22，pnpm 10+。

```bash
pnpm install
cp .env.example .env
```

在 `.env` 里填任意 OpenAI 兼容模型配置（DeepSeek、通义千问、豆包、OpenRouter 或自建代理都可以）：

```env
PORT=3001
DATABASE_URL=./data/knowledge-vault/cangting.db
LLM_BASE_URL=https://api.deepseek.com
LLM_MODEL=deepseek-chat
LLM_API_KEY=sk-your-api-key
```

不改 `.env` 也可以直接启动，打开页面右上角「模型设置」临时填入 Base URL / Model / API Key（只保存在当前浏览器内存，不落盘）。

默认首次启动为空库，数据存在工作目录下的 `data/knowledge-vault/cangting.db` 和同目录 `vault/`。想加载砚湖水库等演示数据时，设置 `ENABLE_DEMO_SEED=1` 再启动，或跑 `pnpm --filter @cangting/server db:seed -- --reset`。

```bash
# 本地开发（前后端热更新）
pnpm dev

# 单进程生产构建与启动（访问 http://localhost:3001）
pnpm build
pnpm start
```

**测试与评测**

```bash
pnpm typecheck
pnpm lint
pnpm eval
```

`pnpm eval` 会运行离线单测、红线拦截对抗测试、Obsidian Markdown 档案与文件解析测试；如果 `.env` 里配了模型 Key，也会顺带跑在线模型对比评测。

**部署**

```bash
docker compose up -d --build
```

仓库里已带 [`Dockerfile`](./Dockerfile)、[`render.yaml`](./render.yaml) 和 [`railway.toml`](./railway.toml)，配好 `LLM_BASE_URL`、`LLM_MODEL`、`LLM_API_KEY` 即可部署。更多开发记录见 [AI 使用与开发过程说明](./docs/AI_DEV_NOTES.md)。
