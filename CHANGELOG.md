# Changelog

所有重要变更都记录在此文件。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [1.1.0] - 2026-12-30

### 新增

- **get_weather 实时天气工具**：Agent 新增第 5 个工具，接入 open-meteo 免费天气 API（无需 Key）；两步调用（地理编码 → 实时天气 + 逐日预报），8 秒超时护栏；WMO 天气码中文映射（`describeWeatherCode`）；天气类问题不再被“知识库拒答”拦住，工具结果不参与 [n] 引用体系。
- 系统提示词升级至 v1.1.0：新增“先判断问题类型”分流规则（知识库问题走检索，实时信息问题直接调工具）。
- 新增测试 `weather-tool.test.ts`：WMO 码映射、工具注册、缺参容错、联网集成（网络不可达自动跳过）。

### 变更

- `TOOL_SCHEMAS` 由 4 个工具扩至 5 个；`executeTool` 分发器新增 `get_weather` 分支。
- 《02-Agent设计》同步新增 4.5 节工具说明与提示词摘录更新。

## [1.0.1] - 2026-12-29

### 文档

- 新增《00-项目总览与阅读指南》：核心概念通俗解释、功能清单、快速开始、术语表。
- 新增《06-离线模式详解：没有大模型，Agent 如何拥有心脏和大脑》：MockLLM 三条规则逐行讲解、LocalHashEmbedding 原理、完整消息流转实录、能力边界。
- 新增《07-代码导读：全项目文件地图》：每个文件职责、上传/问答两条调用链、关键代码讲解、加功能清单、调试技巧。
- 新增《08-常见问题与排错手册》：30 个常见问题与错误码速查。
- README 文档目录同步更新。

## [1.0.0] - 2026-12-29

### 新增

- **文档上传与解析**：支持 PDF、DOCX、MD、TXT、CSV、JSON、HTML 共 8 类格式；多文件上传；SHA-256 内容去重；大小校验。
- **文本切分**：段落 → 句子 → 硬切三级切分，相邻块带重叠。
- **向量数据库**：基于 Node 内置 `node:sqlite` 的嵌入式向量库，Float32 BLOB 存储，事务写入，级联删除；余弦相似度 + BM25 关键词双路检索 + RRF 融合。
- **Embedding 可插拔**：本地哈希嵌入（离线可用）与 OpenAI 兼容 `/embeddings` 两种实现。
- **LLM 可插拔**：OpenAI 兼容 Chat Completions（function calling）与离线 Mock（抽取式回答）。
- **Agent**：4 个工具（search_knowledge / list_documents / read_document / get_chunk）、强制自检轮、步数护栏、引用登记与过滤。
- **多轮会话**：会话与消息持久化、历史回看、删除。
- **Web 界面**：拖拽上传、文档管理、对话、引用卡片展开、历史会话、SSE 步骤实时展示。
- **REST API**：健康检查、统计、配置、文档 CRUD、检索调试、问答（JSON + SSE）、会话管理。
- **CLI**：`npm run ingest` 批量导入、`npm run ask` 命令行提问。
- **测试**：22 个用例（切分 / 解析 / 向量库 / Agent / API）。
- **部署**：Dockerfile（多阶段构建）、docker-compose.yml、健康检查。
- **文档**：README 与 5 篇设计文档（架构、Agent、API、部署、评测）。
