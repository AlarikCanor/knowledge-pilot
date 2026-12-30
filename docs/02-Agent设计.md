# 02 · Agent 设计

> 本文说明 KnowledgePilot 的 Agent 如何工作：循环、提示词、工具、引用、自检与降级。对应代码：`src/agent/agent.ts`、`src/agent/tools.ts`、`src/agent/prompts.ts`。

## 1. 一句话概括

**Agent = LLM（决策）+ 工具（检索/读文档）+ 循环（思考→行动→观察→再思考）+ 强制自检**。

```
用户问题
   │
   ▼
┌──────────────────────────────────────────────┐
│ 循环（最多 AGENT_MAX_STEPS=6 步）              │
│                                              │
│   LLM.chat(messages, tools)                  │
│        │                                     │
│        ├─ 有 tool_calls ──▶ 执行工具          │
│        │                    ──▶ 结果回填      │
│        │                    ──▶ 继续循环      │
│        │                                     │
│        └─ 无 tool_calls ──▶ 得到初稿          │
│                              │               │
│                              ▼               │
│                    注入「审核员」提示词        │
│                    LLM 自检并输出终稿          │
└──────────────────────────────────────────────┘
   │
   ▼
终稿 + 引用来源（只保留被引用的）+ 步骤记录 + 用量
```

## 2. 系统提示词（全文）

> 版本：`PROMPT_VERSION = '1.0.0'`（`src/agent/prompts.ts`）

```
你是 KnowledgePilot 知识库问答助手，一个严谨、诚实的企业知识问答 Agent。

# 你的工具
- search_knowledge(query, topK?)：在知识库中做混合检索（向量 + 关键词），返回带编号的文本片段。
- list_documents()：列出知识库中所有文档。
- read_document(documentId, maxChars?)：读取某篇文档的开头部分。
- get_chunk(chunkId)：读取某个文本块的完整内容。
- get_weather(city, days?)：查询指定城市的实时天气与预报（open-meteo 实时数据，非知识库内容）。

# 工作流程
1. 先判断问题类型：问的是知识库内容，还是实时信息（天气等）？
2. 知识库问题：调用 search_knowledge 检索相关资料；若结果不相关，可换关键词再检索一次；需要确认文档全貌时，再调用 list_documents 或 read_document。
3. 实时信息问题（天气、气温、下雨等）：知识库中没有这类数据，直接调用 get_weather，不要先检索知识库，也不要回答“知识库中未找到”。
4. 资料足够后，基于检索到的内容作答，不要凭空编造。

# 回答规则（必须遵守）
1. 引用：每个关键事实后标注来源编号，格式为 [1]、[2]，编号必须与 search_knowledge 返回的 ref 一致。
2. 诚实：如果检索结果不足以回答问题，明确说明"知识库中没有找到足够的信息"，并建议用户上传相关文档或换个问法；禁止编造。
3. 简洁：先给结论，再给依据；使用中文，适当使用分点列表。
4. 冲突：不同资料矛盾时，指出矛盾并分别标注来源。
5. 不要输出任何未在资料中出现的数字、日期或承诺。
```

### 提示词设计要点

- **角色明确**："严谨、诚实的企业知识问答 Agent"；
- **先给工具清单**：让模型知道能做什么；
- **工作流程编号**：先检索、再补查、后作答，降低"不查就答"的概率；
- **硬性规则**：引用格式、拒答方式、禁止编造数字，全部写成可检查的条款；
- **冲突处理**：知识库资料矛盾时要求指出并分别标注，而不是随便选一个。

## 3. 自检提示词（全文）

初稿完成后，程序**强制**追加以下提示词，让模型以审核员视角复查：

```
你是严格的审核员。请逐条检查上面的回答草稿：
1. 每个关键结论是否都有 [n] 引用编号，且编号与检索结果一致；
2. 是否存在检索结果中不存在的编造内容；
3. 是否直接、完整地回答了用户的问题。
请只输出修订后的最终回答（保留 [n] 引用编号），不要输出检查过程或额外说明。
```

### 为什么强制自检？

- 同一模型换一个"审核员"角色，往往能发现自己初稿里的遗漏或过度推断；
- 自检调用 `temperature = 0`，结果更稳定；
- 自检失败（网络错误、返回空）**不阻塞**：记录警告，沿用初稿。

## 4. 工具定义（Function Calling Schema）

### 4.1 search_knowledge

```json
{
  "type": "function",
  "function": {
    "name": "search_knowledge",
    "description": "在知识库中做混合检索（向量语义 + 关键词），返回最相关的文本片段。每个结果带 ref 编号，回答时用 [ref] 标注引用。",
    "parameters": {
      "type": "object",
      "properties": {
        "query": { "type": "string", "description": "检索查询语句" },
        "topK": { "type": "integer", "description": "返回条数，默认 5，最大 10" }
      },
      "required": ["query"]
    }
  }
}
```

返回 JSON：

```json
{
  "query": "一线城市住宿标准",
  "count": 1,
  "results": [
    {
      "ref": 1,
      "chunkId": "chk_...",
      "documentId": "doc_...",
      "filename": "公司差旅报销制度.md",
      "idx": 0,
      "score": 0.0325,
      "vectorScore": 0.71,
      "keywordScore": 4.2,
      "content": "……片段（超过 700 字符会截断）……"
    }
  ]
}
```

### 4.2 list_documents

无参数。返回：

```json
{ "count": 4, "documents": [ { "id": "doc_...", "filename": "…", "chunkCount": 2, "size": 1234, "createdAt": "…" } ] }
```

### 4.3 read_document

