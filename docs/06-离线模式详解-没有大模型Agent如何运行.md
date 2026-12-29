# 06 · 离线模式详解：没有大模型，Agent 如何拥有心脏和大脑

> 这是本套文档里最特别的一篇。很多人看到"KnowledgePilot 不配置 API Key 也能问答"会疑惑：**没有调用大模型，Agent 怎么跑起来的？**
> 答案是：**心脏是真的，大脑是规则模拟的。** 本文把这件事讲透——包括 MockLLM 的每一行逻辑、本地哈希嵌入的原理、一次完整问答的消息流转实录，以及哪些是真的、哪些是模拟的。

## 1. 先给结论：谁是心脏，谁是大脑？

| 角色 | 是什么 | 在哪 | 离线模式下 |
|---|---|---|---|
| **心脏**（心跳/循环） | Agent 循环：思考 → 调工具 → 看结果 → 再思考 → 自检 → 终稿 | `src/agent/agent.ts` | **真的**，照常跳动 |
| **大脑**（决策与表达） | 决定"要不要调工具、调哪个、怎么回答" | `src/llm/*` | **规则替身**：`MockLLM` |
| **记忆编码**（把文字变成可检索的坐标） | Embedding：文本 → 向量 | `src/embedding/*` | **本地哈希**：`LocalHashEmbedding` |
| **记忆库**（存坐标和原文） | 向量数据库 | `src/db/vector-store.ts` + SQLite | **真的** |
| **手脚**（执行具体动作） | 工具：检索、列文档、读文档、读块 | `src/agent/tools.ts` | **真的** |
| **五感/入口** | HTTP 服务、文件解析、切分 | `src/routes/*`、`src/ingest/*` | **真的** |

一个比喻：

> 一辆车的发动机、方向盘、刹车、油箱、道路都是真的；只是"驾驶员"换成了一个按固定规则打方向的小机器人。
> 车能跑（心脏在跳、手脚在动），但驾驶员不会思考（大脑是模拟的）。

## 2. 关键设计：接口与实现分离

Agent 循环只依赖 `LLMProvider` 接口，不关心背后是谁：

```ts
// src/llm/types.ts
export interface LLMProvider {
  readonly name: string;
  readonly model: string;
  chat(
    messages: ChatMessage[],
    tools: ToolSchema[],
    options?: ChatOptions,
  ): Promise<LLMResponse>;   // { content, toolCalls, usage }
}
```

同一个接口有两个实现：

| 实现 | 文件 | 行为 |
|---|---|---|
| `OpenAIChatLLM` | `src/llm/openai-llm.ts` | 调用真实大模型的 `/chat/completions`（含 function calling） |
| `MockLLM` | `src/llm/mock-llm.ts` | 按照固定规则返回 `toolCalls` 或 `content`，模拟模型输出协议 |

`src/container.ts` 根据配置选择：

```ts
const embKind = resolveEmbeddingProvider(config);  // auto：有 Key → openai，否则 local
const llmKind = resolveLlmProvider(config);        // auto：有 Key → openai，否则 mock
const llm = llmKind === 'openai' ? new OpenAIChatLLM(...) : new MockLLM();
```

**所以"没有大模型"并不是把 Agent 关掉，而是把大脑换成了一个遵循同样接口的规则替身。** 上层 `KnowledgeAgent` 一行代码都不用改。

## 3. MockLLM：一个"规则版大脑"的三条规则

`MockLLM.chat(messages, tools)` 每次被调用时，只看消息数组的**最后一条消息**，分三种情况：

### 规则 1：刚收到用户问题 → 决定调用检索工具

```ts
// 情况 3：刚拿到用户问题
const lastUser = [...messages].reverse().find((m) => m.role === 'user');
return {
  content: '',
  toolCalls: [{
    id: `call_${...}`,
    name: 'search_knowledge',
    arguments: JSON.stringify({ query: lastUser.content.slice(0, 500), topK: 5 }),
  }],
};
```

**它在模仿什么**：一个训练过 function calling 的大模型看到"请回答用户问题，可调用 search_knowledge"后，输出"我要调用 search_knowledge，参数是用户的问题"。

### 规则 2：刚拿到工具结果 → 抽取句子拼成带引用的回答

