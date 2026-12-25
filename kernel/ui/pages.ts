import type { AppRegistry } from "../core/registry/index.js";

function esc(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function layout(title: string, body: string, opts: { headExtra?: string } = {}): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(title)} · sunday</title>
  <link rel="stylesheet" href="/static/app.css">
  ${opts.headExtra ?? ""}
  <script defer src="https://unpkg.com/htmx.org@2.0.4"></script>
  <script defer src="https://unpkg.com/alpinejs@3.14.8/dist/cdn.min.js"></script>
  <script>
    (function(){
      var key="theme", store=localStorage.getItem(key), sys=window.matchMedia("(prefers-color-scheme: dark)").matches;
      var want = store ? store === "dark" : sys;
      if(want) document.documentElement.setAttribute("data-theme","dark");
      else document.documentElement.removeAttribute("data-theme");
      window.addEventListener("storage", function(e){ if(e.key===key){ if(e.newValue==="dark") document.documentElement.setAttribute("data-theme","dark"); else document.documentElement.removeAttribute("data-theme");} });
      document.addEventListener("click", function(ev){ var b=ev.target.closest("[data-theme-toggle]"); if(!b)return; var isDark=document.documentElement.getAttribute("data-theme")==="dark"; if(isDark){document.documentElement.removeAttribute("data-theme");localStorage.setItem(key,"light");}else{document.documentElement.setAttribute("data-theme","dark");localStorage.setItem(key,"dark");} });
    })();
  </script>