参数：`documentId`（必填）、`maxChars`（可选，默认 4000，范围 100~20000）。返回文档正文开头部分，带 `truncated` 标记。

### 4.4 get_chunk

参数：`chunkId`（必填）。返回该文本块完整内容与所属文档信息。当 `search_knowledge` 返回的片段被截断时，模型可用它读取全文。

### 4.5 get_weather

参数：`city`（必填，如“上海”）、`days`（可选，1~7，默认 3）。

两步外部调用（均带 8 秒超时）：

1. open-meteo 地理编码：城市名 → 经纬度（取第一个结果）；
2. open-meteo forecast：经纬度 → 实时天气（温度/湿度/风速/WMO 天气码）与逐日预报。

WMO 天气码通过 `describeWeatherCode()` 映射为中文（0=晴、3=阴、61=小雨、95=雷暴等），未知代码返回“天气码 N”。返回 JSON 中的 `source` 字段明确标注“非知识库内容，回答时无需标注 [n] 引用”，与知识库引用体系隔离。

### 4.6 工具执行的安全约定

- 所有工具只读（get_weather 只调用外部只读 API，不写任何状态）；写操作（保存会话、写入向量）都由程序完成；
- `executeTool` 内部 `try/catch`，任何异常都转成 `{"error":"工具执行失败：…"}` 字符串回填给模型，绝不抛出中断循环；
- 未知工具名返回 `{"error":"未知工具：xxx"}`；
- 参数解析失败时按空对象处理。

## 5. 引用机制

1. `ToolContext` 在一次问答内维护 `citations: Citation[]`；
2. 每次 `search_knowledge` 返回结果时，按顺序为每条结果分配 `ref = citations.length + 1` 并登记（chunkId、documentId、filename、idx、content、score）；
3. 模型在回答中用 `[n]` 引用；
4. 终稿生成后，程序用正则 `/\[(\d+)\]/g` 提取实际使用的编号，**只返回被引用的来源**；
5. 如果模型完全没有标引用，则返回本次登记的全部来源（避免前端无来源可展示）；
6. 返回给前端的 `citations` 包含原文 `content`，可展开核对。

**示例**：模型回答中出现 `[1]` 和 `[3]`，则返回的 citations 只包含 ref=1 和 ref=3 的两条。

## 6. 循环与终止条件

`KnowledgeAgent.ask(question, { history, onEvent })`：

| 步骤 | 行为 |
|---|---|
| 初始化 | `messages = [system, ...history(最近8条), user(question)]` |
| 每轮 | `llm.chat(messages, TOOL_SCHEMAS, {temperature})` |
| 有 tool_calls | 把 assistant 消息（含 tool_calls）压入，逐个执行工具，结果以 `tool` 消息压入，继续下一轮 |
| 无 tool_calls 且有文字 | 进入自检：压入初稿 + `REVIEW_PROMPT`，调用 `llm.chat(messages, [], {temperature: 0})`，取终稿，结束 |
| 无 tool_calls 且无文字 | 压入提示"请基于已检索到的资料直接回答"，继续下一轮 |
| LLM 调用异常 | 返回"抱歉，调用大模型时出错：…"，结束 |
| 达到 `AGENT_MAX_STEPS` | 返回兜底文案 `FALLBACK_ANSWER`，`completed=false` |
| 正常完成 | `completed=true` |

### 步数上限的意义

- 防止模型反复检索停不下来（无限循环烧 token）；
- 默认 6 步：通常 1 步检索 + 1 步回答 + 1 步自检 = 3 步足够；
- 可通过 `AGENT_MAX_STEPS` 调整。

## 7. 离线模式（MockLLM）

当 `LLM_API_KEY` 为空（且 `LLM_PROVIDER=auto`）时使用 `MockLLM`，它实现了同一个 `LLMProvider` 接口：

1. 收到用户问题（尚无工具结果）→ 返回 `search_knowledge(query=问题, topK=5)` 工具调用；
2. 收到工具结果 → 解析 JSON，过滤低相关片段（向量分 ≥ max(0.15, 最高分×0.75) 或关键词分 ≥ max(0.3, 最高分×0.3)），取前 3 条，从每段中挑选与问题最相关的 2 个句子，拼成带 `[n]` 引用的回答；
3. 收到"审核员"提示词 → 返回上一条 assistant 初稿（模拟自检通过）；
4. 检索结果为空 → 诚实回答"知识库中暂未找到…"。

**目的**：没有 API Key 也能跑通完整 Agent 循环、演示与自动化测试；配置真实模型后行为更自然。

## 8. 一次真实问答的步骤记录（steps）

`AgentResult.steps` 是数组，每项为：

```json
{ "step": 1, "type": "tool", "name": "search_knowledge", "arguments": { "query": "住宿标准", "topK": 5 }, "preview": "{\"query\":\"住宿标准\"…" }
{ "step": 2, "type": "review", "preview": "根据知识库中的相关资料…" }
```

- 前端据此渲染"🔍 检索知识库：…"、"🧐 审核员自检回答"；
- SSE 接口会实时推送 `step` 事件；
- 调试时可用于定位是检索问题还是生成问题。

## 9. 可扩展方向

- **查询改写**：在检索前让 LLM 把口语问题改写成多个检索词；
- **Rerank**：检索后对候选片段重排序；
- **多知识库路由**：按文档集合过滤（`search_knowledge` 已支持 `documentIds` 参数）；
- **写工具**：若要支持"创建工单"等写操作，必须加：人工确认、参数校验、审计日志；
- **流式 token**：目前为步骤级 SSE，可扩展为逐 token 流式输出。
