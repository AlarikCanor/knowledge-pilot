# Changelog

所有重要变更都记录在此文件。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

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
