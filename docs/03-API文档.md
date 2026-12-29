# 03 · API 文档

> 所有接口以 `http://localhost:3000` 为基地址。请求/响应均为 `application/json`（上传接口为 `multipart/form-data`，流式接口为 `text/event-stream`）。

## 目录

- [通用约定](#通用约定)
- [系统接口](#系统接口)
  - [GET /api/health](#get-apihealth)
  - [GET /api/stats](#get-apistats)
  - [GET /api/config](#get-apiconfig)
- [文档接口](#文档接口)
  - [GET /api/documents](#get-apidocuments)
  - [POST /api/documents](#post-apidocuments)
  - [DELETE /api/documents/:id](#delete-apidocumentsid)
  - [POST /api/search](#post-apisearch)
- [问答接口](#问答接口)
  - [POST /api/chat](#post-apichat)
  - [POST /api/chat/stream](#post-apichatstream)
- [会话接口](#会话接口)
  - [GET /api/sessions](#get-apisessions)
  - [GET /api/sessions/:id](#get-apisessionsid)
  - [DELETE /api/sessions/:id](#delete-apisessionsid)
- [错误格式](#错误格式)

---

## 通用约定

### 成功响应

直接返回业务 JSON，HTTP 状态码 2xx。

### 错误响应

统一格式：

```json
{
  "error": {
    "code": "BAD_REQUEST",
    "message": "question 不能为空"
  }
}
```

| HTTP 状态码 | code | 含义 |
|---|---|---|
| 400 | `BAD_REQUEST` / `NO_FILE` / `LIMIT_FILE_SIZE` | 参数错误 / 未上传文件 / 文件超限 |
| 404 | `NOT_FOUND` | 文档、会话或接口不存在 |
| 413 | `LIMIT_FILE_SIZE` | 文件超过大小上限 |
| 500 | `INTERNAL_ERROR` | 服务器内部错误 |

---

## 系统接口

### GET /api/health

健康检查，返回版本、当前 LLM / Embedding 提供方。

**响应示例**

```json
{
  "status": "ok",
  "version": "1.0.0",
  "promptVersion": "1.0.0",
  "time": "2026-12-29T01:34:07.455Z",
  "llm": { "provider": "mock", "model": "mock-extractive" },
  "embedding": { "provider": "local", "model": "local-hash-384", "dim": 384 }
}
```

### GET /api/stats

知识库与会话统计。

```json
{
  "documents": 4,
  "chunks": 5,
  "embeddings": 5,
  "dim": 384,
  "sessions": 2,
  "messages": 4
}
```

### GET /api/config

前端可见的配置（不含任何密钥）。

```json
{
  "version": "1.0.0",
  "llmProvider": "mock",
  "llmModel": "mock-extractive",
  "embeddingProvider": "local",
  "embeddingModel": "local-hash-384",
  "embeddingDim": 384,
  "chunkSize": 600,
  "chunkOverlap": 80,
  "retrievalTopK": 5,
  "agentMaxSteps": 6,
  "maxUploadMb": 20
}
```

---

## 文档接口

### GET /api/documents

列出知识库中的全部文档（按创建时间倒序）。

```json
{
  "total": 2,
  "documents": [
    {
      "id": "doc_8f297eff-f7c0-4343-887f-32b5bee89f18",
      "filename": "公司差旅报销制度.md",
      "mime": "text/markdown",
      "size": 1536,
      "sha256": "…",
      "status": "ready",
      "chunkCount": 1,
      "error": null,
      "createdAt": "2026-12-29T01:33:57.304Z"
    }
  ]
}
```

### POST /api/documents

上传一个或多个文件并入库。

**请求**：`multipart/form-data`

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `files`（或 `file`、任意字段名） | 文件 | 是 | 可多个；单个文件 ≤ `MAX_UPLOAD_MB` |

**示例**

```bash
curl -X POST http://localhost:3000/api/documents \
  -F "files=@sample-docs/公司差旅报销制度.md" \
  -F "files=@sample-docs/常见问题FAQ.txt"
```

**响应（201）**

```json
{
  "ok": true,
  "total": 2,
  "succeeded": 2,
  "failed": 0,
  "results": [
    {
      "filename": "公司差旅报销制度.md",
      "duplicate": false,
      "document": {
        "id": "doc_…",
        "filename": "公司差旅报销制度.md",
        "mime": "text/markdown",
        "size": 1536,
        "sha256": "…",
        "status": "ready",
        "chunkCount": 1,
        "error": null,
        "createdAt": "…"
      }
    }
  ],
  "errors": []
}
```

**部分失败（仍为 201）**

```json
{
  "ok": false,
  "total": 2,
  "succeeded": 1,
  "failed": 1,
  "results": [ { "filename": "a.md", "duplicate": false, "document": { … } } ],
  "errors": [ { "filename": "bad.exe", "message": "不支持的文件类型：.exe。支持：.pdf .docx …" } ]
}
```

**全部失败（400）**：`results` 为空，`errors` 列出每个文件的原因。

**去重**：若文件内容的 SHA-256 已存在，`duplicate` 为 `true`，返回已有文档记录，不重复入库。

### DELETE /api/documents/:id

删除文档，级联删除其文本块与向量。

```bash
curl -X DELETE http://localhost:3000/api/documents/doc_xxx
```

```json
{ "ok": true, "id": "doc_xxx" }
```

不存在时返回 404。

### POST /api/search

检索调试接口：直接返回混合检索结果，**不调用 LLM**。

**请求**

```json
{ "query": "住宿标准", "topK": 3 }
```

| 字段 | 类型 | 说明 |
|---|---|---|
| query | string | 必填 |
| topK | number | 可选，默认 5，范围 1~20 |

**响应**

```json
{
  "query": "住宿标准",
  "count": 2,
  "results": [
    {
      "chunkId": "chk_…",
      "documentId": "doc_…",
      "filename": "公司差旅报销制度.md",
      "idx": 0,
      "content": "……",
      "score": 0.0325,
      "vectorScore": 0.71,
      "keywordScore": 4.2
    }
  ]
}
```

---

## 问答接口

### POST /api/chat

**请求**

```json
{ "question": "一线城市住宿标准是多少？", "sessionId": "ses_xxx（可选）" }
```

| 字段 | 类型 | 说明 |
|---|---|---|
| question | string | 必填，非空 |
| sessionId | string | 可选；不传则新建会话；传不存在的 id 也会新建 |

**响应**

```json
{
  "sessionId": "ses_ff7fd1e2-8aeb-4ce2-8353-c394f205a4db",
  "answer": "根据知识库中的相关资料，整理回答如下：\n\n1. … [1]（来源：公司差旅报销制度.md）…",
  "citations": [
    {
      "ref": 1,
      "chunkId": "chk_…",
      "documentId": "doc_…",
      "filename": "公司差旅报销制度.md",
      "idx": 0,
      "content": "……完整片段……",
      "score": 0.0325
    }
  ],
  "steps": [
    { "step": 1, "type": "tool", "name": "search_knowledge", "arguments": { "query": "…", "topK": 5 }, "preview": "…" },
    { "step": 2, "type": "review", "preview": "…" }
  ],
  "usage": { "promptTokens": 0, "completionTokens": 0, "totalTokens": 0 },
  "provider": "mock",
  "model": "mock-extractive",
  "completed": true
}
```

**字段说明**

| 字段 | 说明 |
|---|---|
| sessionId | 会话 id，后续追问带上它即可多轮对话 |
| answer | 终稿文本，含 `[n]` 引用编号 |
| citations | 被终稿实际引用的来源（若终稿无引用则为全部登记来源） |
| steps | Agent 执行步骤（工具调用 / 自检） |
| usage | token 用量（真实 LLM 才有值，mock 为 0） |
| provider / model | 实际使用的 LLM 提供方与模型 |
| completed | 是否在步数上限内正常完成 |

### POST /api/chat/stream

与 `/api/chat` 相同的请求体，响应为 **SSE**（`text/event-stream`）。事件顺序：

| event | data | 说明 |
|---|---|---|
| `step` | `{ step, type: "tool", name, arguments }` 或 `{ step, type: "review" }` | Agent 每执行一步推送一次 |
| `answer` | 与 `/api/chat` 响应体相同 | 最终结果 |
| `done` | `{ sessionId }` | 结束标记 |
| `error` | `{ message }` | 出错时 |

**示例**

```bash
curl -N -X POST http://localhost:3000/api/chat/stream \
  -H "Content-Type: application/json" \
  -d '{"question":"年假有几天？"}'
```

```
event: step
data: {"step":1,"type":"tool","name":"search_knowledge","arguments":{"query":"年假有几天？","topK":5}}

event: step
data: {"step":2,"type":"review"}

event: answer
data: {"sessionId":"ses_…","answer":"…","citations":[…],"steps":[…],…}

event: done
data: {"sessionId":"ses_…"}
```

---

## 会话接口

### GET /api/sessions

```json
{
  "total": 1,
  "sessions": [
    { "id": "ses_…", "title": "一线城市住宿标准是多少？", "createdAt": "…", "updatedAt": "…", "messageCount": 2 }
  ]
}
```

### GET /api/sessions/:id

```json
{
  "session": { "id": "ses_…", "title": "…", "createdAt": "…", "updatedAt": "…" },
  "messages": [
    { "id": 1, "sessionId": "ses_…", "role": "user", "content": "…", "citations": [], "steps": [], "createdAt": "…" },
    { "id": 2, "sessionId": "ses_…", "role": "assistant", "content": "…", "citations": [ … ], "steps": [ … ], "createdAt": "…" }
  ]
}
```

不存在返回 404。

### DELETE /api/sessions/:id

```json
{ "ok": true }
```

不存在返回 404。删除会话会级联删除其消息。

---

## 错误格式

所有错误响应：

```json
{
  "error": {
    "code": "BAD_REQUEST",
    "message": "question 不能为空"
  }
}
```

常见错误：

| 场景 | HTTP | code | message |
|---|---|---|---|
| 未上传文件 | 400 | `NO_FILE` | 请使用 multipart/form-data 上传文件… |
| 文件超限 | 413 | `LIMIT_FILE_SIZE` | 文件超过大小上限（20MB） |
| 不支持的格式 | 400（在 errors 中） | — | 不支持的文件类型：.exe。支持：… |
| 内容为空 | 400（在 errors 中） | — | 未能从文档中解析出文本内容… |
| 空问题 | 400 | `BAD_REQUEST` | question 不能为空 |
| 文档不存在 | 404 | `NOT_FOUND` | 文档不存在：doc_xxx |
| 接口不存在 | 404 | `NOT_FOUND` | 接口不存在 |
