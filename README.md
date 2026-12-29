# KnowledgePilot · 知识问答 Agent 系统

> 上传文档 → 自动解析切分 → 向量入库 → Agent 检索作答 → 每个结论都有来源可查。

[![Node](https://img.shields.io/badge/Node.js-%E2%89%A522.5-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![License](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Tests](https://img.shields.io/badge/tests-22%20passing-brightgreen.svg)](#测试)

**仓库地址**：<https://gitee.com/Canor/knowledge-pilot>

---

## 目录

- [项目简介](#项目简介)
- [功能特性](#功能特性)
- [技术栈](#技术栈)
- [系统架构](#系统架构)
- [快速开始](#快速开始)
- [配置说明](#配置说明)
- [使用方式](#使用方式)
  - [1. Web 界面](#1-web-界面)
  - [2. REST API](#2-rest-api)
  - [3. 命令行](#3-命令行)
- [项目结构](#项目结构)
- [测试](#测试)
- [Docker 部署](#docker-部署)
- [设计亮点](#设计亮点)
- [文档](#文档)
- [路线图](#路线图)
- [License](#license)

---

## 项目简介

**KnowledgePilot** 是一个功能完整的**知识库问答 Agent 系统**：

- 你把 PDF、Word、Markdown、TXT、CSV、JSON、HTML 等文件上传到知识库；
- 系统自动解析文本、切分段落、向量化并写入**向量数据库**（SQLite 嵌入式存储 + 精确余弦检索 + BM25 关键词混合检索）；
- 提问时，**Agent** 自主调用检索工具、汇总资料、生成带 `[1] [2]` 来源编号的回答，并强制进行一轮"审核员"自检；
- 所有引用都能在回答下方展开查看原文片段，可核对、可追溯。

**最大特点：开箱即跑，零外部服务。**

- 不配置任何 API Key 也能完整运行（内置离线哈希嵌入 + 抽取式 Mock 回答）；
- 配置 `LLM_API_KEY` 后自动切换为真实大模型（OpenAI 兼容接口，支持 DeepSeek、通义、智谱、Ollama 等）；
- 不需要安装 Python、不需要 Docker、不需要独立向量数据库服务——只需 Node.js ≥ 22.5。

## 功能特性

| 模块 | 能力 |
|---|---|
| 📤 **文件上传解析** | 支持 PDF / DOCX / MD / TXT / CSV / JSON / HTML 共 8 类格式；拖拽或点击上传；多文件批量上传；SHA-256 内容去重；20MB 大小限制 |
| ✂️ **智能切分** | 按段落 → 句子 → 硬切三级切分；相邻块带重叠（overlap），避免关键句被切断 |
| 🧮 **向量数据库** | 基于 Node 内置 `node:sqlite` 的嵌入式向量库；Float32 BLOB 存储；余弦相似度 + BM25 关键词双路检索；RRF 倒数排名融合；持久化到单个 `.db` 文件 |
| 🔌 **Embedding 可插拔** | 默认本地哈希嵌入（离线可用）；可切换 OpenAI 兼容 `/embeddings` 接口（含批量请求、超时与错误处理） |
| 🤖 **Agent 问答** | 完整 ReAct 循环（思考→调工具→观察→再思考）；4 个工具（检索/列文档/读文档/读文本块）；强制自检轮；步数与调用上限护栏 |
| 🔗 **引用溯源** | 每条事实标注 `[n]`，回答下方展示来源卡片（文件名、块号、相关度、原文片段，可展开） |
| 💬 **多轮会话** | 会话与消息持久化到 SQLite；同一会话带最近 12 条历史；支持历史会话回看、切换、删除 |
| ⚡ **流式反馈** | SSE 接口实时推送 Agent 的每一步（检索 → 自检 → 回答），前端实时展示 |
| 🖥️ **Web 界面** | 原生 JS 单页应用：知识库管理、拖拽上传、对话、引用卡片、会话列表；响应式布局；无前端构建步骤 |
| 🛠️ **CLI 工具** | `npm run ingest` 批量导入目录；`npm run ask` 命令行提问 |
| 🧪 **自动化测试** | 22 个测试用例覆盖切分、解析、向量检索、Agent、HTTP API 全链路（`node:test`） |
| 🐳 **容器化部署** | 多阶段构建 Dockerfile、docker-compose.yml、健康检查 |

## 技术栈

| 层次 | 选型 | 说明 |
|---|---|---|
| 运行时 | **Node.js 24**（要求 ≥ 22.5） | 内置 `node:sqlite`、`fetch`、`AbortSignal.timeout` |
| 语言 | **TypeScript 5+**（ESM，strict） | 全量类型标注，`tsc --noEmit` 零错误 |
| Web 框架 | **Express 4** | 路由 + 静态资源 + 统一错误处理 |
| 文件上传 | **Multer 2**（内存存储） | 不落临时文件，直接解析入库 |
| 文档解析 | **pdf-parse**（PDF）、**mammoth**（DOCX）、自研（HTML/JSON/TXT/MD） | |
| 向量数据库 | **SQLite（node:sqlite）+ 自研 VectorStore** | 持久化、事务、余弦 + BM25 + RRF |
| LLM 接入 | **OpenAI 兼容 Chat Completions**（function calling） | 兼容 DeepSeek / 通义 / 智谱 / Ollama |
| 离线兜底 | 自研 LocalHashEmbedding + MockLLM | 无 Key 也能跑通全流程 |
| 前端 | 原生 HTML / CSS / JavaScript | 零构建、零依赖 |
| 测试 | `node:test` + `tsx` | 22 个用例 |
| 部署 | Docker 多阶段构建 + docker-compose | |

## 系统架构

```mermaid
flowchart LR
    subgraph Client["客户端"]
        UI["Web 界面<br/>public/"]
        APIUser["REST API / CLI"]
    end

    subgraph Server["KnowledgePilot 服务 (Express)"]
        R1["/api/documents<br/>上传 / 列表 / 删除"]
        R2["/api/chat<br/>问答 / SSE"]
        R3["/api/sessions<br/>会话"]
        DS["DocumentService<br/>解析→切分→向量化→入库"]
        CS["ChatService<br/>会话管理"]
        AG["KnowledgeAgent<br/>工具调用循环 + 自检"]
    end

    subgraph Core["核心能力"]
        P["Parsers<br/>PDF/DOCX/MD/TXT/HTML…"]
        CH["Chunker<br/>段落切分 + 重叠"]
        EMB["EmbeddingProvider<br/>local / openai"]
        LLM["LLMProvider<br/>openai / mock"]
        VS["VectorStore<br/>余弦 + BM25 + RRF"]
        DB[("SQLite<br/>documents / chunks<br/>embeddings / sessions / messages")]
    end

    UI --> R1 & R2 & R3
    APIUser --> R1 & R2 & R3
    R1 --> DS --> P --> CH --> EMB --> VS --> DB
    R2 --> CS --> AG
    AG -->|"search_knowledge 等 4 个工具"| VS
    AG --> EMB
    AG --> LLM
    CS --> DB
```

### 两条核心数据流

**① 上传入库**

```
文件缓冲区
  → 格式校验（扩展名 + 大小）
  → SHA-256 去重（已存在直接返回）
  → parseFile() 解析为纯文本
  → chunkText() 切分为带重叠的文本块
  → embedding.embed() 批量向量化
  → vectorStore.insertDocument() 事务写入（documents + chunks + embeddings）
```

**② 提问回答**

```
用户问题
  → ChatService 加载会话历史（最近 12 条）
  → KnowledgeAgent 循环：
       LLM 决定调用 search_knowledge
       → 混合检索（向量余弦 + BM25 → RRF 融合）
       → 结果带 ref 编号回填给 LLM
       LLM 生成带 [n] 引用的初稿
       → 程序强制注入"审核员"提示词 → LLM 自检修订
  → 保存用户消息与助手回答（含引用与步骤）
  → 返回 answer + citations + steps + usage
```

## 快速开始

### 环境要求

- **Node.js ≥ 22.5**（推荐 24，需内置 `node:sqlite`）
- npm ≥ 10
- 无需 Python、无需独立数据库

### 五步启动

```bash
# 1. 克隆仓库
git clone https://gitee.com/Canor/knowledge-pilot.git
cd knowledge-pilot

# 2. 安装依赖
npm install

# 3. 准备配置（可选：不配置也能以离线模式运行）
cp .env.example .env
# 想用真实大模型：编辑 .env，填入 LLM_API_KEY（如 DeepSeek、通义等）

# 4. 导入示例文档（4 篇，共 5 个文本块）
npm run ingest -- ./sample-docs

# 5. 启动服务
npm run dev
# 打开 http://localhost:3000
```

> 生产构建：`npm run build && npm start`。

### 不配置 API Key 会怎样？

系统会自动降级到**离线模式**：

- Embedding：`LocalHashEmbedding`（中文单字+二元组 / 英文单词哈希到 384 维，余弦相似度检索）
- LLM：`MockLLM`（模拟 Agent 调用检索工具，并做抽取式回答）

所有功能（上传、检索、引用、会话、SSE）都可以完整体验，测试也基于离线模式跑通。

### 配置真实大模型

编辑 `.env`（以 DeepSeek 为例）：

```bash
LLM_PROVIDER=openai
LLM_BASE_URL=https://api.deepseek.com/v1
LLM_API_KEY=sk-你的key
LLM_MODEL=deepseek-chat

# Embedding 两种选择：
# 方式 A：用 OpenAI 兼容的 embedding 接口
EMBEDDING_PROVIDER=openai
EMBEDDING_BASE_URL=https://api.openai.com/v1
EMBEDDING_API_KEY=sk-你的key
EMBEDDING_MODEL=text-embedding-3-small
# 方式 B：保持本地哈希嵌入（无需额外费用）
# EMBEDDING_PROVIDER=local
```

> ⚠️ 更换 Embedding 模型/维度后，旧向量与新查询向量不再同维，需清空 `data/knowledge.db` 重新导入（或删除旧文档重新上传）。

## 配置说明

所有配置通过环境变量或 `.env` 提供，完整示例见 [`.env.example`](.env.example)。

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `3000` | HTTP 监听端口 |
| `HOST` | `0.0.0.0` | HTTP 监听地址 |
| `DATA_DIR` | `./data` | 数据目录 |
| `DB_PATH` | `./data/knowledge.db` | SQLite 数据库文件路径 |
| `LLM_PROVIDER` | `auto` | `auto`（有 Key 用 openai，否则 mock）/ `openai` / `mock` |
| `LLM_BASE_URL` | `https://api.deepseek.com/v1` | OpenAI 兼容接口地址 |
| `LLM_API_KEY` | 空 | API Key |
| `LLM_MODEL` | `deepseek-chat` | 对话模型 |
| `LLM_TEMPERATURE` | `0.2` | 采样温度 |
| `LLM_TIMEOUT_MS` | `60000` | LLM 请求超时 |
| `EMBEDDING_PROVIDER` | `auto` | `auto` / `openai` / `local` |
| `EMBEDDING_BASE_URL` | 同 `LLM_BASE_URL` | Embedding 接口地址 |
| `EMBEDDING_API_KEY` | 同 `LLM_API_KEY` | Embedding API Key |
| `EMBEDDING_MODEL` | `text-embedding-3-small` | Embedding 模型 |
| `EMBEDDING_DIM` | `384` | 本地哈希嵌入维度（仅 local 生效） |
| `CHUNK_SIZE` | `600` | 每块最大字符数 |
| `CHUNK_OVERLAP` | `80` | 相邻块重叠字符数 |
| `MAX_UPLOAD_MB` | `20` | 单文件大小上限（MB） |
| `AGENT_MAX_STEPS` | `6` | Agent 最大循环步数 |
| `RETRIEVAL_TOP_K` | `5` | 检索默认返回条数 |

## 使用方式

### 1. Web 界面

启动后访问 `http://localhost:3000`：

- **左侧**：拖拽/点击上传文件；文档列表（显示块数、大小、时间，可删除）；历史会话列表；
- **右侧**：对话区。回答中的 `[1]` 对应下方「参考来源」卡片，点击「展开」看完整片段；
- **顶部**：当前 LLM / Embedding 提供方、文档数、文本块数；
- 按 `Enter` 发送，`Shift+Enter` 换行。

### 2. REST API

完整接口文档见 [`docs/03-API文档.md`](docs/03-API文档.md)。常用示例：

```bash
# 健康检查
curl http://localhost:3000/api/health

# 上传文件（可多文件）
curl -X POST http://localhost:3000/api/documents \
  -F "files=@sample-docs/公司差旅报销制度.md"

# 提问
curl -X POST http://localhost:3000/api/chat \
  -H "Content-Type: application/json" \
  -d '{"question":"一线城市住宿标准是多少？"}'

# 检索调试（不经过 LLM）
curl -X POST http://localhost:3000/api/search \
  -H "Content-Type: application/json" \
  -d '{"query":"住宿标准","topK":3}'

# 查看统计
curl http://localhost:3000/api/stats
```

### 3. 命令行

```bash
# 批量导入一个目录（递归收集受支持的文件）
npm run ingest -- ./sample-docs

# 命令行提问
npm run ask -- "一线城市住宿标准是多少？"

# 继续某个会话
npm run ask -- --session ses_xxx "那其他城市呢？"
```

## 项目结构

```
knowledge-pilot/
├── src/
│   ├── index.ts                 # 服务入口（启动、优雅退出）
│   ├── app.ts                   # Express 应用组装（中间件、路由、错误处理）
│   ├── container.ts             # 依赖容器（组装所有服务）
│   ├── config.ts                # 配置加载（.env 解析 + 默认值 + 覆盖）
│   ├── logger.ts                # 日志工具
│   ├── db/
│   │   ├── database.ts          # SQLite 初始化与表结构
│   │   └── vector-store.ts      # 向量数据库（余弦 + BM25 + RRF）
│   ├── ingest/
│   │   ├── parsers.ts           # 多格式文档解析
│   │   └── chunker.ts           # 文本切分器
│   ├── embedding/
│   │   ├── types.ts             # Embedding 接口
│   │   ├── local-embedding.ts   # 本地哈希嵌入（离线）
│   │   └── openai-embedding.ts  # OpenAI 兼容 Embedding
│   ├── llm/
│   │   ├── types.ts             # LLM 接口与消息类型
│   │   ├── openai-llm.ts        # OpenAI 兼容对话（function calling）
│   │   └── mock-llm.ts          # 离线模拟 LLM（抽取式回答）
│   ├── agent/
│   │   ├── prompts.ts           # 系统提示词 + 自检提示词
│   │   ├── tools.ts             # 4 个工具的定义与执行器
│   │   └── agent.ts             # Agent 循环（工具调用 + 强制自检）
│   ├── services/
│   │   ├── document-service.ts  # 上传入库流水线
│   │   └── chat-service.ts      # 会话管理
│   ├── routes/
│   │   ├── system.ts            # /api/health /api/stats /api/config
│   │   ├── documents.ts         # /api/documents /api/search
│   │   └── chat.ts              # /api/chat /api/sessions
│   ├── cli/
│   │   ├── ingest.ts            # 批量导入 CLI
│   │   └── ask.ts               # 命令行提问
│   └── types/pdf-parse.d.ts     # 第三方库类型补充
├── public/                      # 前端（原生 HTML/CSS/JS）
│   ├── index.html
│   ├── styles.css
│   └── app.js
├── tests/                       # 测试（node:test + tsx）
│   ├── chunker.test.ts
│   ├── parser.test.ts
│   ├── vector-store.test.ts
│   ├── agent.test.ts
│   └── api.test.ts
├── sample-docs/                 # 示例文档（4 篇）
├── docs/                        # 项目文档
│   ├── 00-项目总览与阅读指南.md
│   ├── 01-架构设计.md
│   ├── 02-Agent设计.md
│   ├── 03-API文档.md
│   ├── 04-部署指南.md
│   ├── 05-评测方案.md
│   ├── 06-离线模式详解-没有大模型Agent如何运行.md
│   ├── 07-代码导读-全项目文件地图.md
│   └── 08-常见问题与排错手册.md
├── Dockerfile
├── docker-compose.yml
├── .env.example
├── tsconfig.json
├── package.json
├── CHANGELOG.md
├── LICENSE
└── README.md
```

## 测试

```bash
npm test          # 运行 22 个测试用例（离线模式，无需任何 API Key）
npm run typecheck # TypeScript 严格类型检查
```

测试覆盖：

| 测试文件 | 覆盖内容 | 用例数 |
|---|---|---|
| `chunker.test.ts` | 文本清洗、短文本、长文本切分、重叠、超长硬切、token 估算 | 6 |
| `parser.test.ts` | 扩展名识别、MD/TXT 解析、HTML 去标签与脚本、JSON、异常类型 | 6 |
| `vector-store.test.ts` | 分词、向量检索命中、文档过滤、级联删除、SHA-256 去重 | 4 |
| `agent.test.ts` | 入库→检索→问答带引用→会话持久化、空库诚实回答、删除后检索不到 | 3 |
| `api.test.ts` | 健康检查、multipart 上传、列表、问答、检索、删除、错误码 | 3 |

## Docker 部署

```bash
# 方式一：docker compose（推荐）
cp .env.example .env   # 可选：填 LLM_API_KEY
docker compose up -d --build

# 方式二：docker build / run
docker build -t knowledge-pilot .
docker run -d -p 3000:3000 -v $(pwd)/data:/app/data \
  -e LLM_API_KEY=sk-xxx knowledge-pilot
```

访问 `http://localhost:3000`。数据持久化在挂载的 `./data` 目录。更多部署方式（Nginx、systemd、备份）见 [`docs/04-部署指南.md`](docs/04-部署指南.md)。

## 设计亮点

1. **零外部服务的向量数据库**：直接使用 Node 24 内置 `node:sqlite`，向量以 Float32 BLOB 存储，单文件数据库随项目走，备份即复制 `.db` 文件。
2. **混合检索 + RRF 融合**：向量余弦（语义相近）+ BM25 风格关键词（专有名词精确匹配），两路排名用倒数排名融合，比单一检索更稳。
3. **引用编号贯穿全链路**：工具返回的每个片段带 `ref`，最终回答用 `[n]` 标注，返回的 `citations` 只保留真正被引用的来源，前端可展开看原文。
4. **强制自检轮**：初稿生成后，程序自动注入"审核员"提示词让模型复查一遍，降低编造与遗漏；自检失败时沿用初稿不阻塞。
5. **离线兜底、开箱即跑**：没有 API Key 时自动切换本地哈希嵌入 + Mock LLM，全部功能与测试可运行；有 Key 时无缝切换真实模型。
6. **工具异常不中断**：`executeTool` 统一捕获异常并转成 JSON 字符串喂回模型，Agent 不会因一个工具失败而崩溃。
7. **安全默认**：上传文件在内存中处理不落盘；`.env` 与 `data/` 已加入 `.gitignore`；API 不返回任何密钥；前端渲染统一 HTML 转义防 XSS。
8. **可测试性**：依赖通过容器注入，测试用 `:memory:` 数据库 + mock 提供方，跑完即销毁，互不污染。

## 文档

| 文档 | 内容 |
|---|---|
| [docs/00-项目总览与阅读指南.md](docs/00-项目总览与阅读指南.md) | 项目是什么、五大概念通俗解释、功能清单、快速开始、文档地图、术语表 |
| [docs/01-架构设计.md](docs/01-架构设计.md) | 总体架构、模块职责、数据库表结构、向量检索算法、扩展点 |
| [docs/02-Agent设计.md](docs/02-Agent设计.md) | Agent 循环、提示词全文、工具 Schema、引用机制、终止条件、离线模式 |
| [docs/03-API文档.md](docs/03-API文档.md) | 全部 REST 接口的请求/响应示例 |
| [docs/04-部署指南.md](docs/04-部署指南.md) | 本地、Docker、Nginx、systemd、备份、安全清单 |
| [docs/05-评测方案.md](docs/05-评测方案.md) | 评测集设计、指标定义、测试方法、优化路线 |
| [docs/06-离线模式详解-没有大模型Agent如何运行.md](docs/06-离线模式详解-没有大模型Agent如何运行.md) | **没有大模型时 Agent 的心脏与大脑是什么**：MockLLM 三条规则、本地哈希嵌入原理、完整心跳实录、哪些真哪些模拟 |
| [docs/07-代码导读-全项目文件地图.md](docs/07-代码导读-全项目文件地图.md) | 每个文件干什么、两条调用链、关键代码讲解、如何加功能、调试技巧 |
| [docs/08-常见问题与排错手册.md](docs/08-常见问题与排错手册.md) | 安装/运行/上传/检索/模型/部署各类故障排查与错误码速查 |
| [CHANGELOG.md](CHANGELOG.md) | 版本变更记录 |

## 路线图

- [ ] 更多格式：PPTX、XLSX、扫描件 OCR
- [ ] 重排序（Rerank）与查询改写
- [ ] 流式 token 输出（目前为步骤级 SSE）
- [ ] 用户体系与文档权限
- [ ] 向量索引升级：HNSW / IVF（大规模场景）
- [ ] 管理后台：文档预览、分块查看、重新索引
- [ ] 评测自动化：固定评测集 + 一键跑分

## License

[MIT](LICENSE) © 2026 Canor