```ts
// 情况 2：刚拿到工具结果
const parsed = parseSearchResult(last.content);   // { query, results: [...] }
// 1) 过滤低相关片段
const topVec = Math.max(...results.map(r => r.vectorScore ?? 0));
const topKw  = Math.max(...results.map(r => r.keywordScore ?? 0));
const relevant = results.filter(r =>
  (r.vectorScore ?? 0) >= Math.max(0.15, topVec * 0.75) ||
  (r.keywordScore ?? 0) >= Math.max(0.3, topKw * 0.3),
);
// 2) 取前 3 条 → 每条挑与问题最相关的 2 个句子
const top = relevant.slice(0, 3);
top.forEach((r, i) => {
  const snippet = bestSentences(r.content, query, 2, 160);
  lines.push(`${i + 1}. ${snippet} [${r.ref}]（来源：${r.filename}）`);
});
```

`bestSentences` 做的事：
1. 去掉 Markdown 标记（`#`、`|`、`*` 等）；
2. 按句号/问号/感叹号/分号切句；
3. 统计每句包含多少个"查询词"（中文二元组 + 英文单词）；
4. 取命中数最高的 2 句，按原文顺序拼接。

**它在模仿什么**：一个大模型阅读检索片段后，摘出与问题相关的句子，并标注 `[n]` 引用。

### 规则 3：收到"审核员"提示词 → 原样返回初稿

```ts
if (last?.role === 'user' && last.content.includes('审核员')) {
  // 找到上一条 assistant 的初稿并原样返回
  ...
}
```

**它在模仿什么**：模型收到"请以审核员身份复查"后，输出修订后的终稿。MockLLM 没有修订能力，就直接视为"自检通过"。

### 规则 4（隐含）：检索结果为空 → 诚实拒答

```ts
if (!parsed || !parsed.results || parsed.results.length === 0) {
  return {
    content: '知识库中暂未找到与该问题相关的内容。你可以：\n1. 上传相关文档后重试；\n2. 换一种更具体的问法。',
    toolCalls: [],
  };
}
```

### MockLLM 不会做什么

- ❌ 不会理解同义词、不会推理（"满两年有几天年假"需要算，它只会找含"年假"的句子）；
- ❌ 不会改写或总结（答案就是原文句子的摘录）；
- ❌ 不会处理多跳问题（"差旅住宿和餐补分别多少"会只抽中其中一两个句子）；
- ❌ 不会自己决定"再检索一次"（只会检索一次）。

它只保证了**协议层的真实**：`toolCalls` 的格式、`content` 的格式、`[n]` 引用规则，和真实模型完全一致。

## 4. 一次问答的"心跳"实录（离线模式）

假设知识库里有《公司差旅报销制度》，问："一线城市住宿标准是多少？"

### Step 0：组装初始消息

```json
[
  { "role": "system",    "content": "你是 KnowledgePilot 知识库问答助手……" },
  { "role": "user",      "content": "一线城市住宿标准是多少？" }
]
```

### Step 1：心跳一次 → MockLLM 返回工具调用

```json
{
  "role": "assistant",
  "content": "",
  "toolCalls": [{
    "id": "call_1767...",
    "name": "search_knowledge",
    "arguments": "{\"query\":\"一线城市住宿标准是多少？\",\"topK\":5}"
  }]
}
```

Agent 循环看到 `tool_calls`，执行 `executeTool('search_knowledge', ...)`：
- 调用 `embedding.embed([query])` → 得到 384 维向量（本地哈希）；
- 调用 `vectorStore.search(qv, query, { topK: 5 })` → 向量余弦 + BM25 → RRF 融合；
- 给每条结果分配 `ref`（1,2,3…），登记到引用表；
- 返回 JSON（片段截断到 700 字符）。

### Step 2：工具结果回填

```json
{
  "role": "tool",
  "toolCallId": "call_1767...",
  "name": "search_knowledge",
  "content": "{\"query\":\"一线城市住宿标准是多少？\",\"count\":5,\"results\":[{\"ref\":1,\"filename\":\"公司差旅报销制度.md\",\"vectorScore\":0.39,\"keywordScore\":10.8,\"content\":\"# 公司差旅报销制度 …一线城市…600 元…\"}, …]}"
}
```

### Step 3：心跳第二次 → MockLLM 生成回答