</head>
<body>
${body}
</body>
</html>`;
}

export function renderLoginPage(error = ""): string {
  const errHtml = error ? `<p class="error-banner">${esc(error)}</p>` : "";
  return layout(
    "Sign in",
    `<main class="auth-card">
      <h1 style="margin-top:0">sunday</h1>
      <p class="tile-meta">Personal OS control plane</p>
      ${errHtml}
      <form method="post" action="/api/auth/login">
        <div class="field">
          <label for="username">Username</label>
          <input id="username" name="username" autocomplete="username" required>
        </div>
        <div class="field">
          <label for="password">Password</label>
          <input id="password" name="password" type="password" autocomplete="current-password" required>
        </div>
        <div class="field">
          <label for="totp">2FA Code (TOTP)</label>
          <input id="totp" name="totp" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" required>
        </div>
        <button class="btn btn-primary" type="submit" style="width:100%">Sign in</button>
      </form>
    </main>`,
  );
}

export function renderHomePage(registry: AppRegistry, username: string): string {
  const dynamicApps = Object.values(registry.apps).map((app) => {
    const badgeClass = app.status === "running" ? "badge badge-ok" : "badge";
    return `<article class="tile">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <a class="tile-title" href="${esc(app.route)}" target="_blank" rel="noopener noreferrer">${esc(app.title)}</a>
        <span class="${badgeClass}">${esc(app.status)}</span>
      </div>
      <div class="tile-meta">${esc(app.name)} · <code>${esc(app.commit_sha.slice(0, 8))}</code> · ${esc(app.visibility)}</div>
      <div class="tile-actions">
        <a class="btn btn-sm btn-primary" href="${esc(app.route)}" target="_blank" rel="noopener noreferrer">Open</a>
        <form method="post" action="/api/apps/${encodeURIComponent(app.name)}/restart">
          <button class="btn btn-sm" type="submit">Restart</button>
        </form>
        <form method="post" action="/api/apps/${encodeURIComponent(app.name)}/stop">
          <button class="btn btn-sm" type="submit">Stop</button>
        </form>
      </div>
    </article>`;
  }).join("\n");

  const metricsApp = registry.apps["metrics"];
  const metricsHref = metricsApp ? metricsApp.route : "/metrics";
  const metricsTarget = metricsApp ? `target="_blank" rel="noopener noreferrer"` : "";

  return layout(
    "Home",
    `<header class="topbar">
      <strong>sunday</strong>
      <nav>
        <span class="tile-meta">${esc(username)}</span>
        <div class="theme-toggle"><button type="button" data-theme-toggle>🌓</button></div>
        <form method="post" action="/logout"><button class="btn btn-sm" type="submit">Logout</button></form>
      </nav>
    </header>
    <main class="container">
      <h1 style="margin:0">Apps</h1>
      <section class="grid">
        <article class="tile">
          <div class="tile-title"><a href="/chat">Chat</a></div>
          <div class="tile-meta">LangGraph.js agent, resumable SSE turns, diff-hash approvals</div>
          <div class="tile-actions"><a class="btn btn-sm btn-primary" href="/chat">Open</a></div>
        </article>
        <article class="tile">
          <div class="tile-title"><a href="${esc(metricsHref)}" ${metricsTarget}>Metrics</a></div>
          <div class="tile-meta">Host CPU/RAM/disk, container stats, OpenRouter &amp; per-app LLM spend</div>
          <div class="tile-actions"><a class="btn btn-sm" href="${esc(metricsHref)}" ${metricsTarget}>Open</a></div>
        </article>
        ${dynamicApps}
      </section>
    </main>`,
  );
}

export interface ChatSessionSummary {
  id: string;
  title: string;
  model: string;
  archived: number;
  active_turn_id?: string | null;
}

export interface ChatMessageRow {
  seq: number;
  role: string;
  content: string;
}

export interface PendingApprovalRow {
  id: string;
  action_type: string;
  target: string;
  summary: string;
  diff_text: string;
  diff_sha256: string;
}

export function renderChatPage(opts: {
  username: string;
  sessions: ChatSessionSummary[];
  activeSession: ChatSessionSummary;
  messages: ChatMessageRow[];
  approvals: PendingApprovalRow[];
  lastSeq?: number;
  isStreaming?: boolean;
  statusText?: string;
  errorBanner?: string;
  pausedAtCap?: boolean;
  toolEvents?: Array<{ label: string; ok: boolean | null }>;
  maxTokens?: number;
}): string {
  const headExtra = `
    <script defer src="https://unpkg.com/marked@15.0.6/marked.min.js"></script>
    <script defer src="https://unpkg.com/dompurify@3.2.4/dist/purify.min.js"></script>
    <script defer src="https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.11.1/highlight.min.js"></script>
  `;

  const sid = opts.activeSession.id;
  // Escape '<' so message text containing '</script>' or quotes can never break HTML parsing.
  const bootstrapJson = JSON.stringify({
    sessionId: sid,
    model: opts.activeSession.model,
    messages: opts.messages,
    approvals: opts.approvals,
    lastSeq: opts.lastSeq ?? 0,
    isStreaming: Boolean(opts.isStreaming),
    statusText: opts.statusText ?? "",
    errorBanner: opts.errorBanner ?? "",
    pausedAtCap: Boolean(opts.pausedAtCap),
    toolEvents: opts.toolEvents ?? [],
    maxTokens: opts.maxTokens ?? 8192,
  }).replaceAll("<", "\\u003c");

  const sidebarItems = opts.sessions.map((s) => {
    const activeClass = s.id === sid ? "session-item active" : "session-item";
    return `<div class="${activeClass}">
      <a href="/chat?session=${encodeURIComponent(s.id)}" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(s.title)}</a>
      <div style="display:flex;gap:0.25rem">
        <form method="post" action="/api/sessions/${encodeURIComponent(s.id)}/fork"><button class="btn btn-sm" title="Fork">⑂</button></form>
        <form method="post" action="/api/sessions/${encodeURIComponent(s.id)}/archive"><button class="btn btn-sm" title="Archive">×</button></form>
      </div>
    </div>`;
  }).join("\n");

  return layout(
    "Chat",
    `<header class="topbar">
      <div style="display:flex;gap:1rem;align-items:center">
        <a href="/"><strong>sunday</strong></a>
        <span class="tile-meta">/chat</span>
      </div>
      <nav>
        <span class="tile-meta">${esc(opts.username)}</span>
        <div class="theme-toggle"><button type="button" data-theme-toggle>🌓</button></div>
        <form method="post" action="/logout"><button class="btn btn-sm" type="submit">Logout</button></form>
      </nav>
    </header>
    <div class="chat-layout" x-data="sundayChat()" x-init="init()">
      <aside class="sidebar">
        <form method="post" action="/api/sessions">
          <button class="btn btn-primary" style="width:100%" type="submit">+ New Session</button>
        </form>
        ${sidebarItems}
      </aside>
      <section class="chat-main">
        <div class="chat-toolbar">
          <input type="search" x-model="modelQuery" placeholder="Filter OpenRouter models..." style="width:200px">
          <select x-model="model" style="max-width:340px">
            <option :value="model" x-text="model"></option>
            <template x-for="m in filteredModels" :key="m.id">
              <option :value="m.id" x-text="formatModelLabel(m)"></option>
            </template>
          </select>
          <label class="tile-meta" style="display:flex;gap:0.35rem;align-items:center" title="Output token cap sent to OpenRouter (0 = omit)">
            <span>Max tokens</span>
            <input type="number" min="0" step="256" placeholder="0 = auto" x-model.number="maxTokens" @change="saveMaxTokens()" style="width:92px">
          </label>
          <span class="badge" x-show="streaming">streaming…</span>
          <button class="btn btn-sm btn-danger" x-show="streaming" @click="stopTurn()">Stop</button>
          <button class="btn btn-sm" x-show="pausedAtCap" :disabled="isBusy" @click="continueTurn()">Continue (+5 steps)</button>
        </div>
        <div class="messages" x-ref="scroller">
          <template x-for="(m, idx) in messages" :key="idx">
            <div :class="m.role === 'user' ? 'msg msg-user' : 'msg msg-assistant'">
              <div class="tile-meta" x-text="m.role"></div>
              <div x-html="renderMarkdown(m.content)"></div>
            </div>
          </template>
          <div class="msg msg-assistant" x-show="liveBuffer.length > 0">
            <div class="tile-meta">assistant</div>
            <div x-html="renderMarkdown(liveBuffer)"></div>
          </div>
          <div class="tool-log" x-show="toolEvents.length > 0">
            <template x-for="(te, tidx) in toolEvents" :key="tidx">
              <div class="tool-pill" :class="te.ok === false ? 'tool-pill-err' : ''">
                <span x-text="te.label"></span>
              </div>
            </template>
          </div>
          <div class="error-banner" x-show="errorBanner" x-text="errorBanner"></div>
          <template x-for="ap in approvals" :key="ap.id">
            <div class="approval-card">
              <div><strong>Approval required:</strong> <span x-text="ap.action_type + ' → ' + ap.target"></span></div>
              <div class="tile-meta" x-text="ap.summary"></div>
              <div class="tile-meta">SHA-256: <code x-text="ap.diff_sha256"></code></div>
              <pre x-text="ap.diff_text"></pre>
              <div style="display:flex;gap:0.5rem">
                <button class="btn btn-primary btn-sm" :disabled="isBusy" @click="decideApproval(ap.id, true)" x-text="decidingApprovalId === ap.id ? 'Working...' : 'Approve'"></button>
                <button class="btn btn-danger btn-sm" :disabled="isBusy" @click="decideApproval(ap.id, false)">Reject</button>
              </div>
            </div>
          </template>
        </div>
        <div class="composer">
          <div class="composer-row">
            <textarea x-model="draft" @keydown.meta.enter.prevent="sendMessage()" @keydown.ctrl.enter.prevent="sendMessage()" placeholder="Ask sunday to build, inspect, or deploy..."></textarea>
            <button class="btn btn-primary" :disabled="isBusy" @click="sendMessage()">Send</button>
          </div>
          <div style="display:flex;gap:0.75rem;align-items:center">
            <input type="file" @change="uploadAttachment($event)" accept="image/*,.pdf,.txt,.md,.json">
            <span class="tile-meta" x-text="statusText"></span>
          </div>
        </div>
      </section>
    </div>
    <script type="application/json" id="sunday-chat-data">${bootstrapJson}</script>
    <script>
      function sundayChat() {
        const boot = JSON.parse(document.getElementById("sunday-chat-data").textContent || "{}");
        return {
          sessionId: boot.sessionId || "",
          model: boot.model || "openrouter/auto",
          maxTokens: (() => {
            const rawSaved = localStorage.getItem("sunday.maxTokens");
            const fallback = Number(boot.maxTokens ?? 8192);
            if (rawSaved !== null && rawSaved !== "") {
              const saved = Number(rawSaved);
              if (Number.isFinite(saved) && saved >= 0) return Math.floor(saved);
            }
            return Number.isFinite(fallback) && fallback >= 0 ? Math.floor(fallback) : 8192;
          })(),
          modelQuery: "",
          models: [],
          messages: boot.messages || [],
          approvals: boot.approvals || [],
          decidingApprovalId: "",
          liveBuffer: "",
          toolEvents: boot.toolEvents || [],
          errorBanner: boot.errorBanner || "",
          draft: "",
          streaming: Boolean(boot.isStreaming),
          sending: false,
          pausedAtCap: Boolean(boot.pausedAtCap),
          statusText: boot.statusText || "",
          lastSeq: boot.lastSeq || 0,
          es: null,
          get isBusy() {
            return this.streaming || this.sending || Boolean(this.decidingApprovalId);
          },
          get filteredModels() {
            const q = this.modelQuery.trim().toLowerCase();
            if (!q) return this.models.slice(0, 60);
            return this.models.filter((m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)).slice(0, 60);
          },
          formatModelLabel(m) {
            if (m.is_free) return m.id + " [:free]";
            if (m.is_router) return m.id + " [router]";
            if (m.prompt_price_per_m !== null) return m.id + " ($" + m.prompt_price_per_m + "/M)";
            return m.id;
          },
          renderMarkdown(text) {
            if (window.marked) {
              if (!this._markedConfigured) {
                window.marked.setOptions({ gfm: true, breaks: true });
                this._markedConfigured = true;
              }
              const raw = window.marked.parse(String(text || ""));
              return window.DOMPurify ? window.DOMPurify.sanitize(raw) : raw;
            }
            const escaped = String(text || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
            return '<div style="white-space:pre-wrap">' + escaped + "</div>";
          },
          async init() {
            this.connectStream();
            try {
              const res = await fetch("/api/models");
              if (res.ok) {
                const data = await res.json();
                this.models = data.models || [];
              }
            } catch {}
            this.scrollBottom();
          },
          scrollBottom() {
            this.$nextTick(() => {
              const el = this.$refs.scroller;
              if (el) el.scrollTop = el.scrollHeight;
            });
          },
          connectStream() {
            if (this.es) this.es.close();
            this.es = new EventSource("/api/sessions/" + encodeURIComponent(this.sessionId) + "/stream?after_seq=" + this.lastSeq);
            this.es.onmessage = (ev) => {
              try {
                const data = JSON.parse(ev.data);
                if (typeof data.seq === "number" && data.seq > this.lastSeq) this.lastSeq = data.seq;
                if (data.event_type === "turn_started") {
                  this.streaming = true;
                  this.pausedAtCap = false;
                  this.errorBanner = "";
                  this.toolEvents = [];
                  this.liveBuffer = "";
                } else if (data.event_type === "tool_call") {
                  const args = data.payload.args || {};
                  const tgt = data.payload.target || args.path || args.file || args.branch || args.dir || "";
                  this.toolEvents.push({ label: "→ " + data.payload.name + (tgt ? " " + tgt : ""), ok: null });
                  this.scrollBottom();
                } else if (data.event_type === "tool_result") {
                  const tgt = data.payload.target || "";
                  this.toolEvents.push({
                    label: (data.payload.ok ? "✓ " : "✗ ") + data.payload.name + (tgt ? " " + tgt : "") + (data.payload.error ? ": " + data.payload.error : ""),
                    ok: Boolean(data.payload.ok),
                  });
                  this.scrollBottom();
                } else if (data.event_type === "circuit_breaker") {
                  const tgt = data.payload.target || "";
                  this.toolEvents.push({
                    label: "⚠ circuit breaker on " + data.payload.tool + (tgt ? " " + tgt : "") + ": " + data.payload.error,
                    ok: false,
                  });
                  this.scrollBottom();
                } else if (data.event_type === "assistant_delta") {
                  this.liveBuffer += data.payload.delta || "";
                  this.scrollBottom();
                } else if (data.event_type === "assistant_done") {
                  const seq = data.payload.seq;
                  if (!this.messages.some((m) => m.seq === seq && m.role === "assistant")) {
                    this.messages.push({ seq, role: "assistant", content: data.payload.content || this.liveBuffer });
                  }
                  this.liveBuffer = "";
                  this.scrollBottom();
                } else if (data.event_type === "approval_required") {
                  this.approvals.push({
                    id: data.payload.approval_id,
                    action_type: data.payload.action_type,
                    target: data.payload.target,
                    summary: data.payload.summary,
                    diff_text: data.payload.diff_text,
                    diff_sha256: data.payload.diff_sha256,
                  });
                  this.scrollBottom();
                } else if (data.event_type === "turn_finished") {
                  this.streaming = false;
                  if (this.liveBuffer.trim()) {
                    this.messages.push({ seq: 0, role: "assistant", content: this.liveBuffer });
                    this.liveBuffer = "";
                  }
                  if (data.payload.status === "paused_at_cap") this.pausedAtCap = true;
                  this.statusText = data.payload.status;
                } else if (data.event_type === "turn_stopped") {
                  this.streaming = false;
                  if (this.liveBuffer.trim()) {
                    this.messages.push({ seq: 0, role: "assistant", content: this.liveBuffer });
                    this.liveBuffer = "";
                  }
                  this.statusText = "stopped";
                } else if (data.event_type === "turn_error") {
                  this.streaming = false;
                  if (this.liveBuffer.trim()) {
                    this.messages.push({ seq: 0, role: "assistant", content: this.liveBuffer });
                    this.liveBuffer = "";
                  }
                  const errMsg = String(data.payload.error || "unknown");
                  this.errorBanner = errMsg;
                  this.statusText = "error";
                }
              } catch {}
            };
          },
          saveMaxTokens() {
            const raw = Number(this.maxTokens);
            const v = Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 0;
            this.maxTokens = v;
            try { localStorage.setItem("sunday.maxTokens", String(v)); } catch {}
          },
          async sendMessage() {
            const text = this.draft.trim();
            if (!text || this.isBusy) return;
            this.sending = true;
            this.errorBanner = "";
            this.draft = "";
            this.messages.push({ seq: 0, role: "user", content: text });
            this.scrollBottom();
            try {
              const res = await fetch("/api/sessions/" + encodeURIComponent(this.sessionId) + "/messages", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ content: text, model: this.model, max_tokens: this.maxTokens }),
              });
              if (res.ok) {
                this.streaming = true;
              } else {
                this.errorBanner = "send failed (" + res.status + ")";
              }
            } finally {
              this.sending = false;
            }
          },
          async stopTurn() {
            await fetch("/api/sessions/" + encodeURIComponent(this.sessionId) + "/stop", { method: "POST" });
          },
          async continueTurn() {
            if (this.isBusy) return;
            this.sending = true;
            this.pausedAtCap = false;
            this.errorBanner = "";
            try {
              const res = await fetch("/api/sessions/" + encodeURIComponent(this.sessionId) + "/continue", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ model: this.model, extra_steps: 5, max_tokens: this.maxTokens }),
              });
              if (res.ok) {
                this.streaming = true;
              } else {
                this.errorBanner = "continue failed (" + res.status + ")";
                this.pausedAtCap = true;
              }
            } finally {
              this.sending = false;
            }
          },
          async decideApproval(id, approved) {
            if (this.isBusy) return;
            this.decidingApprovalId = id;
            try {
              const path = approved ? "approve" : "reject";
              const res = await fetch("/api/approvals/" + encodeURIComponent(id) + "/" + path, { method: "POST" });
              const data = await res.json().catch(() => ({}));
              if (res.ok || res.status === 404 || data.error === "approval_already_decided") {
                this.approvals = this.approvals.filter((a) => a.id !== id);
              }
              if (data.message) {
                this.messages.push({ seq: 0, role: "assistant", content: data.message });
                this.scrollBottom();
              }
              this.statusText = res.ok ? (approved ? "executed" : "rejected") : ("approval failed: " + (data.error || res.status));
            } finally {
              this.decidingApprovalId = "";
            }
          },
          async uploadAttachment(ev) {
            const file = ev.target.files?.[0];
            if (!file) return;
            const buf = await file.arrayBuffer();
            const res = await fetch("/api/sessions/" + encodeURIComponent(this.sessionId) + "/attachments", {
              method: "POST",
              headers: {
                "Content-Type": file.type || "application/octet-stream",
                "X-Filename": encodeURIComponent(file.name),
              },
              body: buf,
            });
            this.statusText = res.ok ? ("attached " + file.name) : "upload failed";
            ev.target.value = "";
          },
        };
      }
    </script>`,
    { headExtra },
  );
}
