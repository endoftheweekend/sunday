import fs from "node:fs";
import type { KernelDB } from "../core/db/index.js";
import type { ContainerStats, DeployerClient } from "../core/clients/deployer.js";
import type { SentinelClient } from "../core/clients/sentinel.js";

export interface MetricsOptions {
  db: KernelDB;
  deployer: DeployerClient;
  sentinel: SentinelClient;
  hostProcDir: string;
  hostRootDir: string;
  retentionDays?: number;
}

export interface HostMetrics {
  loadavg: number[];
  memory_total_mb: number;
  memory_used_mb: number;
  memory_percent: number;
  disk_total_gb: number;
  disk_used_gb: number;
  disk_percent: number;
  uptime_sec: number;
}

export type RelativeRangeKey = "15m" | "1h" | "6h" | "24h" | "7d" | "30d";

export interface MetricsRange {
  mode: "relative" | "absolute";
  key?: RelativeRangeKey;
  fromMs: number;
  toMs: number;
}

export class MetricsRangeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MetricsRangeError";
  }
}

const RELATIVE_WINDOWS_MS: Record<RelativeRangeKey, number> = {
  "15m": 15 * 60_000,
  "1h": 60 * 60_000,
  "6h": 6 * 60 * 60_000,
  "24h": 24 * 60 * 60_000,
  "7d": 7 * 24 * 60 * 60_000,
  "30d": 30 * 24 * 60 * 60_000,
};

const MAX_WINDOW_MS = 30 * 24 * 60 * 60_000;
const MAX_POINTS = 240;

export function parseMetricsRange(
  params: URLSearchParams,
  defaultKey: RelativeRangeKey = "1h",
  nowMs = Date.now(),
): MetricsRange {
  const fromParam = params.get("from");
  const toParam = params.get("to");

  if (fromParam !== null || toParam !== null) {
    if (!fromParam || !toParam) {
      throw new MetricsRangeError("both_from_and_to_required");
    }
    const fromMs = Date.parse(fromParam);
    const toMs = Date.parse(toParam);
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) {
      throw new MetricsRangeError("invalid_timestamp");
    }
    if (fromMs >= toMs) {
      throw new MetricsRangeError("from_must_be_before_to");
    }
    if (toMs - fromMs > MAX_WINDOW_MS) {
      throw new MetricsRangeError("range_exceeds_30d");
    }
    return { mode: "absolute", fromMs, toMs };
  }

  const rawKey = params.get("range") ?? defaultKey;
  if (!(rawKey in RELATIVE_WINDOWS_MS)) {
    throw new MetricsRangeError("invalid_range");
  }
  const key = rawKey as RelativeRangeKey;
  return { mode: "relative", key, fromMs: nowMs - RELATIVE_WINDOWS_MS[key], toMs: nowMs };
}

export function chooseBucketSec(windowMs: number): number {
  const windowSec = Math.max(1, Math.ceil(windowMs / 1000));
  const target = Math.ceil(windowSec / MAX_POINTS);
  const steps = [30, 60, 120, 300, 360, 600, 900, 1800, 2700, 3600, 7200, 10_800, 21_600];
  for (const s of steps) {
    if (s >= target) return s;
  }
  return target;
}

// SQLite datetime('now') stores UTC as 'YYYY-MM-DD HH:MM:SS' without 'T' or 'Z'.
function toSqliteUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

function readHostMetrics(procDir: string, rootDir: string): HostMetrics {
  let loadavg = [0, 0, 0];
  let uptimeSec = 0;
  let memTotalKb = 0;
  let memAvailKb = 0;
  try {
    const la = fs.readFileSync(`${procDir}/loadavg`, "utf8").trim().split(/\s+/);
    loadavg = [Number(la[0] ?? 0), Number(la[1] ?? 0), Number(la[2] ?? 0)];
  } catch { /* non-linux fallback */ }
  try {
    uptimeSec = Number(fs.readFileSync(`${procDir}/uptime`, "utf8").trim().split(/\s+/)[0] ?? 0);
  } catch { /* ignore */ }
  try {
    const meminfo = fs.readFileSync(`${procDir}/meminfo`, "utf8");
    const total = /MemTotal:\s+(\d+)/.exec(meminfo);
    const avail = /MemAvailable:\s+(\d+)/.exec(meminfo);
    if (total) memTotalKb = Number(total[1]);
    if (avail) memAvailKb = Number(avail[1]);
  } catch { /* ignore */ }

  let diskTotalGb = 0;
  let diskUsedGb = 0;
  try {
    const st = fs.statfsSync(rootDir);
    const totalBytes = st.blocks * st.bsize;
    const freeBytes = st.bfree * st.bsize;
    diskTotalGb = totalBytes / 1024 ** 3;
    diskUsedGb = (totalBytes - freeBytes) / 1024 ** 3;
  } catch { /* ignore */ }

  const memTotalMb = memTotalKb / 1024;
  const memUsedMb = Math.max(0, memTotalKb - memAvailKb) / 1024;
  return {
    loadavg,
    memory_total_mb: Number(memTotalMb.toFixed(1)),
    memory_used_mb: Number(memUsedMb.toFixed(1)),
    memory_percent: memTotalMb > 0 ? Number(((memUsedMb / memTotalMb) * 100).toFixed(1)) : 0,
    disk_total_gb: Number(diskTotalGb.toFixed(1)),
    disk_used_gb: Number(diskUsedGb.toFixed(1)),
    disk_percent: diskTotalGb > 0 ? Number(((diskUsedGb / diskTotalGb) * 100).toFixed(1)) : 0,
    uptime_sec: Math.round(uptimeSec),
  };
}