MockLLM 解析工具结果，过滤（只保留 vec≥0.29 或 kw≥3.24 的片段）→ 只剩《公司差旅报销制度》→ 挑中"一线城市…600 元"那句 → 输出：

```
根据知识库中的相关资料，整理回答如下：

1. …一线城市（北京、上海、广州、深圳） 600 元 … [1]（来源：公司差旅报销制度.md）

说明：以上为离线抽取模式生成的内容（未配置大模型 API Key），已标注来源编号，请以原文为准。
```

### Step 4：强制自检

程序把初稿作为 assistant 消息压入，再把 `REVIEW_PROMPT`（"你是严格的审核员……"）作为 user 消息压入，调用 `llm.chat(messages, [], { temperature: 0 })`。

MockLLM 识别到"审核员"字样 → 返回上一条 assistant 初稿 → 自检通过。

### Step 5：收尾

- 用正则 `/\[(\d+)\]/g` 提取终稿中实际出现的引用编号（`[1]`）→ 只返回被引用的来源；
- 返回 `answer` + `citations` + `steps`（工具调用 1 步 + 自检 1 步）+ `usage`（全 0）；
- 写入 `messages` 表（user 与 assistant 各一条）、更新 `sessions.updated_at`；
- SSE 模式下，每一步都通过 `event: step` 实时推给前端。

**整个流程没有一行代码问"现在是不是 Mock"**——心脏的跳动完全不关心大脑是谁。

## 5. 没有 Embedding API，向量从哪来？—— LocalHashEmbedding

检索需要把文字变成向量。没有 API Key 时，用**哈希技巧（Feature Hashing）**在本地算：

```ts
// src/embedding/local-embedding.ts
const vec = new Float32Array(384);
for (const f of extractFeatures(text)) {
  const h1 = fnv1a(f);            // FNV-1a 32 位哈希
  const h2 = fnv1a(f + '#sign');
  const idx = h1 % 384;           // 落到哪一维
  const sign = h2 & 1 ? 1 : -1;   // 加还是减
  const weight = f.length >= 2 ? 1.5 : 1;
  vec[idx] += sign * weight;
}
// 最后 L2 归一化
```

### 特征怎么提取？

`extractFeatures(text)`：
- **中文/日文/韩文**：单字 + 相邻二元组。例如"住宿标准" → `住`、`宿`、`住`、`宿`、`标准`？不——是 `住, 住宿, 宿, 宿标, 标, 标准, 准, 准…`（最后一个字单独成组）；
- **英文/数字**：小写单词，长度 ≥ 2。

### 为什么这样能检索？

- 相关文本共享更多相同的字/词 → 落在相同维度的次数多 → 余弦相似度更高；
- 归一化后余弦相似度 = 点积，计算快；
- 完全确定性：同一段文本永远得到同一个向量；不需要网络、不需要 Key、不需要 GPU。

### 它和真实 Embedding 的差距

| 能力 | 本地哈希嵌入 | 真实 Embedding 模型 |
|---|---|---|
| 关键词/字面重合 | ✅ 好 | ✅ 好 |
| 同义词（"住宿标准" ↔ "酒店费用"） | ❌ 基本不行 | ✅ 好 |
| 跨语言（中文问题 ↔ 英文文档） | ❌ 不行 | ✅ 通常可以 |
| 成本与依赖 | 零成本、零依赖 | 需要 API 或本地模型 |
| 维度 | 384（可配） | 由模型决定（如 1536） |

所以项目还加了一路 **BM25 关键词检索**并用 **RRF 融合**：

```
score(chunk) = 1/(60 + 向量排名) + 1/(60 + 关键词排名)
```

即使向量路较弱，关键词路也能把含"住宿""600"的片段顶上来。两路互补是离线模式能用的关键。

### 换真实 Embedding 后要做什么？

维度会变（384 → 例如 1536）。旧向量与新查询向量维度不同，必须**删除 `data/knowledge.db` 后重新导入**（或删除旧文档重新上传）。

## 6. 哪些是真的，哪些是模拟的？

