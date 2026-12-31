import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { nextMessageSeq, openDatabase, type KernelDB } from "./core/db/index.js";
import {
  AuthService,
  buildClearSessionCookie,
  buildSessionCookie,
} from "./core/auth/index.js";
import { SentinelClient } from "./core/clients/sentinel.js";
import { DeployerClient } from "./core/clients/deployer.js";
import { loadRegistry, saveRegistry } from "./core/registry/index.js";
import { TurnRunner } from "./core/turns/index.js";
import { PolicyError, redactSecrets } from "./core/policy/index.js";
import { MetricsRangeError, MetricsService, parseMetricsRange } from "./features/metrics.js";
import { InternalLLMProxy } from "./features/internal-llm.js";
import { ModelsCatalog } from "./features/models.js";
import {
  buildApprovalGraph,
  resumeApprovalGraph,
  runChatTurn,
  type AgentDeps,
  type StagedProposal,
} from "./features/agent/graph.js";
import {
  renderChatPage,
  renderHomePage,
  renderLoginPage,
  type ChatMessageRow,
  type ChatSessionSummary,
  type PendingApprovalRow,
} from "./ui/pages.js";
import { renderMetricsPage } from "./ui/metrics.js";

export interface KernelConfig {
  port: number;
  dbPath: string;
  uploadsDir: string;
  registryPath: string;
  docsDir: string;
  appsWorkspaceDir: string;
  stagingDir: string;
  templatesDir?: string;
  sentinelUrl: string;
  sentinelToken: string;
  deployerUrl: string;
  deployerToken: string;
  jwtSecret: string;
  githubOrg: string;
  hostProcDir: string;
  hostRootDir: string;
  staticDir: string;
  secureCookies: boolean;
}

function readSecret(filePath: string | undefined, fallbackEnv: string | undefined, defaultVal = ""): string {
  if (filePath && fs.existsSync(filePath)) {
    return fs.readFileSync(filePath, "utf8").trim();
  }
  return fallbackEnv ?? defaultVal;
}

export function loadKernelConfig(): KernelConfig {
  return {
    port: Number(process.env.PORT ?? "3000"),
    dbPath: process.env.DB_PATH ?? "/data/kernel.sqlite",
    uploadsDir: process.env.UPLOADS_DIR ?? "/data/uploads",
    registryPath: process.env.REGISTRY_PATH ?? "/srv/sunday/apps/registry.json",
    docsDir: process.env.DOCS_DIR ?? "/srv/sunday/repo/docs",
    appsWorkspaceDir: process.env.APPS_WORKSPACE_DIR ?? "/workspace/apps",
    stagingDir: process.env.STAGING_DIR ?? "/workspace/sunday-staging",
    templatesDir: process.env.TEMPLATES_DIR ?? "/workspace/templates",
    sentinelUrl: process.env.SENTINEL_URL ?? "http://sentinel:8081",
    sentinelToken: readSecret(process.env.SENTINEL_TOKEN_FILE, process.env.SENTINEL_TOKEN),
    deployerUrl: process.env.DEPLOYER_URL ?? "http://deployer:8082",
    deployerToken: readSecret(process.env.DEPLOYER_TOKEN_FILE, process.env.DEPLOYER_TOKEN),
    jwtSecret: readSecret(process.env.JWT_SECRET_FILE, process.env.JWT_SECRET, crypto.randomBytes(32).toString("hex")),
    githubOrg: process.env.GITHUB_ORG ?? "",
    hostProcDir: process.env.HOST_PROC_DIR ?? "/host/proc",
    hostRootDir: process.env.HOST_ROOT_DIR ?? "/host/root",
    staticDir: process.env.STATIC_DIR ?? path.join(path.dirname(new URL(import.meta.url).pathname), "ui/static"),
    secureCookies: process.env.NODE_ENV === "production",
  };
}

function readBody(req: http.IncomingMessage, maxBytes = 20 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("payload_too_large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function sendHtml(res: http.ServerResponse, status: number, html: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", ...headers });
  res.end(html);
}

export interface ToolCallItem {
  label: string;
  ok: boolean | null;
  detail?: string;
}

