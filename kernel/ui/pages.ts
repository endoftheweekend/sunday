import type { AppRegistry } from "../core/registry/index.js";
import { brandSpark, esc, layout, topbar } from "./layout.js";

export function renderLoginPage(error = ""): string {
  const errHtml = error
    ? `<div class="mb-4 rounded-xl border border-[var(--danger)]/30 bg-[var(--danger-soft)] px-3.5 py-2.5 text-sm text-[var(--danger)]">${esc(error)}</div>`
    : "";
  return layout(
    "Sign in",
    `<main class="ambient-bg flex min-h-[100dvh] items-center justify-center px-4 py-8">
      <div class="w-full max-w-sm rounded-3xl border border-[var(--border)] bg-[var(--surface)]/95 p-6 shadow-2xl backdrop-blur-md sm:p-8">
        <div class="mb-6 flex flex-col items-center text-center">
          <div class="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--border)] bg-[var(--surface-2)] shadow-sm">
            ${brandSpark(28, "login-spark")}
          </div>
          <h1 class="text-2xl font-semibold tracking-tight">sunday</h1>
          <p class="mt-1 text-sm text-[var(--muted)]">Personal OS control plane</p>
        </div>
        ${errHtml}
        <form method="post" action="/api/auth/login" class="space-y-4">
          <div>
            <label for="username" class="mb-1.5 block text-xs font-medium text-[var(--muted)]">Username</label>
            <input id="username" name="username" autocomplete="username" required
              class="h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3.5 text-sm text-[var(--text)] outline-none transition placeholder:text-[var(--muted)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/25">
          </div>
          <div>
            <label for="password" class="mb-1.5 block text-xs font-medium text-[var(--muted)]">Password</label>
            <input id="password" name="password" type="password" autocomplete="current-password" required
              class="h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3.5 text-sm text-[var(--text)] outline-none transition placeholder:text-[var(--muted)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/25">
          </div>
          <div>
            <label for="totp" class="mb-1.5 block text-xs font-medium text-[var(--muted)]">2FA Code (TOTP)</label>
            <input id="totp" name="totp" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" required placeholder="000000"
              class="h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3.5 font-mono text-sm tracking-[0.25em] text-[var(--text)] outline-none transition placeholder:tracking-normal placeholder:text-[var(--muted)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/25">
          </div>
          <button type="submit"
            class="mt-2 inline-flex h-11 w-full items-center justify-center rounded-xl bg-[var(--accent)] px-4 text-sm font-medium text-white transition hover:bg-[var(--accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)]">
            Sign in
          </button>
        </form>
      </div>
    </main>`,
  );
}