| 环节 | 离线模式 | 说明 |
|---|---|---|
| HTTP 服务、路由、静态前端 | ✅ 真 | Express + 原生 JS |
| 文件上传、格式解析（PDF/DOCX/…） | ✅ 真 | pdf-parse、mammoth 等 |
| 文本清洗、切分、重叠 | ✅ 真 | chunker.ts |
| SQLite 存储、事务、级联删除 | ✅ 真 | node:sqlite |
| 向量计算（哈希向量） | ✅ 真（算法不同） | LocalHashEmbedding |
| 向量检索 + BM25 + RRF | ✅ 真 | vector-store.ts |
| Agent 循环、工具调用协议 | ✅ 真 | agent.ts |
| 工具执行（检索/读文档/取块） | ✅ 真 | tools.ts |
| 引用编号登记与过滤 | ✅ 真 | agent.ts + tools.ts |
| 强制自检步骤 | ✅ 真（自检内容为空转） | 提示词与调用是真的 |
| 会话持久化、SSE 推送 | ✅ 真 | chat-service.ts |
| **LLM 的决策与生成** | ⚠️ 模拟（规则） | MockLLM |
| **Embedding 的语义理解** | ⚠️ 近似（哈希） | LocalHashEmbedding |

**一句话：架构、数据、流程、协议、存储都是真的；只有"思考"和"语义理解"用了确定性替身。**

## 7. 怎么换成真大脑（零代码改动）

编辑 `.env`：

```bash
LLM_PROVIDER=openai
LLM_BASE_URL=https://api.deepseek.com/v1
LLM_API_KEY=sk-你的key
LLM_MODEL=deepseek-chat

EMBEDDING_PROVIDER=openai
EMBEDDING_BASE_URL=https://api.openai.com/v1
EMBEDDING_API_KEY=sk-你的key
EMBEDDING_MODEL=text-embedding-3-small
```

重启服务。`container.ts` 会创建 `OpenAIChatLLM` 与 `OpenAIEmbedding`，其余全部不变。**同一套 Agent 循环现在驱动真正的大模型**：

- 真模型会自己决定：先检索几次、要不要 `list_documents`、要不要 `read_document`；
- 真模型会用自然语言组织答案，而不是摘抄句子；
- 真模型会真正执行自检修订。

> 提示：先删除旧的 `data/knowledge.db` 再重新导入（因为 Embedding 维度变了）。

## 8. 常见误解问答

**Q1：这是不是"假 Agent"？**
A：不是。Agent 的定义是"LLM 作为决策大脑 + 工具 + 循环 + 可评测"。离线模式是同一架构的"可测试替身"：循环、工具协议、引用、自检、会话全部真实执行；只有决策策略是规则。自动化测试 22 个用例全部跑在这套真实架构上。

**Q2：MockLLM 是不是"关键词搜索 + 模板"？**
A：是"规则化的协议模拟"：它输出的是和真实模型完全相同的 `toolCalls` JSON；检索用的也不是简单关键字，而是向量 + BM25 + RRF 的混合检索。只是"读结果写答案"这一步用句子抽取代替了生成。

**Q3：离线模式能用于生产吗？**
A：不适合作为最终问答体验（回答是摘录、不会推理）；适合学习、演示、测试、无外网环境。生产请配置真实 LLM（至少配置 Embedding）。

**Q4：为什么 MockLLM 在测试里这么有用？**
A：它确定性、零成本、零网络，能让测试验证"入库 → 检索 → 引用 → 自检 → 保存"全链路逻辑；换成真模型后网络抖动与随机性不会影响 CI。

**Q5：以后想换成别的规则大脑，要改哪里？**
A：只需在 `src/llm/` 新增一个实现 `LLMProvider` 的类，在 `src/container.ts` 的工厂里选择即可。

## 9. 一图总结

```
         ┌──────────────────────────┐
         │   KnowledgeAgent 循环     │  ← 心脏（真）
         │  messages + tools + loop │
         └────────────┬─────────────┘
                      │ 调用 chat(messages, tools)
         ┌────────────▼─────────────┐
         │      LLMProvider 接口     │
         ├─────────────┬────────────┘
         │ OpenAIChatLLM│ MockLLM    │  ← 大脑（离线时是规则替身）
         └─────────────┴────────────┘
                      │ toolCalls
         ┌────────────▼─────────────┐
         │  executeTool → VectorStore │  ← 手脚（真）
         │  Embedding(local hash)     │
         └──────────────────────────┘
```
