import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface AppConfig {
  port: number;
  basePath: string;
  storageDir: string;
  appName: string;
}

export function normalizeBasePath(raw: string | undefined): string {
  if (!raw || raw === "/") return "";
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (trimmed === "") return "";
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

/**
 * Prefix any app-local path with BASE_PATH so strip-prefix Nginx routing
 * (/apps/<name>/...) and local standalone dev (BASE_PATH="") both work.
 */
export function url(targetPath: string, basePath = normalizeBasePath(process.env.BASE_PATH)): string {
  const cleanPath = targetPath.startsWith("/") ? targetPath : `/${targetPath}`;
  return `${basePath}${cleanPath}`;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export interface StorageHandle {
  db: DatabaseSync;
  close(): void;
}

export function openStorage(storageDir: string): StorageHandle {
  fs.mkdirSync(storageDir, { recursive: true });
  const dbPath = path.join(storageDir, "app.sqlite");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  return {
    db,
    close() {
      db.close();
    },
  };
}

export function renderIndexHtml(cfg: AppConfig, noteCount: number): string {
  const base = cfg.basePath;
  const title = escapeHtml(cfg.appName);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <link rel="icon" href="${escapeHtml(url("/healthz", base))}">
  <style>
    :root { color-scheme: dark light; font-family: system-ui, -apple-system, sans-serif; }
    body { max-width: 720px; margin: 2rem auto; padding: 0 1rem; line-height: 1.5; }
    a { color: #2563eb; }
    .card { border: 1px solid #cbd5e1; border-radius: 10px; padding: 1.25rem; }
  </style>
</head>
<body>
  <main class="card">
    <h1>${title}</h1>
    <p>Running under base path <code>${escapeHtml(base || "/")}</code>.</p>
    <p>Stored items: <strong id="count">${noteCount}</strong></p>
    <p>
      <a href="${escapeHtml(url("/api/status", base))}">Status JSON</a>
      &middot;
      <a href="${escapeHtml(url("/healthz", base))}">Healthz</a>
    </p>
  </main>
  <script>
    const BASE_PATH = ${JSON.stringify(base)};
    const appUrl = (p) => BASE_PATH + (p.startsWith("/") ? p : "/" + p);
    fetch(appUrl("/api/status")).catch(() => {});
  </script>
</body>
</html>`;
}

export function createAppServer(cfg: AppConfig, storage: StorageHandle): http.Server {
  return http.createServer((req, res) => {
    const method = req.method ?? "GET";
    const parsed = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = parsed.pathname;

    if (method === "GET" && pathname === "/healthz") {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: true, app: cfg.appName }));
      return;
    }

    if (method === "GET" && pathname === "/api/status") {
      const row = storage.db.prepare("SELECT COUNT(*) AS count FROM kv").get() as { count: number };
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({
        ok: true,
        app: cfg.appName,
        base_path: cfg.basePath,
        items: Number(row.count),
        home_url: url("/", cfg.basePath),
      }));
      return;
    }

    if (method === "GET" && (pathname === "/" || pathname === "")) {
      const row = storage.db.prepare("SELECT COUNT(*) AS count FROM kv").get() as { count: number };
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(renderIndexHtml(cfg, Number(row.count)));
      return;
    }

    res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "not_found" }));
  });
}

export function loadConfig(): AppConfig {
  return {
    port: Number(process.env.PORT ?? "8080"),
    basePath: normalizeBasePath(process.env.BASE_PATH),
    storageDir: process.env.STORAGE_DIR ?? "/storage",
    appName: process.env.APP_NAME ?? "sunday-app-template-ts",
  };
}

function isMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === `file://${path.resolve(entry)}`;
}

if (isMain()) {
  const cfg = loadConfig();
  const storage = openStorage(cfg.storageDir);
  const server = createAppServer(cfg, storage);

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), event: "shutdown", signal }) + "\n");
    const forceTimer = setTimeout(() => {
      try { storage.close(); } catch { /* ignore */ }
      process.exit(1);
    }, 10_000);
    forceTimer.unref();

    server.close((err) => {
      clearTimeout(forceTimer);
      try { storage.close(); } catch { /* ignore */ }
      process.exit(err ? 1 : 0);
    });
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  server.listen(cfg.port, "0.0.0.0", () => {
    process.stdout.write(JSON.stringify({
      ts: new Date().toISOString(),
      event: "started",
      app: cfg.appName,
      port: cfg.port,
      base_path: cfg.basePath,
    }) + "\n");
  });
}