function extractOpenRouterNumbers(payload: unknown): { usageUsd: number | null; remainingUsd: number | null } {
  const data = (payload as { data?: { usage?: unknown; limit_remaining?: unknown } } | null)?.data;
  if (!data || typeof data !== "object") return { usageUsd: null, remainingUsd: null };
  const usage = typeof data.usage === "number" && Number.isFinite(data.usage) ? data.usage : null;
  const remaining =
    typeof data.limit_remaining === "number" && Number.isFinite(data.limit_remaining)
      ? data.limit_remaining
      : null;
  return { usageUsd: usage, remainingUsd: remaining };
}

export class MetricsService {
  private keyCache: { value: unknown; expiresAt: number } | null = null;
  private samplerTimer: NodeJS.Timeout | null = null;
  private sampling = false;

  constructor(private readonly opts: MetricsOptions) {}

  private async getOpenRouterKey(): Promise<{ value: unknown; error: string | null }> {
    if (this.keyCache && this.keyCache.expiresAt > Date.now()) {
      return { value: this.keyCache.value, error: null };
    }
    try {
      const value = await this.opts.sentinel.getOpenRouterKey();
      this.keyCache = { value, expiresAt: Date.now() + 60_000 };
      return { value, error: null };
    } catch (err) {
      return { value: null, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private queryLlmUsage(fromMs: number, toMs: number) {
    return this.opts.db
      .prepare(`
        SELECT app_name,
               COUNT(*) AS requests,
               COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
               COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
               ROUND(COALESCE(SUM(cost_usd), 0), 6) AS cost_usd
        FROM llm_usage
        WHERE created_at >= ? AND created_at <= ?
        GROUP BY app_name
        ORDER BY cost_usd DESC
      `)
      .all(toSqliteUtc(fromMs), toSqliteUtc(toMs));
  }

  async recordSample(nowMs = Date.now()): Promise<void> {
    if (this.sampling) return;
    this.sampling = true;
    try {
      const host = readHostMetrics(this.opts.hostProcDir, this.opts.hostRootDir);
      let containers: ContainerStats[] = [];
      try {
        containers = await this.opts.deployer.stats();
      } catch { /* deployer optional during sample */ }

      const orRes = await this.getOpenRouterKey();
      const orNums = extractOpenRouterNumbers(orRes.value);

      this.opts.db
        .prepare(`
          INSERT INTO metrics_samples (
            ts, load_1m, load_5m, load_15m,
            mem_used_mb, mem_total_mb, disk_used_gb, disk_total_gb,
            openrouter_usage_usd, openrouter_limit_remaining_usd
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          nowMs,
          host.loadavg[0] ?? 0,
          host.loadavg[1] ?? 0,
          host.loadavg[2] ?? 0,
          host.memory_used_mb,
          host.memory_total_mb,
          host.disk_used_gb,
          host.disk_total_gb,
          orNums.usageUsd,
          orNums.remainingUsd,
        );

      if (containers.length > 0) {
        const ins = this.opts.db.prepare(`
          INSERT INTO container_metrics_samples (
            ts, app_name, container_name, state,
            cpu_percent, memory_mb, memory_limit_mb, pids
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const c of containers) {
          ins.run(
            nowMs,
            c.app,
            c.container,
            c.state,
            c.cpu_percent,
            c.memory_mb,
            c.memory_limit_mb,
            c.pids,
          );
        }
      }

      await this.syncSecretAuditEvents();
    } finally {
      this.sampling = false;
    }
  }

  async syncSecretAuditEvents(): Promise<number> {
    if (typeof this.opts.sentinel.getSecretAudit !== "function") return 0;
    try {
      const last = this.opts.db
        .prepare("SELECT event_id FROM secret_audit_events ORDER BY ts DESC LIMIT 1")
        .get() as { event_id: string } | undefined;
      let events = await this.opts.sentinel.getSecretAudit({ sinceId: last?.event_id, limit: 200 });
      if (last && events.length === 0) {
        events = await this.opts.sentinel.getSecretAudit({ limit: 200 });
      }
      if (events.length === 0) return 0;
      const ins = this.opts.db.prepare(`
        INSERT OR IGNORE INTO secret_audit_events (event_id, ts, event, secret_id, fingerprint, status)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      let inserted = 0;
      for (const ev of events) {
        const ms = Date.parse(ev.ts);
        if (!ev.event_id || !Number.isFinite(ms)) continue;
        const r = ins.run(ev.event_id, ms, ev.event, ev.secret_id ?? null, ev.fingerprint ?? null, ev.status ?? "");
        inserted += Number(r.changes);
      }
      return inserted;
    } catch {
      return 0;
    }
  }

  startSampler(intervalMs = 30_000): void {
    if (this.samplerTimer) return;
    void this.recordSample();
    this.samplerTimer = setInterval(() => {
      void this.recordSample();
    }, intervalMs);
    this.samplerTimer.unref();
  }

  stopSampler(): void {
    if (!this.samplerTimer) return;
    clearInterval(this.samplerTimer);
    this.samplerTimer = null;
  }

  pruneOldSamples(nowMs = Date.now()): number {
    const days = this.opts.retentionDays ?? 30;
    const cutoff = nowMs - days * 24 * 60 * 60_000;
    const h = this.opts.db.prepare("DELETE FROM metrics_samples WHERE ts < ?").run(cutoff);
    const c = this.opts.db.prepare("DELETE FROM container_metrics_samples WHERE ts < ?").run(cutoff);
    return Number(h.changes) + Number(c.changes);
  }

  async collect(range?: MetricsRange): Promise<Record<string, unknown>> {
    const nowMs = Date.now();
    const activeRange: MetricsRange = range ?? {
      mode: "relative",
      key: "24h",
      fromMs: nowMs - RELATIVE_WINDOWS_MS["24h"],
      toMs: nowMs,
    };

    const host = readHostMetrics(this.opts.hostProcDir, this.opts.hostRootDir);

    let containers: ContainerStats[] = [];
    let deployerError: string | null = null;
    try {
      containers = await this.opts.deployer.stats();
    } catch (err) {
      deployerError = err instanceof Error ? err.message : String(err);
    }

    const orRes = await this.getOpenRouterKey();
    const llmUsage = this.queryLlmUsage(activeRange.fromMs, activeRange.toMs);
    const llmUsage24h =
      activeRange.mode === "relative" && activeRange.key === "24h"
        ? llmUsage
        : this.queryLlmUsage(nowMs - RELATIVE_WINDOWS_MS["24h"], nowMs);

    return {
      ts: new Date(nowMs).toISOString(),
      range: {
        mode: activeRange.mode,
        ...(activeRange.key ? { key: activeRange.key } : {}),
        from: new Date(activeRange.fromMs).toISOString(),
        to: new Date(activeRange.toMs).toISOString(),
      },
      host,
      containers,
      deployer_error: deployerError,
      openrouter: orRes.value,
      openrouter_error: orRes.error,
      llm_usage: llmUsage,
      llm_usage_24h: llmUsage24h,
    };
  }

  collectHistory(range: MetricsRange): Record<string, unknown> {
    const bucketSec = chooseBucketSec(range.toMs - range.fromMs);
    const bucketMs = bucketSec * 1000;

    const hostRows = this.opts.db
      .prepare(`
        SELECT (CAST(ts / ? AS INTEGER) * ?) AS bucket_ts,
               ROUND(AVG(load_1m), 3) AS load_1m,
               ROUND(AVG(load_5m), 3) AS load_5m,
               ROUND(AVG(load_15m), 3) AS load_15m,
               ROUND(AVG(mem_used_mb), 1) AS mem_used_mb,
               ROUND(MAX(mem_total_mb), 1) AS mem_total_mb,
               ROUND(AVG(disk_used_gb), 2) AS disk_used_gb,
               ROUND(MAX(disk_total_gb), 2) AS disk_total_gb,
               AVG(openrouter_usage_usd) AS openrouter_usage_usd,
               AVG(openrouter_limit_remaining_usd) AS openrouter_limit_remaining_usd
        FROM metrics_samples
        WHERE ts >= ? AND ts <= ?
        GROUP BY bucket_ts
        ORDER BY bucket_ts ASC
      `)
      .all(bucketMs, bucketMs, range.fromMs, range.toMs) as Array<Record<string, number | null>>;

    const hostSeries = hostRows.map((r) => ({
      ts: Number(r.bucket_ts),
      load_1m: Number(r.load_1m ?? 0),
      load_5m: Number(r.load_5m ?? 0),
      load_15m: Number(r.load_15m ?? 0),
      mem_used_mb: Number(r.mem_used_mb ?? 0),
      mem_total_mb: Number(r.mem_total_mb ?? 0),
      disk_used_gb: Number(r.disk_used_gb ?? 0),
      disk_total_gb: Number(r.disk_total_gb ?? 0),
    }));

    const openrouterSeries = hostRows
      .filter((r) => r.openrouter_usage_usd !== null || r.openrouter_limit_remaining_usd !== null)
      .map((r) => ({
        ts: Number(r.bucket_ts),
        usage_usd: r.openrouter_usage_usd === null ? null : Number(Number(r.openrouter_usage_usd).toFixed(6)),
        limit_remaining_usd:
          r.openrouter_limit_remaining_usd === null
            ? null
            : Number(Number(r.openrouter_limit_remaining_usd).toFixed(6)),
      }));

    const containerRows = this.opts.db
      .prepare(`
        SELECT app_name,
               (CAST(ts / ? AS INTEGER) * ?) AS bucket_ts,
               ROUND(AVG(cpu_percent), 2) AS cpu_percent,
               ROUND(AVG(memory_mb), 2) AS memory_mb,
               ROUND(MAX(memory_limit_mb), 2) AS memory_limit_mb,
               ROUND(AVG(pids), 0) AS pids
        FROM container_metrics_samples
        WHERE ts >= ? AND ts <= ?
        GROUP BY app_name, bucket_ts
        ORDER BY app_name ASC, bucket_ts ASC
      `)
      .all(bucketMs, bucketMs, range.fromMs, range.toMs) as Array<Record<string, number | string>>;

    const containerSeries: Record<string, Array<Record<string, number>>> = {};
    for (const r of containerRows) {
      const app = String(r.app_name);
      const list = containerSeries[app] ?? [];
      list.push({
        ts: Number(r.bucket_ts),
        cpu_percent: Number(r.cpu_percent ?? 0),
        memory_mb: Number(r.memory_mb ?? 0),
        memory_limit_mb: Number(r.memory_limit_mb ?? 0),
        pids: Number(r.pids ?? 0),
      });
      containerSeries[app] = list;
    }

    const llmRows = this.opts.db
      .prepare(`
        SELECT (CAST((unixepoch(created_at) * 1000) / ? AS INTEGER) * ?) AS bucket_ts,
               COUNT(*) AS requests,
               COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
               COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
               ROUND(COALESCE(SUM(cost_usd), 0), 6) AS cost_usd
        FROM llm_usage
        WHERE created_at >= ? AND created_at <= ?
        GROUP BY bucket_ts
        ORDER BY bucket_ts ASC
      `)
      .all(bucketMs, bucketMs, toSqliteUtc(range.fromMs), toSqliteUtc(range.toMs)) as Array<Record<string, number>>;

    const llmSeries = llmRows.map((r) => ({
      ts: Number(r.bucket_ts),
      requests: Number(r.requests ?? 0),
      prompt_tokens: Number(r.prompt_tokens ?? 0),
      completion_tokens: Number(r.completion_tokens ?? 0),
      cost_usd: Number(r.cost_usd ?? 0),
    }));

    const firstRow = this.opts.db
      .prepare("SELECT MIN(ts) AS first_ts FROM metrics_samples")
      .get() as { first_ts: number | null };

    const secretEventRows = this.opts.db
      .prepare(`
        SELECT event_id, ts, event, secret_id, fingerprint, status
        FROM secret_audit_events
        WHERE ts >= ? AND ts <= ?
        ORDER BY ts DESC
        LIMIT 200
      `)
      .all(range.fromMs, range.toMs) as Array<{
        event_id: string;
        ts: number;
        event: string;
        secret_id: string | null;
        fingerprint: string | null;
        status: string;
      }>;

    const secretEvents = secretEventRows.map((r) => ({
      event_id: r.event_id,
      ts: Number(r.ts),
      event: r.event,
      secret_id: r.secret_id ?? "",
      fingerprint: r.fingerprint ?? "",
      status: r.status,
    }));

    return {
      range: {
        mode: range.mode,
        ...(range.key ? { key: range.key } : {}),
        from: new Date(range.fromMs).toISOString(),
        to: new Date(range.toMs).toISOString(),
      },
      bucket_sec: bucketSec,
      collecting_since: firstRow.first_ts ? new Date(Number(firstRow.first_ts)).toISOString() : null,
      host_series: hostSeries,
      container_series: containerSeries,
      llm_series: llmSeries,
      openrouter_series: openrouterSeries,
      secret_events: secretEvents,
    };
  }
}