export function renderHomePage(registry: AppRegistry, username: string): string {
  const dynamicApps = Object.values(registry.apps).map((app) => {
    const running = app.status === "running";
    const dotCls = running ? "bg-[var(--ok)]" : "bg-[var(--muted)]";
    const pillCls = running
      ? "bg-[var(--ok-soft)] text-[var(--ok)]"
      : "bg-[var(--surface-2)] text-[var(--muted)]";
    const initial = esc((app.title || app.name || "A").slice(0, 1).toUpperCase());
    return `<article class="group flex flex-col gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 transition hover:border-[var(--border-strong)] hover:bg-[var(--surface-2)]/60">
      <div class="flex items-start justify-between gap-3">
        <div class="flex min-w-0 items-center gap-3">
          <div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface-2)] text-sm font-semibold text-[var(--accent)]">${initial}</div>
          <div class="min-w-0">
            <a class="block truncate text-[15px] font-semibold text-[var(--text)] no-underline transition group-hover:text-[var(--accent)]" href="${esc(app.route)}" target="_blank" rel="noopener noreferrer">${esc(app.title)}</a>
            <div class="truncate text-xs text-[var(--muted)]">${esc(app.name)} · <span class="font-mono">${esc(app.commit_sha.slice(0, 8))}</span> · ${esc(app.visibility)}</div>
          </div>
        </div>
        <span class="inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${pillCls}">
          <span class="h-1.5 w-1.5 rounded-full ${dotCls}"></span>${esc(app.status)}
        </span>
      </div>
      <div class="mt-auto flex flex-wrap items-center gap-2 pt-2">
        <a class="inline-flex h-10 items-center justify-center rounded-xl bg-[var(--accent)] px-4 text-xs font-medium text-white no-underline transition hover:bg-[var(--accent-hover)]" href="${esc(app.route)}" target="_blank" rel="noopener noreferrer">Open</a>
        <form method="post" action="/api/apps/${encodeURIComponent(app.name)}/restart" class="m-0">
          <button class="inline-flex h-10 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3.5 text-xs font-medium text-[var(--text)] transition hover:bg-[var(--surface-hover)]" type="submit">Restart</button>
        </form>
        <form method="post" action="/api/apps/${encodeURIComponent(app.name)}/stop" class="m-0">
          <button class="inline-flex h-10 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3.5 text-xs font-medium text-[var(--text)] transition hover:bg-[var(--surface-hover)]" type="submit">Stop</button>
        </form>
      </div>
    </article>`;
  }).join("\n");

  const metricsApp = registry.apps["metrics"];
  const metricsHref = metricsApp ? metricsApp.route : "/metrics";
  const metricsTarget = metricsApp ? `target="_blank" rel="noopener noreferrer"` : "";

  return layout(
    "Home",
    `${topbar({ username })}
    <main class="ambient-bg min-h-[calc(100dvh-3.5rem)]">
      <div class="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
        <div class="mb-8 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 class="text-2xl font-semibold tracking-tight sm:text-3xl">Welcome back, <span class="gradient-text">${esc(username)}</span></h1>
            <p class="mt-1.5 text-sm text-[var(--muted)]">Launch your agent workspace, telemetry, and sibling apps.</p>
          </div>
          <form method="post" action="/api/sessions" class="m-0">
            <button type="submit" class="inline-flex h-10 w-full items-center justify-center gap-2 rounded-full bg-[var(--accent)] px-5 text-sm font-medium text-white transition hover:bg-[var(--accent-hover)] sm:w-auto">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
              New Chat
            </button>
          </form>
        </div>
        <section class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <article class="group flex flex-col gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 transition hover:border-[var(--accent)]/50 hover:bg-[var(--surface-2)]/60">
            <div class="flex items-start justify-between gap-3">
              <div class="flex items-center gap-3">
                <div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface-2)]">
                  ${brandSpark(20, "home-chat-spark")}
                </div>
                <div>
                  <a class="block text-[15px] font-semibold text-[var(--text)] no-underline transition group-hover:text-[var(--accent)]" href="/chat">Chat</a>
                  <div class="text-xs text-[var(--muted)]">Built-in agent</div>
                </div>
              </div>
              <span class="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-xs font-medium text-[var(--accent)]">Core</span>
            </div>
            <p class="text-sm text-[var(--muted)]">Resumable SSE agent turns, codebase sandbox, and SHA-256 diff-hash approvals.</p>
            <div class="mt-auto pt-2">
              <a class="inline-flex h-10 items-center justify-center rounded-xl bg-[var(--accent)] px-4 text-xs font-medium text-white no-underline transition hover:bg-[var(--accent-hover)]" href="/chat">Open Chat</a>
            </div>
          </article>
          <article class="group flex flex-col gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 transition hover:border-[var(--accent)]/50 hover:bg-[var(--surface-2)]/60">
            <div class="flex items-start justify-between gap-3">
              <div class="flex items-center gap-3">
                <div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface-2)] text-[var(--accent)]">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3v18h18"/><path d="m7 14 4-4 4 4 5-6"/></svg>
                </div>
                <div>
                  <a class="block text-[15px] font-semibold text-[var(--text)] no-underline transition group-hover:text-[var(--accent)]" href="${esc(metricsHref)}" ${metricsTarget}>Metrics</a>
                  <div class="text-xs text-[var(--muted)]">Telemetry &amp; spend</div>
                </div>
              </div>
              <span class="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-xs font-medium text-[var(--accent)]">Core</span>
            </div>
            <p class="text-sm text-[var(--muted)]">Host CPU, RAM, disk, container stats, OpenRouter balance, and per-app LLM spend.</p>
            <div class="mt-auto pt-2">
              <a class="inline-flex h-10 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-4 text-xs font-medium text-[var(--text)] no-underline transition hover:bg-[var(--surface-hover)]" href="${esc(metricsHref)}" ${metricsTarget}>Open Metrics</a>
            </div>
          </article>
          ${dynamicApps}
        </section>
      </div>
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

export interface ChatToolItem {
  label: string;
  ok: boolean | null;
  detail?: string;
}

export interface ChatMessageRow {
  seq: number;
  role: string;
  content: string;
  tools?: ChatToolItem[];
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
  archivedSessions?: ChatSessionSummary[];
  activeSession: ChatSessionSummary;
  messages: ChatMessageRow[];
  approvals: PendingApprovalRow[];
  lastSeq?: number;
  isStreaming?: boolean;
  statusText?: string;
  errorBanner?: string;
  pausedAtCap?: boolean;
  toolEvents?: ChatToolItem[];
  maxTokens?: number;
  stepLimit?: number;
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
    username: opts.username,
    model: opts.activeSession.model,
    sessions: opts.sessions.map((s) => ({ id: s.id, title: s.title, archived: 0 })),
    archivedSessions: (opts.archivedSessions ?? []).map((s) => ({ id: s.id, title: s.title, archived: 1 })),
    messages: opts.messages,
    approvals: opts.approvals,
    lastSeq: opts.lastSeq ?? 0,
    isStreaming: Boolean(opts.isStreaming),
    statusText: opts.statusText ?? "",
    errorBanner: opts.errorBanner ?? "",
    pausedAtCap: Boolean(opts.pausedAtCap),
    toolEvents: opts.toolEvents ?? [],
    maxTokens: opts.maxTokens ?? 8192,
    stepLimit: opts.stepLimit ?? 10,
  }).replaceAll("<", "\\u003c");

  const menuBtn = `<button type="button" @click="drawerOpen = !drawerOpen" aria-label="Toggle sessions sidebar"
    class="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] transition hover:bg-[var(--surface-hover)] lg:hidden">
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/></svg>
  </button>`;

  const metricsBtn = `<a href="/metrics" class="inline-flex h-9 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--text)] no-underline transition hover:bg-[var(--surface-hover)]">Metrics</a>`;

  return layout(
    "Chat",
    `<div class="flex h-[100dvh] flex-col overflow-hidden bg-[var(--bg)] text-[var(--text)]" x-data="sundayChat()" x-init="init()">
      ${topbar({ username: opts.username, section: "chat", leadingHtml: menuBtn, extraNavHtml: metricsBtn })}
      <div class="relative flex min-h-0 flex-1 overflow-hidden">
        <!-- Mobile backdrop -->
        <div x-show="drawerOpen" x-cloak @click="drawerOpen = false"
          class="fixed inset-0 z-30 bg-black/55 backdrop-blur-[2px] lg:hidden"></div>

        <!-- Sessions sidebar / mobile slide-over drawer -->
        <aside :class="drawerOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'"
          class="fixed inset-y-0 left-0 z-40 flex w-full shrink-0 flex-col border-r border-[var(--border)] bg-[var(--surface)] pt-14 transition-transform duration-200 ease-out sm:w-72 lg:static lg:z-auto lg:pt-0">
          <div class="flex items-center justify-between gap-2 p-3">
            <form method="post" action="/api/sessions" class="m-0 flex-1">
              <button type="submit"
                class="inline-flex h-10 w-full items-center justify-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-4 text-sm font-medium text-[var(--text)] transition hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)]">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
                New Chat
              </button>
            </form>
            <button type="button" @click="drawerOpen = false" aria-label="Close sidebar"
              class="inline-flex h-10 w-10 items-center justify-center rounded-full border border-[var(--border)] text-[var(--muted)] hover:bg-[var(--surface-hover)] lg:hidden">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>
            </button>
          </div>
          <div class="px-3 pb-2">
            <div class="relative flex items-center">
              <svg class="pointer-events-none absolute left-3 h-3.5 w-3.5 text-[var(--muted)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
              <input type="search" x-model="sessionQuery" placeholder="Search chats…" aria-label="Search chats"
                class="h-9 w-full rounded-full border border-[var(--border)] bg-[var(--surface-2)] pl-8 pr-8 text-xs text-[var(--text)] outline-none transition placeholder:text-[var(--muted)] focus:border-[var(--accent)]">
              <button type="button" x-show="sessionQuery" x-cloak @click="sessionQuery = ''" aria-label="Clear search"
                class="absolute right-2 inline-flex h-6 w-6 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>
              </button>
            </div>
            <label class="mt-2 inline-flex h-9 w-full cursor-pointer items-center justify-between rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-3 text-xs text-[var(--muted)] transition hover:border-[var(--border-strong)]">
              <span class="inline-flex items-center gap-2">
                <input type="checkbox" class="accent-[var(--accent)]" x-model="showArchived" @change="saveShowArchived()">
                <span>Show archived</span>
              </span>
              <span class="rounded-full bg-[var(--surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--muted)]" x-text="archivedSessions.length"></span>
            </label>
          </div>
          <div class="flex-1 space-y-1 overflow-y-auto px-2 pb-4">
            <template x-if="!sessionQuery.trim() && showArchived && filteredSessions.length === 0">
              <div class="px-3 py-4 text-center text-xs text-[var(--muted)]">No archived sessions</div>
            </template>
            <template x-if="sessionQuery.trim() && filteredSessions.length === 0">
              <div class="px-3 py-4 text-center text-xs text-[var(--muted)]">No matching sessions</div>
            </template>
            <template x-for="s in filteredSessions" :key="s.id">
              <div :class="s.id === sessionId ? 'bg-[var(--accent-soft)] text-[var(--text)]' : 'text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]'"
                class="group flex items-center gap-1 rounded-xl px-2 py-1.5 transition">
                <template x-if="renamingId === s.id">
                  <input type="text" x-model="renameDraft" x-ref="renameInput"
                    @keydown.enter.prevent="commitRename(s.id)"
                    @keydown.escape.prevent="renamingId = ''"
                    @blur="commitRename(s.id)"
                    class="h-8 min-w-0 flex-1 rounded-lg border border-[var(--accent)] bg-[var(--bg)] px-2 text-xs text-[var(--text)] outline-none">
                </template>
                <template x-if="renamingId !== s.id">
                  <a :href="'/chat?session=' + encodeURIComponent(s.id)"
                    @dblclick.prevent="startRename(s)"
                    class="flex min-w-0 flex-1 items-center gap-1.5 px-1 py-1 text-[13px] font-medium text-inherit no-underline"
                    :title="s.title">
                    <span class="min-w-0 truncate" x-text="s.title"></span>
                    <span x-show="s.archived" x-cloak class="shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0.5 text-[10px] font-normal text-[var(--muted)]">Archived</span>
                  </a>
                </template>
                <div class="flex shrink-0 items-center gap-0.5 opacity-100 transition lg:opacity-0 lg:group-hover:opacity-100" x-show="renamingId !== s.id">
                  <button type="button" @click="startRename(s)" title="Rename"
                    class="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>
                  </button>
                  <form method="post" :action="'/api/sessions/' + encodeURIComponent(s.id) + '/fork'" class="m-0">
                    <button type="submit" title="Fork"
                      class="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]">
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><path d="M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9"/><path d="M12 12v3"/></svg>
                    </button>
                  </form>
                  <template x-if="!s.archived">
                    <form method="post" :action="'/api/sessions/' + encodeURIComponent(s.id) + '/archive'" class="m-0">
                      <button type="submit" title="Archive"
                        class="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]">
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>
                      </button>
                    </form>
                  </template>
                  <template x-if="s.archived">
                    <form method="post" :action="'/api/sessions/' + encodeURIComponent(s.id) + '/unarchive'" class="m-0">
                      <button type="submit" title="Unarchive"
                        class="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--ok-soft)] hover:text-[var(--ok)]">
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 12 2-2 4-4"/><path d="M5 10h11a4 4 0 1 1 0 8h-1"/></svg>
                      </button>
                    </form>
                  </template>
                </div>
              </div>
            </template>
          </div>
        </aside>

        <!-- Main chat pane -->
        <section class="flex min-w-0 flex-1 flex-col">
          <!-- Aligned compact toolbar -->
          <div class="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border)] bg-[var(--bg)]/90 px-3 py-2 sm:px-5">
            <input type="search" x-model="modelQuery" placeholder="Filter models…"
              class="h-9 w-full min-w-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 text-xs text-[var(--text)] outline-none transition placeholder:text-[var(--muted)] focus:border-[var(--accent)] sm:w-44">
            <label class="inline-flex h-9 shrink-0 cursor-pointer items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-xs text-[var(--muted)] transition hover:border-[var(--border-strong)]"
              title="Show only free models">
              <input type="checkbox" class="accent-[var(--accent)]" x-model="freeOnly" @change="saveFreeOnly()">
              <span>Free only</span>
            </label>
            <select x-model="model" aria-label="Model"
              class="h-9 min-w-0 flex-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-xs text-[var(--text)] outline-none transition focus:border-[var(--accent)] sm:max-w-[300px]">
              <option :value="model" x-text="model"></option>
              <template x-for="m in filteredModels" :key="m.id">
                <option :value="m.id" x-text="formatModelLabel(m)"></option>
              </template>
            </select>
            <label class="inline-flex h-9 shrink-0 items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-xs text-[var(--muted)]"
              title="Output token cap sent to OpenRouter (0 = omit)">
              <span>Max</span>
              <input type="number" min="0" step="256" placeholder="0" x-model.number="maxTokens" @change="saveMaxTokens()"
                class="h-7 w-16 bg-transparent text-xs font-medium text-[var(--text)] outline-none">
            </label>
            <label class="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-xs text-[var(--muted)]"
              title="Initial step cap per turn (0 = unlimited; circuit breaker and Stop stay active)">
              <span>Steps</span>
              <input type="number" min="0" step="1" placeholder="0" x-model.number="stepLimit" @change="saveStepPrefs()"
                class="h-7 w-12 bg-transparent text-xs font-medium text-[var(--text)] outline-none">
              <span x-show="Number(stepLimit) === 0" x-cloak class="font-semibold text-[var(--accent)]">∞</span>
            </label>
            <label class="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-xs text-[var(--muted)]"
              title="Steps added when clicking Continue (0 = unlimited)">
              <span>+Steps</span>
              <input type="number" min="0" step="1" placeholder="0" x-model.number="extraSteps" @change="saveStepPrefs()"
                class="h-7 w-12 bg-transparent text-xs font-medium text-[var(--text)] outline-none">
              <span x-show="Number(extraSteps) === 0" x-cloak class="font-semibold text-[var(--accent)]">∞</span>
            </label>
            <div class="ml-auto flex items-center gap-2">
              <button type="button" x-show="streaming" x-cloak @click="stopTurn()"
                class="inline-flex h-9 items-center justify-center rounded-full bg-[var(--danger-soft)] px-3.5 text-xs font-medium text-[var(--danger)] transition hover:bg-[var(--danger)] hover:text-white">
                Stop
              </button>
              <button type="button" x-show="pausedAtCap" x-cloak :disabled="isBusy" @click="continueTurn()"
                class="inline-flex h-9 items-center justify-center rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-3.5 text-xs font-medium text-[var(--accent)] transition hover:bg-[var(--accent)] hover:text-white disabled:opacity-50"
                x-text="Number(extraSteps) === 0 ? 'Continue (unlimited)' : 'Continue (+' + extraSteps + ' steps)'">
              </button>
            </div>
          </div>

          <!-- Scrollable messages -->
          <div class="ambient-bg flex-1 overflow-y-auto px-3 py-5 sm:px-6 sm:py-8" x-ref="scroller">
            <div class="mx-auto flex w-full max-w-3xl flex-col gap-6">
              <!-- Welcome empty state -->
              <div x-show="messages.length === 0 && !liveBuffer && !streaming && toolEvents.length === 0" x-cloak
                class="flex flex-col items-center justify-center py-12 text-center sm:py-20">
                <div class="mb-5 flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-lg">
                  ${brandSpark(30, "welcome-spark")}
                </div>
                <h1 class="text-3xl font-semibold tracking-tight sm:text-4xl">
                  <span class="gradient-text">Hello, ${esc(opts.username)}</span>
                </h1>
                <p class="mt-2 max-w-md text-sm text-[var(--muted)]">Ask sunday to inspect code, tweak UI, check metrics, or open a PR through Sentinel.</p>
                <div class="mt-7 grid w-full max-w-xl grid-cols-1 gap-2.5 sm:grid-cols-3">
                  <button type="button" @click="useStarter('Check git status and summarize recent commits in staging.')"
                    class="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3.5 text-left text-xs text-[var(--text)] transition hover:border-[var(--accent)]/45 hover:bg-[var(--surface-2)]">
                    Summarize recent staging commits
                  </button>
                  <button type="button" @click="useStarter('List available docs and explain the sub-app contract.')"
                    class="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3.5 text-left text-xs text-[var(--text)] transition hover:border-[var(--accent)]/45 hover:bg-[var(--surface-2)]">
                    Explain the sub-app contract
                  </button>
                  <button type="button" @click="useStarter('Audit kernel/ui/ and suggest one focused UX improvement.')"
                    class="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3.5 text-left text-xs text-[var(--text)] transition hover:border-[var(--accent)]/45 hover:bg-[var(--surface-2)]">
                    Suggest a kernel UI tweak
                  </button>
                </div>
              </div>

              <!-- Conversation history -->
              <template x-for="(m, idx) in messages" :key="idx">
                <div>
                  <!-- User message: soft right-aligned pill bubble, no label -->
                  <template x-if="m.role === 'user'">
                    <div class="flex justify-end">
                      <div class="max-w-[88%] whitespace-pre-wrap rounded-3xl rounded-br-lg bg-[var(--user-bubble)] px-4 py-2.5 text-[15px] leading-relaxed text-[var(--text)] sm:max-w-[78%]" x-text="m.content"></div>
                    </div>
                  </template>
                  <!-- Sunday reply: clean editorial layout, no 'assistant' text label -->
                  <template x-if="m.role !== 'user'">
                    <div class="flex items-start gap-3">
                      <div class="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)]">
                        ${brandSpark(15, "msg-spark")}
                      </div>
                      <div class="min-w-0 flex-1 space-y-2">
                        <!-- Per-message smooth tool call dropdown -->
                        <template x-if="m.tools && m.tools.length > 0">
                          <details class="tool-disclosure rounded-2xl border border-[var(--border)] bg-[var(--surface)]/80">
                            <summary class="flex items-center gap-2 px-3 py-2 text-xs font-medium text-[var(--muted)] select-none hover:text-[var(--text)]">
                              <svg class="tool-chevron h-3.5 w-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>
                              <span x-text="summarizeTools(m.tools)"></span>
                            </summary>
                            <div class="space-y-1 border-t border-[var(--border)] px-3 py-2.5">
                              <template x-for="(te, tidx) in m.tools" :key="tidx">
                                <div class="flex flex-col gap-0.5 rounded-lg px-2 py-1 text-xs"
                                  :class="te.ok === false ? 'bg-[var(--danger-soft)] text-[var(--danger)]' : 'bg-[var(--surface-2)]/70 text-[var(--text)]'">
                                  <span class="font-mono break-all" x-text="te.label"></span>
                                  <span x-show="te.detail" class="text-[11px] opacity-80 break-all" x-text="te.detail"></span>
                                </div>
                              </template>
                            </div>
                          </details>
                        </template>
                        <div x-show="m.content" class="prose-sunday text-[15px] text-[var(--text)]" x-html="renderMarkdown(m.content)"></div>
                      </div>
                    </div>
                  </template>
                </div>
              </template>

              <!-- Active streaming / tool activity turn -->
              <div x-show="streaming || liveBuffer.length > 0 || toolEvents.length > 0" x-cloak class="flex items-start gap-3">
                <div class="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)]"
                  :class="waitingForFirstToken ? 'spark-thinking' : ''">
                  ${brandSpark(15, "live-spark")}
                </div>
                <div class="min-w-0 flex-1 space-y-2.5">
                  <template x-if="toolEvents.length > 0">
                    <details class="tool-disclosure rounded-2xl border border-[var(--border)] bg-[var(--surface)]/80" :open="streaming">
                      <summary class="flex items-center gap-2 px-3 py-2 text-xs font-medium text-[var(--muted)] select-none hover:text-[var(--text)]">
                        <svg class="tool-chevron h-3.5 w-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>
                        <span x-text="summarizeTools(toolEvents)"></span>
                      </summary>
                      <div class="space-y-1 border-t border-[var(--border)] px-3 py-2.5">
                        <template x-for="(te, tidx) in toolEvents" :key="tidx">
                          <div class="flex flex-col gap-0.5 rounded-lg px-2 py-1 text-xs"
                            :class="te.ok === false ? 'bg-[var(--danger-soft)] text-[var(--danger)]' : 'bg-[var(--surface-2)]/70 text-[var(--text)]'">
                            <span class="font-mono break-all" x-text="te.label"></span>
                            <span x-show="te.detail" class="text-[11px] opacity-80 break-all" x-text="te.detail"></span>
                          </div>
                        </template>
                      </div>
                    </details>
                  </template>
                  <!-- Vivid shimmer bars before first token arrives -->
                  <div x-show="waitingForFirstToken && !liveBuffer" class="space-y-2.5 py-1">
                    <div class="shimmer-bar w-3/4"></div>
                    <div class="shimmer-bar w-1/2"></div>
                  </div>
                  <div x-show="liveBuffer.length > 0" class="prose-sunday text-[15px] text-[var(--text)]" x-html="renderMarkdown(liveBuffer)"></div>
                </div>
              </div>

              <!-- Error banner -->
              <div x-show="errorBanner" x-cloak class="rounded-2xl border border-[var(--danger)]/35 bg-[var(--danger-soft)] px-4 py-3 text-sm text-[var(--danger)] break-words" x-text="errorBanner"></div>

              <!-- Approval cards -->
              <template x-for="ap in approvals" :key="ap.id">
                <div class="rounded-2xl border border-[var(--accent)]/40 bg-[var(--surface)] p-4 shadow-lg sm:p-5">
                  <div class="flex flex-wrap items-center gap-2 text-sm font-semibold">
                    <span class="inline-flex h-2 w-2 rounded-full bg-[var(--warn)]"></span>
                    <span>Approval required:</span>
                    <span class="font-mono text-xs text-[var(--accent)]" x-text="ap.action_type + ' → ' + ap.target"></span>
                  </div>
                  <p class="mt-1.5 text-sm text-[var(--muted)]" x-text="ap.summary"></p>
                  <div class="mt-2 truncate font-mono text-[11px] text-[var(--muted)]">SHA-256: <span x-text="ap.diff_sha256"></span></div>
                  <pre class="mt-3 max-h-60 overflow-auto rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 font-mono text-xs text-[var(--text)]" x-text="ap.diff_text"></pre>
                  <div class="mt-4 flex flex-wrap items-center gap-2">
                    <button type="button" :disabled="isBusy" @click="decideApproval(ap.id, true)"
                      class="inline-flex h-10 items-center justify-center rounded-xl bg-[var(--accent)] px-4 text-xs font-medium text-white transition hover:bg-[var(--accent-hover)] disabled:opacity-50"
                      x-text="decidingApprovalId === ap.id ? 'Working…' : 'Approve'"></button>
                    <button type="button" :disabled="isBusy" @click="decideApproval(ap.id, false)"
                      class="inline-flex h-10 items-center justify-center rounded-xl border border-[var(--danger)]/40 bg-[var(--danger-soft)] px-4 text-xs font-medium text-[var(--danger)] transition hover:bg-[var(--danger)] hover:text-white disabled:opacity-50">
                      Reject
                    </button>
                  </div>
                </div>
              </template>
            </div>
          </div>

          <!-- Floating Gemini-style pill composer with vivid aurora halo -->
          <div class="shrink-0 bg-gradient-to-t from-[var(--bg)] via-[var(--bg)] to-transparent px-3 pt-2 pb-[max(0.85rem,env(safe-area-inset-bottom))] sm:px-6">
            <div class="composer-shell mx-auto w-full max-w-3xl" :class="waitingForFirstToken || sending ? 'aurora-active' : ''">
              <div class="relative z-10 rounded-3xl border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 pt-3 pb-2.5 shadow-xl">
                <textarea x-model="draft" rows="1"
                  @keydown.meta.enter.prevent="sendMessage()"
                  @keydown.ctrl.enter.prevent="sendMessage()"
                  placeholder="Ask sunday to build, inspect, or deploy…"
                  class="auto-textarea w-full bg-transparent px-1 text-[15px] leading-relaxed text-[var(--text)] outline-none placeholder:text-[var(--muted)]"></textarea>
                <div class="mt-2 flex items-center justify-between gap-2">
                  <div class="flex min-w-0 items-center gap-2">
                    <label title="Attach file"
                      class="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface-2)] text-[var(--muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--text)]">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>
                      <input type="file" class="hidden" @change="uploadAttachment($event)" accept="image/*,.pdf,.txt,.md,.json">
                    </label>
                    <div class="inline-flex h-8 min-w-0 items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface-2)]/70 px-3 text-xs text-[var(--muted)]">
                      <span class="h-2 w-2 shrink-0 rounded-full" :class="statusDotClass"></span>
                      <span class="truncate" x-text="statusLabel"></span>
                    </div>
                    <span x-show="uploadStatus" x-cloak class="hidden truncate text-xs text-[var(--accent)] sm:inline" x-text="uploadStatus"></span>
                  </div>
                  <div class="flex shrink-0 items-center gap-2">
                    <button type="button" x-show="streaming" x-cloak @click="stopTurn()" aria-label="Stop"
                      class="inline-flex h-10 w-10 items-center justify-center rounded-full bg-[var(--danger)] text-white transition hover:opacity-90">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>
                    </button>
                    <button type="button" x-show="!streaming" :disabled="isBusy || !draft.trim()" @click="sendMessage()" aria-label="Send message"
                      class="inline-flex h-10 w-10 items-center justify-center rounded-full bg-[var(--accent)] text-white transition hover:bg-[var(--accent-hover)] disabled:opacity-40">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></svg>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
    <script type="application/json" id="sunday-chat-data">${bootstrapJson}</script>
    <script>
      function sundayChat() {
        const boot = JSON.parse(document.getElementById("sunday-chat-data").textContent || "{}");
        return {
          sessionId: boot.sessionId || "",
          sessions: boot.sessions || [],
          archivedSessions: boot.archivedSessions || [],
          showArchived: (() => {
            try { return localStorage.getItem("sunday.showArchived") === "true"; } catch { return false; }
          })(),
          sessionQuery: "",
          drawerOpen: false,
          renamingId: "",
          renameDraft: "",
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
          stepLimit: (() => {
            const rawSaved = localStorage.getItem("sunday.stepLimit");
            const fallback = Number(boot.stepLimit ?? 10);
            if (rawSaved !== null && rawSaved !== "") {
              const saved = Number(rawSaved);
              if (Number.isFinite(saved) && saved >= 0) return Math.floor(saved);
            }
            return Number.isFinite(fallback) && fallback >= 0 ? Math.floor(fallback) : 10;
          })(),
          extraSteps: (() => {
            const rawSaved = localStorage.getItem("sunday.extraSteps");
            if (rawSaved !== null && rawSaved !== "") {
              const saved = Number(rawSaved);
              if (Number.isFinite(saved) && saved >= 0) return Math.floor(saved);
            }
            return 5;
          })(),
          modelQuery: "",
          freeOnly: (() => {
            try { return localStorage.getItem("sunday.freeOnly") === "true"; } catch { return false; }
          })(),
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
          waitingForFirstToken: Boolean(boot.isStreaming),
          pausedAtCap: Boolean(boot.pausedAtCap),
          liveStatus: boot.isStreaming ? "Thinking…" : (boot.statusText || ""),
          uploadStatus: "",
          lastSeq: boot.lastSeq || 0,
          es: null,
          get isBusy() {
            return this.streaming || this.sending || Boolean(this.decidingApprovalId);
          },
          get statusLabel() {
            if (this.decidingApprovalId) return "Executing approval…";
            if (this.sending) return "Sending…";
            if (this.liveStatus === "completed" || !this.liveStatus) return this.streaming ? "Thinking…" : "Idle";
            if (this.liveStatus === "paused_at_cap") return "Paused (step cap)";
            if (this.liveStatus === "awaiting_approval") return "Awaiting approval";
            if (this.liveStatus === "stopped") return "Stopped";
            if (this.liveStatus === "error") return "Error";
            return this.liveStatus;
          },
          get statusDotClass() {
            if (this.sending || this.streaming || this.decidingApprovalId) return "bg-[var(--accent)] animate-pulse";
            if (this.liveStatus === "paused_at_cap" || this.liveStatus === "awaiting_approval") return "bg-[var(--warn)]";
            if (this.liveStatus === "error") return "bg-[var(--danger)]";
            return "bg-[var(--muted)]";
          },
          get filteredSessions() {
            const list = this.showArchived ? this.archivedSessions : this.sessions;
            const q = this.sessionQuery.trim().toLowerCase();
            if (!q) return list;
            return list.filter((s) => String(s.title || "").toLowerCase().includes(q));
          },
          saveShowArchived() {
            try { localStorage.setItem("sunday.showArchived", this.showArchived ? "true" : "false"); } catch {}
          },
          get filteredModels() {
            const base = this.freeOnly ? this.models.filter((m) => m.is_free === true) : this.models;
            const q = this.modelQuery.trim().toLowerCase();
            if (!q) return base.slice(0, 60);
            return base.filter((m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)).slice(0, 60);
          },
          saveFreeOnly() {
            try { localStorage.setItem("sunday.freeOnly", this.freeOnly ? "true" : "false"); } catch {}
          },
          formatModelLabel(m) {
            if (m.is_free) return m.id + " [:free]";
            if (m.is_router) return m.id + " [router]";
            if (m.prompt_price_per_m !== null) return m.id + " ($" + m.prompt_price_per_m + "/M)";
            return m.id;
          },
          summarizeTools(list) {
            if (!list || !list.length) return "";
            const total = list.length;
            const failed = list.filter((t) => t.ok === false).length;
            const ok = list.filter((t) => t.ok === true).length;
            const word = total === 1 ? "tool call" : "tool calls";
            if (failed > 0) return total + " " + word + " · " + ok + " ok · " + failed + " failed";
            if (ok > 0) return total + " " + word + " · " + ok + " done";
            return total + " " + word + "…";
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
          useStarter(prompt) {
            this.draft = prompt;
            this.sendMessage();
          },
          startRename(s) {
            this.renamingId = s.id;
            this.renameDraft = s.title;
            this.$nextTick(() => {
              const el = this.$refs.renameInput;
              if (el && el.focus) { el.focus(); el.select && el.select(); }
            });
          },
          async commitRename(id) {
            if (this.renamingId !== id) return;
            const title = this.renameDraft.trim();
            this.renamingId = "";
            if (!title) return;
            const res = await fetch("/api/sessions/" + encodeURIComponent(id), {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ title }),
            });
            if (res.ok) {
              const item = this.sessions.find((s) => s.id === id);
              if (item) item.title = title;
            }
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
                  this.waitingForFirstToken = true;
                  this.pausedAtCap = false;
                  this.errorBanner = "";
                  this.toolEvents = [];
                  this.liveBuffer = "";
                  this.liveStatus = "Thinking…";
                } else if (data.event_type === "tool_call") {
                  const args = data.payload.args || {};
                  const tgt = data.payload.target || args.path || args.file || args.branch || args.source_branch || args.dir || "";
                  this.toolEvents.push({ label: "→ " + data.payload.name + (tgt ? " " + tgt : ""), ok: null });
                  this.liveStatus = "Running " + data.payload.name + (tgt ? " " + tgt : "") + "…";
                  this.scrollBottom();
                } else if (data.event_type === "tool_result") {
                  const tgt = data.payload.target || "";
                  this.toolEvents.push({
                    label: (data.payload.ok ? "✓ " : "✗ ") + data.payload.name + (tgt ? " " + tgt : ""),
                    ok: Boolean(data.payload.ok),
                    detail: data.payload.error ? String(data.payload.error) : "",
                  });
                  this.liveStatus = "Thinking…";
                  this.scrollBottom();
                } else if (data.event_type === "circuit_breaker") {
                  const tgt = data.payload.target || "";
                  this.toolEvents.push({
                    label: "⚠ circuit breaker on " + data.payload.tool + (tgt ? " " + tgt : ""),
                    ok: false,
                    detail: String(data.payload.error || ""),
                  });
                  this.scrollBottom();
                } else if (data.event_type === "assistant_delta") {
                  this.waitingForFirstToken = false;
                  this.liveBuffer += data.payload.delta || "";
                  this.liveStatus = "Streaming…";
                  this.scrollBottom();
                } else if (data.event_type === "assistant_done") {
                  this.waitingForFirstToken = false;
                  const seq = data.payload.seq;
                  if (!this.messages.some((m) => m.seq === seq && m.role === "assistant")) {
                    const attached = this.toolEvents.length > 0 ? this.toolEvents.slice() : undefined;
                    this.messages.push({ seq, role: "assistant", content: data.payload.content || this.liveBuffer, ...(attached ? { tools: attached } : {}) });
                    if (attached) this.toolEvents = [];
                  }
                  this.liveBuffer = "";
                  this.scrollBottom();
                } else if (data.event_type === "approval_required") {
                  this.waitingForFirstToken = false;
                  this.approvals.push({
                    id: data.payload.approval_id,
                    action_type: data.payload.action_type,
                    target: data.payload.target,
                    summary: data.payload.summary,
                    diff_text: data.payload.diff_text,
                    diff_sha256: data.payload.diff_sha256,
                  });
                  this.liveStatus = "awaiting_approval";
                  this.scrollBottom();
                } else if (data.event_type === "turn_finished") {
                  this.streaming = false;
                  this.waitingForFirstToken = false;
                  if (this.liveBuffer.trim()) {
                    const attached = this.toolEvents.length > 0 ? this.toolEvents.slice() : undefined;
                    this.messages.push({ seq: 0, role: "assistant", content: this.liveBuffer, ...(attached ? { tools: attached } : {}) });
                    this.liveBuffer = "";
                    if (attached) this.toolEvents = [];
                  }
                  if (data.payload.status === "paused_at_cap") this.pausedAtCap = true;
                  this.liveStatus = data.payload.status;
                } else if (data.event_type === "turn_stopped") {
                  this.streaming = false;
                  this.waitingForFirstToken = false;
                  if (this.liveBuffer.trim()) {
                    this.messages.push({ seq: 0, role: "assistant", content: this.liveBuffer });
                    this.liveBuffer = "";
                  }
                  this.liveStatus = "stopped";
                } else if (data.event_type === "turn_error") {
                  this.streaming = false;
                  this.waitingForFirstToken = false;
                  if (this.liveBuffer.trim()) {
                    this.messages.push({ seq: 0, role: "assistant", content: this.liveBuffer });
                    this.liveBuffer = "";
                  }
                  const errMsg = String(data.payload.error || "unknown");
                  this.errorBanner = errMsg;
                  this.liveStatus = "error";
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
          saveStepPrefs() {
            const s = Number(this.stepLimit);
            const e = Number(this.extraSteps);
            this.stepLimit = Number.isFinite(s) && s >= 0 ? Math.floor(s) : 0;
            this.extraSteps = Number.isFinite(e) && e >= 0 ? Math.floor(e) : 0;
            try {
              localStorage.setItem("sunday.stepLimit", String(this.stepLimit));
              localStorage.setItem("sunday.extraSteps", String(this.extraSteps));
            } catch {}
          },
          async sendMessage() {
            const text = this.draft.trim();
            if (!text || this.isBusy) return;
            this.sending = true;
            this.waitingForFirstToken = true;
            this.liveStatus = "Thinking…";
            this.errorBanner = "";
            this.draft = "";
            this.messages.push({ seq: 0, role: "user", content: text });
            this.scrollBottom();
            try {
              const res = await fetch("/api/sessions/" + encodeURIComponent(this.sessionId) + "/messages", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ content: text, model: this.model, max_tokens: this.maxTokens, step_limit: this.stepLimit }),
              });
              const data = await res.json().catch(() => ({}));
              if (res.ok) {
                this.streaming = true;
                if (data.title) {
                  const cur = this.sessions.find((s) => s.id === this.sessionId);
                  if (cur) cur.title = data.title;
                }
              } else {
                this.waitingForFirstToken = false;
                this.liveStatus = "error";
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
            this.waitingForFirstToken = true;
            this.liveStatus = "Thinking…";
            this.pausedAtCap = false;
            this.errorBanner = "";
            try {
              const res = await fetch("/api/sessions/" + encodeURIComponent(this.sessionId) + "/continue", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ model: this.model, extra_steps: this.extraSteps, max_tokens: this.maxTokens }),
              });
              if (res.ok) {
                this.streaming = true;
              } else {
                this.waitingForFirstToken = false;
                this.liveStatus = "paused_at_cap";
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
              const res = await fetch("/api/approvals/" + encodeURIComponent(id) + "/" + path, {
                method: "POST",
                headers: approved ? { "Content-Type": "application/json" } : undefined,
                body: approved ? JSON.stringify({ max_tokens: this.maxTokens, step_limit: this.stepLimit }) : undefined,
              });
              const data = await res.json().catch(() => ({}));
              if (res.ok || res.status === 404 || data.error === "approval_already_decided") {
                this.approvals = this.approvals.filter((a) => a.id !== id);
              }
              if (data.message) {
                this.messages.push({ seq: 0, role: "assistant", content: data.message });
                this.scrollBottom();
              }
              if (res.ok && data.turn_id) {
                this.waitingForFirstToken = true;
                this.streaming = true;
                this.pausedAtCap = false;
                this.errorBanner = "";
                this.liveStatus = "Thinking…";
              } else {
                this.liveStatus = res.ok ? (approved ? "completed" : "Idle") : "error";
              }
              if (!res.ok) this.errorBanner = "approval failed: " + (data.error || res.status);
            } finally {
              this.decidingApprovalId = "";
            }
          },
          async uploadAttachment(ev) {
            const file = ev.target.files?.[0];
            if (!file) return;
            this.uploadStatus = "Uploading…";
            const buf = await file.arrayBuffer();
            const res = await fetch("/api/sessions/" + encodeURIComponent(this.sessionId) + "/attachments", {
              method: "POST",
              headers: {
                "Content-Type": file.type || "application/octet-stream",
                "X-Filename": encodeURIComponent(file.name),
              },
              body: buf,
            });
            this.uploadStatus = res.ok ? ("Attached " + file.name) : "Upload failed";
            ev.target.value = "";
            setTimeout(() => { if (this.uploadStatus) this.uploadStatus = ""; }, 4000);
          },
        };
      }
    </script>`,
    { headExtra, bodyClass: "overflow-hidden bg-[var(--bg)] text-[var(--text)] antialiased" },
  );
}
