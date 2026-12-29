/* ============================================================
   KnowledgePilot 前端逻辑（原生 JS，无框架）
   功能：状态加载、文件上传、文档管理、会话管理、流式问答
   ============================================================ */

const state = {
  sessionId: null,
  documents: [],
  sending: false,
  config: null,
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

/* ---------- 工具函数 ---------- */

/** HTML 转义，防止 XSS */
function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 轻量 Markdown 渲染：先整体转义，再处理粗体、行内代码、代码块、换行、引用编号。
 * 只做展示用，不引入第三方库。
 */
function renderMarkdown(text) {
  let html = escapeHtml(text);
  // 代码块
  html = html.replace(/```([\s\S]*?)```/g, (_, code) => `<pre>${code.replace(/^\n+|\n+$/g, '')}</pre>`);
  // 行内代码
  html = html.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  // 粗体
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // 引用编号 [1] [2]（在代码块之外也简单处理）
  html = html.replace(/\[(\d+)\]/g, '<span class="cite">[$1]</span>');
  // 换行
  html = html.replace(/\n/g, '<br />');
  return html;
}

/** 请求封装：解析 JSON，统一抛错 */
async function api(path, options = {}) {
  const resp = await fetch(path, options);
  const contentType = resp.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await resp.json() : null;
  if (!resp.ok) {
    const message = data?.error?.message || `请求失败（HTTP ${resp.status}）`;
    throw new Error(message);
  }
  return data;
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatTime(iso) {
  try {
    const d = new Date(iso);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    return '';
  }
}

/* ---------- 状态与徽标 ---------- */

async function loadHealth() {
  try {
    const [health, stats, config] = await Promise.all([
      api('/api/health'),
      api('/api/stats'),
      api('/api/config'),
    ]);
    state.config = config;
    const badges = $('#badges');
    const llmLabel = health.llm.provider === 'mock' ? '离线 Mock' : health.llm.model;
    const embLabel = health.embedding.provider === 'local' ? '本地哈希' : health.embedding.model;
    badges.innerHTML = `
      <span class="badge">LLM：<b>${escapeHtml(llmLabel)}</b></span>
      <span class="badge">Embedding：<b>${escapeHtml(embLabel)}</b></span>
      <span class="badge">文档：<b>${stats.documents}</b></span>
      <span class="badge">文本块：<b>${stats.chunks}</b></span>
    `;
  } catch (err) {
    console.error('加载状态失败', err);
  }
}

/* ---------- 文档管理 ---------- */

const FILE_ICONS = {
  pdf: '📕',
  docx: '📘',
  md: '📝',
  markdown: '📝',
  txt: '📄',
  csv: '📊',
  json: '🧾',
  html: '🌐',
  htm: '🌐',
};

function iconFor(filename) {
  const ext = filename.split('.').pop().toLowerCase();
  return FILE_ICONS[ext] || '📄';
}

async function loadDocuments() {
  try {
    const data = await api('/api/documents');
    state.documents = data.documents;
    renderDocuments();
  } catch (err) {
    console.error(err);
  }
}

function renderDocuments() {
  const list = $('#docList');
  $('#docCount').textContent = state.documents.length ? `${state.documents.length} 篇` : '';
  if (state.documents.length === 0) {
    list.innerHTML = '<li class="muted" style="padding:6px 2px">暂无文档，先上传一些资料吧</li>';
    return;
  }
  list.innerHTML = state.documents
    .map(
      (d) => `
      <li class="doc-item" data-id="${escapeHtml(d.id)}">
        <span class="doc-icon">${iconFor(d.filename)}</span>
        <div class="doc-info">
          <div class="doc-name" title="${escapeHtml(d.filename)}">${escapeHtml(d.filename)}</div>
          <div class="doc-meta">${d.chunkCount} 块 · ${formatSize(d.size)} · ${formatTime(d.createdAt)}</div>
        </div>
        <button class="doc-del" title="删除文档" data-del="${escapeHtml(d.id)}">✕</button>
      </li>`,
    )
    .join('');
}

async function uploadFiles(files) {
  if (!files || files.length === 0) return;
  const status = $('#uploadStatus');
  status.innerHTML = `<div>正在解析并向量化 ${files.length} 个文件…</div>`;

  const form = new FormData();
  for (const f of files) form.append('files', f, f.name);

  try {
    const resp = await fetch('/api/documents', { method: 'POST', body: form });
    const data = await resp.json();
    const lines = [];
    for (const r of data.results || []) {
      lines.push(
        `<div class="ok">✓ ${escapeHtml(r.filename)} ${r.duplicate ? '（内容重复，已跳过）' : `→ ${r.document.chunkCount} 块`}</div>`,
      );
    }
    for (const e of data.errors || []) {
      lines.push(`<div class="err">✗ ${escapeHtml(e.filename)}：${escapeHtml(e.message)}</div>`);
    }
    status.innerHTML = lines.join('') || '<div class="err">上传失败</div>';
    await loadDocuments();
    await loadHealth();
  } catch (err) {
    status.innerHTML = `<div class="err">上传失败：${escapeHtml(err.message)}</div>`;
  }
}

async function deleteDocument(id) {
  const doc = state.documents.find((d) => d.id === id);
  if (!confirm(`确定删除文档「${doc ? doc.filename : id}」及其全部向量吗？`)) return;
  try {
    await api(`/api/documents/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await loadDocuments();
    await loadHealth();
  } catch (err) {
    alert(`删除失败：${err.message}`);
  }
}

/* ---------- 会话管理 ---------- */

async function loadSessions() {
  try {
    const data = await api('/api/sessions');
    const list = $('#sessionList');
    if (data.sessions.length === 0) {
      list.innerHTML = '<li class="muted" style="padding:6px 2px">暂无历史会话</li>';
      return;
    }
    list.innerHTML = data.sessions
      .map(
        (s) => `
        <li class="session-item ${s.id === state.sessionId ? 'active' : ''}" data-session="${escapeHtml(s.id)}">
          <span class="s-title">${escapeHtml(s.title)}</span>
          <span class="s-count">${s.messageCount ?? 0}</span>
        </li>`,
      )
      .join('');
  } catch (err) {
    console.error(err);
  }
}

async function openSession(id) {
  try {
    const data = await api(`/api/sessions/${encodeURIComponent(id)}`);
    state.sessionId = id;
    $('#welcome')?.remove();
    const container = $('#messages');
    container.innerHTML = '';
    for (const m of data.messages) {
      if (m.role === 'user') {
        appendUserMessage(m.content);
      } else {
        const el = appendAssistantMessage('', [], []);
        el.querySelector('.answer-body').innerHTML = renderMarkdown(m.content);
        renderCitations(el, m.citations || []);
      }
    }
    scrollToBottom();
    loadSessions();
  } catch (err) {
    alert(`加载会话失败：${err.message}`);
  }
}

function newChat() {
  state.sessionId = null;
  const container = $('#messages');
  container.innerHTML = `
    <div class="welcome" id="welcome">
      <div class="welcome-emoji">👋</div>
      <h1>你好，我是 KnowledgePilot</h1>
      <p>上传文档，我会基于知识库内容回答问题，并为每个结论标注来源。</p>
      <div class="suggestions">
        <button type="button" class="suggestion" data-q="报销标准是多少？">报销标准是多少？</button>
        <button type="button" class="suggestion" data-q="新员工入职需要准备什么？">新员工入职需要准备什么？</button>
        <button type="button" class="suggestion" data-q="这个知识库目前有哪些文档？">知识库有哪些文档？</button>
      </div>
    </div>`;
  bindSuggestions();
  loadSessions();
}

/* ---------- 消息渲染 ---------- */

function scrollToBottom() {
  const container = $('#messages');
  container.scrollTop = container.scrollHeight;
}

function appendUserMessage(text) {
  const container = $('#messages');
  const el = document.createElement('div');
  el.className = 'msg user';
  el.innerHTML = `
    <div class="avatar">🙋</div>
    <div class="bubble">${renderMarkdown(text)}</div>`;
  container.appendChild(el);
  scrollToBottom();
  return el;
}

/**
 * 追加一条助手消息（可带步骤区与引用区）
 * @returns 消息元素
 */
function appendAssistantMessage(htmlContent, citations = [], steps = []) {
  const container = $('#messages');
  const el = document.createElement('div');
  el.className = 'msg assistant';
  el.innerHTML = `
    <div class="avatar">◈</div>
    <div class="bubble">
      <div class="steps"></div>
      <div class="answer-body">${htmlContent}</div>
      <div class="citations"></div>
    </div>`;
  container.appendChild(el);
  const stepsEl = el.querySelector('.steps');
  for (const s of steps) addStepLine(stepsEl, s);
  renderCitations(el, citations);
  scrollToBottom();
  return el;
}

function addStepLine(container, step, done = false) {
  const line = document.createElement('div');
  line.className = `step-line ${done ? 'done' : ''}`;
  let text = '';
  if (step.type === 'tool') {
    if (step.name === 'search_knowledge') {
      text = `🔍 检索知识库：${step.arguments?.query ?? ''}`;
    } else if (step.name === 'list_documents') {
      text = '📚 查看文档列表';
    } else if (step.name === 'read_document') {
      text = `📖 阅读文档：${step.arguments?.documentId ?? ''}`;
    } else if (step.name === 'get_chunk') {
      text = `📄 读取文本块：${step.arguments?.chunkId ?? ''}`;
    } else {
      text = `🔧 调用工具：${step.name}`;
    }
  } else if (step.type === 'review') {
    text = '🧐 审核员自检回答';
  } else {
    text = step.text || '';
  }
  line.innerHTML = `<span class="dot"></span><span>${escapeHtml(text)}</span>`;
  container.appendChild(line);
}

function renderCitations(el, citations) {
  const box = el.querySelector('.citations');
  if (!citations || citations.length === 0) {
    box.innerHTML = '';
    return;
  }
  box.innerHTML = `<div class="citations-title">参考来源（${citations.length}）</div>` + citations.map(citationCardHtml).join('');
  box.querySelectorAll('.citation-toggle').forEach((btn) => {
    btn.addEventListener('click', () => {
      const card = btn.closest('.citation-card');
      card.classList.toggle('expanded');
      btn.textContent = card.classList.contains('expanded') ? '收起' : '展开';
    });
  });
}

function citationCardHtml(c) {
  const snippet = escapeHtml((c.content || '').slice(0, 220));
  return `
    <div class="citation-card">
      <div class="citation-head">
        <b>[${c.ref}]</b>
        <span>${escapeHtml(c.filename)} · 第 ${(c.idx ?? 0) + 1} 块</span>
        <button class="citation-toggle" type="button">展开</button>
      </div>
      <div class="citation-content">${snippet}${(c.content || '').length > 220 ? '…' : ''}</div>
    </div>`;
}

function renderCitationsHtml(citations) {
  if (!citations || citations.length === 0) return '';
  return `<div class="citations"><div class="citations-title">参考来源（${citations.length}）</div>${citations
    .map(citationCardHtml)
    .join('')}</div>`;
}

/* ---------- 发送问题（SSE 流式） ---------- */

async function sendQuestion(question) {
  const q = question.trim();
  if (!q || state.sending) return;
  state.sending = true;
  $('#sendBtn').disabled = true;

  $('#welcome')?.remove();
  appendUserMessage(q);

  // 助手占位消息
  const el = appendAssistantMessage('<div class="typing"><span></span><span></span><span></span></div>', [], []);
  const bodyEl = el.querySelector('.answer-body');
  const stepsEl = el.querySelector('.steps');

  try {
    const resp = await fetch('/api/chat/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: q, sessionId: state.sessionId }),
    });

    if (!resp.ok || !resp.body) {
      const text = await resp.text();
      throw new Error(`请求失败（HTTP ${resp.status}）${text.slice(0, 200)}`);
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    // 逐个解析 SSE 事件块
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let sep;
      while ((sep = buffer.indexOf('\n\n')) >= 0) {
        const rawEvent = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        let eventName = 'message';
        let dataStr = '';
        for (const line of rawEvent.split('\n')) {
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
        }
        if (!dataStr) continue;
        let payload;
        try {
          payload = JSON.parse(dataStr);
        } catch {
          continue;
        }

        if (eventName === 'step') {
          addStepLine(stepsEl, payload, true);
          scrollToBottom();
        } else if (eventName === 'answer') {
          state.sessionId = payload.sessionId;
          bodyEl.innerHTML = renderMarkdown(payload.answer);
          renderCitations(el, payload.citations || []);
          scrollToBottom();
        } else if (eventName === 'error') {
          bodyEl.innerHTML = `<span style="color:#dc2626">出错：${escapeHtml(payload.message)}</span>`;
        }
      }
    }
  } catch (err) {
    bodyEl.innerHTML = `<span style="color:#dc2626">请求失败：${escapeHtml(err.message)}</span>`;
  } finally {
    state.sending = false;
    $('#sendBtn').disabled = false;
    await loadSessions();
    await loadHealth();
  }
}

/* ---------- 事件绑定 ---------- */

function bindSuggestions() {
  $$('.suggestion').forEach((btn) => {
    btn.addEventListener('click', () => sendQuestion(btn.dataset.q));
  });
}

function initEvents() {
  // 上传区
  const dropzone = $('#dropzone');
  const fileInput = $('#fileInput');
  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') fileInput.click();
  });
  fileInput.addEventListener('change', () => {
    uploadFiles(fileInput.files);
    fileInput.value = '';
  });
  ['dragenter', 'dragover'].forEach((evt) =>
    dropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    }),
  );
  ['dragleave', 'drop'].forEach((evt) =>
    dropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
    }),
  );
  dropzone.addEventListener('drop', (e) => {
    const files = e.dataTransfer?.files;
    if (files && files.length) uploadFiles(files);
  });

  // 文档删除（事件委托）
  $('#docList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-del]');
    if (btn) deleteDocument(btn.dataset.del);
  });

  // 会话点击（事件委托）
  $('#sessionList').addEventListener('click', (e) => {
    const item = e.target.closest('[data-session]');
    if (item) openSession(item.dataset.session);
  });

  // 输入框
  const input = $('#questionInput');
  input.addEventListener('input', () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 140)}px`;
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      $('#chatForm').requestSubmit();
    }
  });
  $('#chatForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = input.value;
    if (!q.trim()) return;
    input.value = '';
    input.style.height = 'auto';
    sendQuestion(q);
  });

  $('#newChatBtn').addEventListener('click', newChat);
}

/* ---------- 启动 ---------- */
async function init() {
  initEvents();
  bindSuggestions();
  await loadHealth();
  await loadDocuments();
  await loadSessions();
}

init();