export function deriveSessionTitle(raw: string): string {
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^[#>*\-\s]+/, "")
    .replace(/[`*_~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "New Session";
  if (cleaned.length <= 48) return cleaned;
  const cut = cleaned.slice(0, 48);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > 16 ? cut.slice(0, lastSpace) : cut).trim() + "…";
}

function parseToolRow(toolName: string | null, content: string): ToolCallItem {
  const name = toolName || "tool";
  const isError = content.startsWith("Tool error (");
  let target = "";
  let detail = "";
  const firstNl = content.indexOf("\n");
  const body = firstNl >= 0 ? content.slice(firstNl + 1).trim() : "";
  if (body.startsWith("{")) {
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      for (const k of ["path", "file", "branch", "source_branch", "dir", "repo"]) {
        if (typeof parsed[k] === "string" && parsed[k]) {
          target = parsed[k] as string;
          break;
        }
      }
    } catch {}
  }
  if (isError) {
    const colonIdx = content.indexOf("): ");
    detail = colonIdx >= 0 ? content.slice(colonIdx + 3).trim().slice(0, 180) : content.slice(0, 180);
  } else if (!target && body) {
    detail = body.slice(0, 140);
  }
  const label = `${isError ? "✗ " : "✓ "}${name}${target ? ` ${target}` : ""}`;
  return { label, ok: !isError, ...(detail ? { detail } : {}) };
}

export function groupMessagesWithTools(
  rows: Array<{ seq: number; role: string; content: string; tool_name?: string | null }>,
): { messages: Array<ChatMessageRow & { tools?: ToolCallItem[] }>; trailingTools: ToolCallItem[] } {
  const messages: Array<ChatMessageRow & { tools?: ToolCallItem[] }> = [];
  let pendingTools: ToolCallItem[] = [];
  for (const r of rows) {
    if (r.role === "tool" && r.tool_name === "approval_outcome") {
      if (pendingTools.length > 0) {
        messages.push({ seq: r.seq - 0.5, role: "assistant", content: "", tools: pendingTools });
        pendingTools = [];
      }
      messages.push({ seq: r.seq, role: "assistant", content: r.content });
      continue;
    }
    if (r.role === "tool") {
      pendingTools.push(parseToolRow(r.tool_name ?? null, r.content));
      continue;
    }
    if (r.role === "assistant" && pendingTools.length > 0) {
      messages.push({ seq: r.seq, role: r.role, content: r.content, tools: pendingTools });
      pendingTools = [];
    } else if (r.role === "user" && pendingTools.length > 0) {
      messages.push({ seq: r.seq - 0.5, role: "assistant", content: "", tools: pendingTools });
      pendingTools = [];
      messages.push({ seq: r.seq, role: r.role, content: r.content });
    } else {
      messages.push({ seq: r.seq, role: r.role, content: r.content });
    }
  }
  return { messages, trailingTools: pendingTools };
}

function backfillUntitledSessions(db: KernelDB): void {
  const untitled = db
    .prepare("SELECT id FROM sessions WHERE title = 'New Session'")
    .all() as Array<{ id: string }>;
  const findFirst = db.prepare(
    "SELECT content FROM messages WHERE session_id = ? AND role = 'user' ORDER BY seq ASC LIMIT 1",
  );
  const upd = db.prepare("UPDATE sessions SET title = ? WHERE id = ?");
  for (const s of untitled) {
    const first = findFirst.get(s.id) as { content: string } | undefined;
    if (!first) continue;
    const next = deriveSessionTitle(first.content);
    if (next !== "New Session") upd.run(next, s.id);
  }
}

function ensureDefaultSession(db: KernelDB, requestedId?: string | null): ChatSessionSummary {
  if (requestedId) {
    const row = db
      .prepare("SELECT id, title, model, archived FROM sessions WHERE id = ?")
      .get(requestedId) as ChatSessionSummary | undefined;
    if (row) return row;
  }
  const latest = db
    .prepare("SELECT id, title, model, archived FROM sessions WHERE archived = 0 ORDER BY updated_at DESC LIMIT 1")
    .get() as ChatSessionSummary | undefined;
  if (latest) return latest;
  const id = crypto.randomUUID();
  db.prepare("INSERT INTO sessions (id, title, model) VALUES (?, 'New Session', 'openrouter/auto')").run(id);
  return { id, title: "New Session", model: "openrouter/auto", archived: 0 };
}

export interface KernelApp {
  server: http.Server;
  db: KernelDB;
  auth: AuthService;
  turns: TurnRunner;
  close(): Promise<void>;
}

export function createKernelApp(cfg: KernelConfig): KernelApp {
  fs.mkdirSync(cfg.uploadsDir, { recursive: true });
  const db = openDatabase(cfg.dbPath);
  const auth = new AuthService(db, cfg.jwtSecret);
  const sentinel = new SentinelClient({ baseUrl: cfg.sentinelUrl, token: cfg.sentinelToken });
  const deployer = new DeployerClient({ baseUrl: cfg.deployerUrl, token: cfg.deployerToken });
  const turns = new TurnRunner(db);
  turns.recoverOrphans();

  const metrics = new MetricsService({
    db,
    deployer,
    sentinel,
    hostProcDir: cfg.hostProcDir,
    hostRootDir: cfg.hostRootDir,
  });
  const internalLLM = new InternalLLMProxy(db, sentinel, cfg.registryPath);
  const modelsCatalog = new ModelsCatalog(sentinel);

  const agentDeps: AgentDeps = {
    db,
    sentinel,
    deployer,
    docsDir: cfg.docsDir,
    appsWorkspaceDir: cfg.appsWorkspaceDir,
    stagingDir: cfg.stagingDir,
    templatesDir: cfg.templatesDir,
    registryPath: cfg.registryPath,
    githubOrg: cfg.githubOrg,
    sentinelUrl: cfg.sentinelUrl,
    sentinelToken: cfg.sentinelToken,
  };
  const approvalGraph = buildApprovalGraph(agentDeps);

  metrics.startSampler(30_000);
  const pruneTimer = setInterval(() => {
    auth.pruneExpiredRevocations();
    metrics.pruneOldSamples();
  }, 3_600_000);
  pruneTimer.unref();

  const server = http.createServer(async (req, res) => {
    try {
      const method = req.method ?? "GET";
      const parsed = new URL(req.url ?? "/", "http://127.0.0.1");
      const pathname = parsed.pathname;

      if (method === "GET" && pathname === "/healthz") {
        return sendJson(res, 200, { ok: true, service: "kernel" });
      }

      if (method === "GET" && pathname === "/internal/auth/verify") {
        const payload = auth.verifyCookieHeader(req.headers.cookie);
        if (!payload) {
          res.writeHead(401);
          res.end();
          return;
        }
        res.writeHead(200, { "X-Auth-User": payload.username });
        res.end();
        return;
      }

      if (method === "POST" && pathname === "/internal/llm/v1/chat/completions") {
        const raw = await readBody(req, 4 * 1024 * 1024);
        const body = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
        const out = await internalLLM.handleChatCompletions(req.headers.authorization, body);
        res.writeHead(out.status, { "content-type": out.contentType });
        res.end(out.body);
        return;
      }

      if (method === "GET" && pathname.startsWith("/static/")) {
        const file = path.basename(pathname);
        const full = path.join(cfg.staticDir, file);
        if (!fs.existsSync(full)) return sendJson(res, 404, { error: "not_found" });
        const ext = path.extname(file);
        const ct = ext === ".css" ? "text/css; charset=utf-8" : "application/octet-stream";
        res.writeHead(200, { "content-type": ct });
        res.end(fs.readFileSync(full));
        return;
      }

      if (method === "GET" && pathname === "/login") {
        return sendHtml(res, 200, renderLoginPage());
      }

      if (method === "POST" && pathname === "/api/auth/login") {
        const raw = (await readBody(req, 64 * 1024)).toString("utf8");
        const ct = req.headers["content-type"] ?? "";
        let username = "";
        let password = "";
        let totp = "";
        if (ct.includes("application/json")) {
          const parsedBody = JSON.parse(raw) as { username?: string; password?: string; totp?: string };
          username = parsedBody.username ?? "";
          password = parsedBody.password ?? "";
          totp = parsedBody.totp ?? "";
        } else {
          const form = new URLSearchParams(raw);
          username = form.get("username") ?? "";
          password = form.get("password") ?? "";
          totp = form.get("totp") ?? "";
        }
        const session = auth.authenticate(username, password, totp);
        if (!session) {
          if (ct.includes("application/json")) {
            return sendJson(res, 401, { error: "invalid_credentials" });
          }
          return sendHtml(res, 401, renderLoginPage("Invalid credentials or 2FA code"));
        }
        const cookie = buildSessionCookie(session.token, 86_400, cfg.secureCookies);
        if (ct.includes("application/json")) {
          res.writeHead(200, { "content-type": "application/json", "set-cookie": cookie });
          res.end(JSON.stringify({ ok: true, username: session.payload.username }));
          return;
        }
        res.writeHead(303, { Location: "/", "set-cookie": cookie });
        res.end();
        return;
      }

      if (method === "POST" && pathname === "/logout") {
        const payload = auth.verifyCookieHeader(req.headers.cookie);
        if (payload) auth.revoke(payload);
        res.writeHead(303, { Location: "/login", "set-cookie": buildClearSessionCookie(cfg.secureCookies) });
        res.end();
        return;
      }

      const user = auth.verifyCookieHeader(req.headers.cookie);
      if (!user) {
        if (pathname.startsWith("/api/")) {
          return sendJson(res, 401, { error: "unauthorized" });
        }
        res.writeHead(302, { Location: "/login" });
        res.end();
        return;
      }

      if (method === "GET" && pathname === "/") {
        const reg = loadRegistry(cfg.registryPath);
        try {
          const stats = await deployer.stats();
          const byApp = new Map(stats.map((c) => [c.app, c.state.toLowerCase()]));
          for (const app of Object.values(reg.apps)) {
            const state = byApp.get(app.name);
            if (!state) continue;
            if (state === "running") app.status = "running";
            else if (state === "exited" || state === "dead" || state === "created") app.status = "stopped";
          }
        } catch { /* keep registry status if deployer unreachable */ }
        return sendHtml(res, 200, renderHomePage(reg, user.username));
      }

      if (method === "GET" && pathname === "/chat") {
        backfillUntitledSessions(db);
        const activeSession = ensureDefaultSession(db, parsed.searchParams.get("session"));
        const sessions = db
          .prepare("SELECT id, title, model, archived FROM sessions WHERE archived = 0 ORDER BY updated_at DESC")
          .all() as unknown as ChatSessionSummary[];
        const archivedSessions = db
          .prepare("SELECT id, title, model, archived FROM sessions WHERE archived = 1 ORDER BY updated_at DESC")
          .all() as unknown as ChatSessionSummary[];
        const rawRows = db
          .prepare("SELECT seq, role, content, tool_name FROM messages WHERE session_id = ? ORDER BY seq ASC")
          .all(activeSession.id) as Array<{ seq: number; role: string; content: string; tool_name: string | null }>;
        const { messages, trailingTools } = groupMessagesWithTools(rawRows);
        const approvals = db
          .prepare("SELECT id, action_type, target, summary, diff_text, diff_sha256 FROM approvals WHERE session_id = ? AND status = 'pending' ORDER BY created_at ASC")
          .all(activeSession.id) as unknown as PendingApprovalRow[];
        const activeRow = db
          .prepare("SELECT active_turn_id FROM sessions WHERE id = ?")
          .get(activeSession.id) as { active_turn_id: string | null } | undefined;
        const isStreaming = Boolean(activeRow?.active_turn_id);
        const lastStartRow = db
          .prepare("SELECT COALESCE(MAX(seq), 0) AS start_seq FROM turn_events WHERE session_id = ? AND event_type = 'turn_started'")
          .get(activeSession.id) as { start_seq: number };
        const startSeq = Number(lastStartRow.start_seq);
        let lastSeq = 0;
        let statusText = "";
        let errorBanner = "";
        let pausedAtCap = false;
        const toolEvents: ToolCallItem[] = [];
        if (isStreaming) {
          lastSeq = startSeq > 0 ? startSeq - 1 : 0;
        } else {
          const seqRow = db
            .prepare("SELECT COALESCE(MAX(seq), 0) AS max_seq FROM turn_events WHERE session_id = ?")
            .get(activeSession.id) as { max_seq: number };
          lastSeq = Number(seqRow.max_seq);
          const lastTurn = db
            .prepare("SELECT status, error_text FROM turns WHERE session_id = ? ORDER BY rowid DESC LIMIT 1")
            .get(activeSession.id) as { status: string; error_text: string | null } | undefined;
          if (lastTurn) {
            if (lastTurn.status === "failed") {
              statusText = "error";
              errorBanner = lastTurn.error_text || "turn failed";
            } else if (lastTurn.status === "paused_at_cap") {
              statusText = "paused_at_cap";
              pausedAtCap = true;
            } else if (lastTurn.status === "stopped") {
              statusText = "stopped";
            } else {
              statusText = lastTurn.status;
            }
          }
          if (trailingTools.length > 0) {
            toolEvents.push(...trailingTools);
          }
        }
        const rawDefaultMax = Number(process.env.CHAT_MAX_TOKENS ?? "8192");
        const defaultMaxTokens = Number.isFinite(rawDefaultMax) && rawDefaultMax >= 0 ? Math.floor(rawDefaultMax) : 8192;
        const rawDefaultSteps = Number(process.env.CHAT_STEP_LIMIT ?? "10");
        const defaultStepLimit = Number.isFinite(rawDefaultSteps) && rawDefaultSteps >= 0 ? Math.floor(rawDefaultSteps) : 10;
        return sendHtml(
          res,
          200,
          renderChatPage({
            username: user.username,
            sessions,
            archivedSessions,
            activeSession,
            messages,
            approvals,
            lastSeq,
            isStreaming,
            statusText,
            errorBanner,
            pausedAtCap,
            toolEvents,
            maxTokens: defaultMaxTokens,
            stepLimit: defaultStepLimit,
          }),
        );
      }

      if (method === "GET" && pathname === "/metrics") {
        return sendHtml(res, 200, renderMetricsPage({ username: user.username, registry: loadRegistry(cfg.registryPath) }));
      }

      if (method === "GET" && pathname === "/api/metrics") {
        const range = parseMetricsRange(parsed.searchParams, "24h");
        return sendJson(res, 200, await metrics.collect(range));
      }

      if (method === "GET" && pathname === "/api/metrics/history") {
        const range = parseMetricsRange(parsed.searchParams, "1h");
        return sendJson(res, 200, metrics.collectHistory(range));
      }

      if (method === "GET" && pathname === "/api/models") {
        try {
          const models = await modelsCatalog.list();
          return sendJson(res, 200, { models });
        } catch (err) {
          return sendJson(res, 502, { error: err instanceof Error ? err.message : String(err), models: [] });
        }
      }

      if (method === "GET" && pathname === "/api/sessions") {
        const sessions = db.prepare("SELECT id, title, model, archived, updated_at FROM sessions ORDER BY updated_at DESC").all();
        return sendJson(res, 200, { sessions });
      }

      if (method === "POST" && pathname === "/api/sessions") {
        const id = crypto.randomUUID();
        db.prepare("INSERT INTO sessions (id, title, model) VALUES (?, 'New Session', 'openrouter/auto')").run(id);
        if ((req.headers.accept ?? "").includes("application/json")) {
          return sendJson(res, 201, { id });
        }
        res.writeHead(303, { Location: `/chat?session=${encodeURIComponent(id)}` });
        res.end();
        return;
      }

      const sessionRenameMatch = /^\/api\/sessions\/([^/]+)$/.exec(pathname);
      if (method === "PATCH" && sessionRenameMatch) {
        const sessionId = decodeURIComponent(sessionRenameMatch[1]!);
        const body = JSON.parse((await readBody(req, 16 * 1024)).toString("utf8")) as { title?: string };
        const cleanTitle = String(body.title ?? "").trim().slice(0, 80);
        if (!cleanTitle) return sendJson(res, 400, { error: "empty_title" });
        const upd = db
          .prepare("UPDATE sessions SET title = ?, updated_at = datetime('now') WHERE id = ?")
          .run(cleanTitle, sessionId);
        if (Number(upd.changes) === 0) return sendJson(res, 404, { error: "session_not_found" });
        return sendJson(res, 200, { ok: true, id: sessionId, title: cleanTitle });
      }

      const sessionMatch = /^\/api\/sessions\/([^/]+)\/(messages|stream|stop|continue|fork|archive|unarchive|attachments)$/.exec(pathname);
      if (sessionMatch) {
        const sessionId = decodeURIComponent(sessionMatch[1]!);
        const action = sessionMatch[2]!;

        if (method === "POST" && action === "fork") {
          const src = db.prepare("SELECT title, model FROM sessions WHERE id = ?").get(sessionId) as { title: string; model: string } | undefined;
          if (!src) return sendJson(res, 404, { error: "session_not_found" });
          const newId = crypto.randomUUID();
          db.prepare("INSERT INTO sessions (id, title, model, parent_session_id) VALUES (?, ?, ?, ?)").run(
            newId,
            `${src.title} (fork)`,
            src.model,
            sessionId,
          );
          const msgs = db.prepare("SELECT seq, role, content FROM messages WHERE session_id = ? ORDER BY seq ASC").all(sessionId) as unknown as ChatMessageRow[];
          const ins = db.prepare("INSERT INTO messages (id, session_id, seq, role, content) VALUES (?, ?, ?, ?, ?)");
          for (const m of msgs) ins.run(crypto.randomUUID(), newId, m.seq, m.role, m.content);
          res.writeHead(303, { Location: `/chat?session=${encodeURIComponent(newId)}` });
          res.end();
          return;
        }

        if (method === "POST" && action === "archive") {
          db.prepare("UPDATE sessions SET archived = 1, updated_at = datetime('now') WHERE id = ?").run(sessionId);
          res.writeHead(303, { Location: "/chat" });
          res.end();
          return;
        }

        if (method === "POST" && action === "unarchive") {
          db.prepare("UPDATE sessions SET archived = 0, updated_at = datetime('now') WHERE id = ?").run(sessionId);
          res.writeHead(303, { Location: `/chat?session=${encodeURIComponent(sessionId)}` });
          res.end();
          return;
        }

        if (method === "POST" && action === "stop") {
          const stopped = turns.stop(sessionId);
          return sendJson(res, 200, { ok: true, stopped });
        }

        if (method === "POST" && action === "attachments") {
          const raw = await readBody(req, 20 * 1024 * 1024);
          const id = crypto.randomUUID();
          const filename = path.basename(decodeURIComponent(String(req.headers["x-filename"] ?? "upload.bin")));
          const mime = String(req.headers["content-type"] ?? "application/octet-stream");
          const storedPath = path.join(cfg.uploadsDir, `${id}-${filename}`);
          fs.writeFileSync(storedPath, raw);
          const extracted = mime.startsWith("text/") || mime.includes("json") ? raw.toString("utf8").slice(0, 8000) : "";
          db.prepare(
            "INSERT INTO attachments (id, session_id, filename, mime_type, size_bytes, storage_path, extracted_text) VALUES (?, ?, ?, ?, ?, ?, ?)",
          ).run(id, sessionId, filename, mime, raw.length, storedPath, extracted);
          return sendJson(res, 201, { ok: true, id, filename, size_bytes: raw.length });
        }

        if (method === "POST" && (action === "messages" || action === "continue")) {
          const body = JSON.parse((await readBody(req, 1024 * 1024)).toString("utf8")) as {
            content?: string;
            model?: string;
            step_limit?: number;
            extra_steps?: number;
            max_tokens?: number;
          };
          const model = body.model ?? "openrouter/auto";
          const rawMaxTokens = Number(body.max_tokens);
          const maxTokens =
            body.max_tokens !== undefined && Number.isFinite(rawMaxTokens) && rawMaxTokens >= 0
              ? Math.floor(rawMaxTokens)
              : undefined;
          db.prepare("UPDATE sessions SET model = ?, updated_at = datetime('now') WHERE id = ?").run(model, sessionId);

          let updatedTitle: string | undefined;
          if (action === "messages") {
            const content = String(body.content ?? "").trim();
            if (!content) return sendJson(res, 400, { error: "empty_message" });
            const seq = nextMessageSeq(db, sessionId);
            db.prepare("INSERT INTO messages (id, session_id, seq, role, content) VALUES (?, ?, ?, 'user', ?)").run(
              crypto.randomUUID(),
              sessionId,
              seq,
              content,
            );
            const cur = db.prepare("SELECT title FROM sessions WHERE id = ?").get(sessionId) as { title: string } | undefined;
            if (cur && cur.title === "New Session") {
              const derived = deriveSessionTitle(content);
              if (derived !== "New Session") {
                db.prepare("UPDATE sessions SET title = ? WHERE id = ?").run(derived, sessionId);
                updatedTitle = derived;
              }
            }
          }
          const parseStepLimit = (raw: unknown, fallback: number): number => {
            if (raw === undefined || raw === null || raw === "") return fallback;
            const n = Number(raw);
            return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
          };
          const rawEnvSteps = Number(process.env.CHAT_STEP_LIMIT ?? "10");
          const envDefaultSteps = Number.isFinite(rawEnvSteps) && rawEnvSteps >= 0 ? Math.floor(rawEnvSteps) : 10;
          const stepLimit =
            action === "continue"
              ? parseStepLimit(body.extra_steps, 5)
              : parseStepLimit(body.step_limit, envDefaultSteps);
          try {
            const turnId = turns.startTurn(sessionId, model, stepLimit, async ({ turnId: tid, signal, emit }) => {
              return runChatTurn(agentDeps, { sessionId, turnId: tid, model, stepLimit, maxTokens, signal, emit });
            });
            return sendJson(res, 202, { ok: true, turn_id: turnId, ...(updatedTitle ? { title: updatedTitle } : {}) });
          } catch (err) {
            return sendJson(res, 409, { error: err instanceof Error ? err.message : String(err) });
          }
        }

        if (method === "GET" && action === "stream") {
          const afterSeq = Number(parsed.searchParams.get("after_seq") ?? "0");
          res.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache",
            connection: "keep-alive",
            "x-accel-buffering": "no",
          });
          let sentSeq = afterSeq;
          const sendEvent = (ev: { seq: number; event_type: string; payload: Record<string, unknown> }) => {
            if (ev.seq <= sentSeq) return;
            sentSeq = ev.seq;
            res.write(`data: ${JSON.stringify(ev)}\n\n`);
          };
          for (const ev of turns.getEventsAfter(sessionId, afterSeq)) {
            sendEvent(ev);
          }
          const unsub = turns.subscribe(sessionId, sendEvent);
          const ping = setInterval(() => res.write(": ping\n\n"), 15_000);
          req.on("close", () => {
            clearInterval(ping);
            unsub();
          });
          return;
        }
      }

      const approvalMatch = /^\/api\/approvals\/([^/]+)\/(approve|reject)$/.exec(pathname);
      if (method === "POST" && approvalMatch) {
        const approvalId = decodeURIComponent(approvalMatch[1]!);
        const approved = approvalMatch[2] === "approve";
        const row = db
          .prepare("SELECT id, session_id, turn_id, action_type, target, summary, diff_text, diff_sha256, payload_sha256, payload_json, status FROM approvals WHERE id = ?")
          .get(approvalId) as {
            id: string;
            session_id: string;
            turn_id: string;
            action_type: StagedProposal["actionType"];
            target: string;
            summary: string;
            diff_text: string;
            diff_sha256: string;
            payload_sha256: string;
            payload_json: string;
            status: string;
          } | undefined;
        if (!row) return sendJson(res, 404, { error: "approval_not_found" });
        if (approved) {
          const active = db
            .prepare("SELECT active_turn_id FROM sessions WHERE id = ?")
            .get(row.session_id) as { active_turn_id: string | null } | undefined;
          if (active?.active_turn_id) {
            return sendJson(res, 409, { error: "turn_in_progress" });
          }
        }
        const claimed = db
          .prepare("UPDATE approvals SET status = 'executing' WHERE id = ? AND status = 'pending'")
          .run(approvalId);
        if (Number(claimed.changes) !== 1) return sendJson(res, 409, { error: "approval_already_decided" });

        const proposal: StagedProposal = {
          approvalId: row.id,
          actionType: row.action_type,
          target: row.target,
          summary: row.summary,
          diffText: row.diff_text,
          diffSha256: row.diff_sha256,
          payloadSha256: row.payload_sha256,
          payload: JSON.parse(row.payload_json) as Record<string, unknown>,
        };
        const appendApprovalMessage = (text: string): string => {
          const safe = redactSecrets(text);
          const seqRow = db
            .prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq FROM messages WHERE session_id = ?")
            .get(row.session_id) as { next_seq: number };
          db.prepare("INSERT INTO messages (id, session_id, seq, role, content, tool_name) VALUES (?, ?, ?, 'tool', ?, 'approval_outcome')")
            .run(crypto.randomUUID(), row.session_id, Number(seqRow.next_seq), safe);
          return safe;
        };
        const formatApprovalResult = (out: Record<string, unknown>): string => {
          if (!approved) return `Rejected \`${proposal.actionType}\` on \`${proposal.target}\` (approval_id=${proposal.approvalId}).`;
          let parsedOut: Record<string, unknown> = out;
          if (typeof out.assistantText === "string" && out.assistantText.trim()) {
            try {
              parsedOut = JSON.parse(out.assistantText) as Record<string, unknown>;
            } catch {}
          }
          if (proposal.actionType === "open_pr") {
            const pr = (parsedOut.pr && typeof parsedOut.pr === "object" ? parsedOut.pr : {}) as Record<string, unknown>;
            const prUrl = typeof pr.html_url === "string" ? pr.html_url : "";
            const prNum = typeof pr.number === "number" ? ` (#${pr.number})` : "";
            return prUrl
              ? `✓ Created PR${prNum} on \`${proposal.target}\`: ${prUrl} (approval_id=${proposal.approvalId})`
              : `✓ Executed \`open_pr\` on \`${proposal.target}\`${prNum} (approval_id=${proposal.approvalId}).`;
          }
          if (proposal.actionType === "create_app_repo") {
            const repoUrl = typeof parsedOut.repo_url === "string" ? `: ${parsedOut.repo_url}` : "";
            return `✓ Approved and executed \`create_app_repo\` on \`${proposal.target}\`${repoUrl} (approval_id=${proposal.approvalId}).`;
          }
          if (proposal.actionType === "create_and_deploy_app" || proposal.actionType === "deploy_app") {
            const app = String(proposal.payload.app ?? proposal.target);
            const sha = String(proposal.payload.commit_sha ?? "");
            const deploy = (parsedOut.deploy && typeof parsedOut.deploy === "object" ? parsedOut.deploy : {}) as Record<string, unknown>;
            const route = typeof deploy.route === "string" ? deploy.route : `/apps/${app}/`;
            return `✓ Approved and executed \`${proposal.actionType}\` on \`${proposal.target}\`: commit_sha=${sha}, route=${route}, status=running (approval_id=${proposal.approvalId}).`;
          }
          return `✓ Approved and executed \`${proposal.actionType}\` on \`${proposal.target}\` (approval_id=${proposal.approvalId}).`;
        };
        try {
          const out = await resumeApprovalGraph(approvalGraph, `${row.session_id}:${row.id}`, proposal, approved);
          const message = appendApprovalMessage(formatApprovalResult(out));
          let resumedTurnId: string | undefined;
          if (approved) {
            let body: { max_tokens?: number; step_limit?: number } = {};
            try {
              const rawBody = (await readBody(req, 64 * 1024)).toString("utf8").trim();
              if (rawBody) body = JSON.parse(rawBody) as { max_tokens?: number; step_limit?: number };
            } catch { /* optional body */ }
            const sessRow = db
              .prepare("SELECT model FROM sessions WHERE id = ?")
              .get(row.session_id) as { model: string } | undefined;
            const turnRow = db
              .prepare("SELECT model, step_limit FROM turns WHERE id = ?")
              .get(row.turn_id) as { model: string; step_limit: number } | undefined;
            const resumeModel = sessRow?.model || turnRow?.model || "openrouter/auto";
            const rawEnvSteps = Number(process.env.CHAT_STEP_LIMIT ?? "10");
            const envDefaultSteps = Number.isFinite(rawEnvSteps) && rawEnvSteps >= 0 ? Math.floor(rawEnvSteps) : 10;
            const rawStepLimit = Number(body.step_limit);
            const resumeStepLimit =
              body.step_limit !== undefined && Number.isFinite(rawStepLimit) && rawStepLimit >= 0
                ? Math.floor(rawStepLimit)
                : Number.isFinite(turnRow?.step_limit) && Number(turnRow!.step_limit) >= 0
                  ? Math.floor(Number(turnRow!.step_limit))
                  : envDefaultSteps;
            const rawMaxTokens = Number(body.max_tokens);
            const resumeMaxTokens =
              body.max_tokens !== undefined && Number.isFinite(rawMaxTokens) && rawMaxTokens >= 0
                ? Math.floor(rawMaxTokens)
                : undefined;
            try {
              resumedTurnId = turns.startTurn(
                row.session_id,
                resumeModel,
                resumeStepLimit,
                async ({ turnId: tid, signal, emit }) => {
                  return runChatTurn(agentDeps, {
                    sessionId: row.session_id,
                    turnId: tid,
                    model: resumeModel,
                    stepLimit: resumeStepLimit,
                    maxTokens: resumeMaxTokens,
                    signal,
                    emit,
                  });
                },
              );
            } catch { /* non-fatal if another turn raced in */ }
          }
          return sendJson(res, 200, {
            ok: true,
            result: out,
            message,
            ...(resumedTurnId ? { turn_id: resumedTurnId, resumed: true } : {}),
          });
        } catch (err) {
          db.prepare("UPDATE approvals SET status = 'pending' WHERE id = ? AND status = 'executing'").run(approvalId);
          const errMsg = err instanceof Error ? err.message : String(err);
          const message = appendApprovalMessage(`✗ Approval failed for \`${proposal.actionType}\` on \`${proposal.target}\` (approval_id=${proposal.approvalId}): ${errMsg}`);
          return sendJson(res, err instanceof PolicyError ? err.statusCode : 500, { error: errMsg, message });
        }
      }

      const appActionMatch = /^\/api\/apps\/([a-z0-9-]+)\/(stop|restart)$/.exec(pathname);
      if (method === "POST" && appActionMatch) {
        const app = appActionMatch[1]!;
        const action = appActionMatch[2]!;
        const result = action === "stop" ? await deployer.stop(app) : await deployer.restart(app);
        if (result.ok !== false) {
          const reg = loadRegistry(cfg.registryPath);
          if (reg.apps[app]) {
            reg.apps[app] = {
              ...reg.apps[app],
              status: action === "stop" ? "stopped" : "running",
            };
            saveRegistry(cfg.registryPath, reg);
          }
        }
        res.writeHead(303, { Location: "/" });
        res.end();
        return;
      }

      return sendJson(res, 404, { error: "not_found" });
    } catch (err) {
      if (err instanceof PolicyError) {
        return sendJson(res, err.statusCode, { error: err.message });
      }
      if (err instanceof MetricsRangeError) {
        return sendJson(res, 400, { error: err.message });
      }
      return sendJson(res, 500, { error: err instanceof Error ? err.message : "internal_error" });
    }
  });

  return {
    server,
    db,
    auth,
    turns,
    async close() {
      clearInterval(pruneTimer);
      metrics.stopSampler();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    },
  };
}

function isMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === `file://${path.resolve(entry)}`;
}

if (isMain()) {
  const cfg = loadKernelConfig();
  const app = createKernelApp(cfg);

  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    const force = setTimeout(() => process.exit(1), 15_000);
    force.unref();
    app.close().then(
      () => {
        clearTimeout(force);
        process.exit(0);
      },
      () => process.exit(1),
    );
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  app.server.listen(cfg.port, "0.0.0.0", () => {
    process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), event: "kernel_started", port: cfg.port }) + "\n");
  });
}
