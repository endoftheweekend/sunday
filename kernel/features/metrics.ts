import fs from "node:fs";
import type { KernelDB } from "../core/db/index.js";
import type { DeployerClient } from "../core/clients/deployer.js";
import type { SentinelClient } from "../core/clients/sentinel.js";

export interface MetricsOptions {
  db: KernelDB;
  deployer: DeployerClient;
  sentinel: SentinelClient;
  hostProcDir: string;
  hostRootDir: string;
}

interface HostMetrics {
  loadavg: number[];
  memory_total_mb: number;
  memory_used_mb: number;
  memory_percent: number;
  disk_total_gb: number;
  disk_used_gb: number;
  disk_percent: number;
  uptime_sec: number;
}

function readHostMetrics(procDir: string, rootDir: string): HostMetrics {
  let loadavg = [0, 0, 0];
  let uptimeSec = 0;
  let memTotalKb = 0;
  let memAvailKb = 0;
  try {
    const la = fs.readFileSync(`${procDir}/loadavg`, "utf8").trim().split(/\s+/);
    loadavg = [Number(la[0] ?? 0), Number(la[1] ?? 0), Number(la[2] ?? 0)];
  } catch { /* macOS / non-linux fallback */ }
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

export class MetricsService {
  private keyCache: { value: unknown; expiresAt: number } | null = null;

  constructor(private readonly opts: MetricsOptions) {}

  async collect(): Promise<Record<string, unknown>> {
    const host = readHostMetrics(this.opts.hostProcDir, this.opts.hostRootDir);

    let containers: unknown[] = [];
    let deployerError: string | null = null;
    try {
      containers = await this.opts.deployer.stats();
    } catch (err) {
      deployerError = err instanceof Error ? err.message : String(err);
    }

    let openrouterKey: unknown = null;
    let openrouterError: string | null = null;
    if (this.keyCache && this.keyCache.expiresAt > Date.now()) {
      openrouterKey = this.keyCache.value;
    } else {
      try {
        openrouterKey = await this.opts.sentinel.getOpenRouterKey();
        this.keyCache = { value: openrouterKey, expiresAt: Date.now() + 60_000 };
      } catch (err) {
        openrouterError = err instanceof Error ? err.message : String(err);
      }
    }

    const llmUsage = this.opts.db
      .prepare(`
        SELECT app_name,
               COUNT(*) AS requests,
               SUM(prompt_tokens) AS prompt_tokens,
               SUM(completion_tokens) AS completion_tokens,
               ROUND(SUM(cost_usd), 6) AS cost_usd
        FROM llm_usage
        WHERE created_at >= datetime('now', '-1 day')
        GROUP BY app_name
        ORDER BY cost_usd DESC
      `)
      .all();

    return {
      ts: new Date().toISOString(),
      host,
      containers,
      deployer_error: deployerError,
      openrouter: openrouterKey,
      openrouter_error: openrouterError,
      llm_usage_24h: llmUsage,
    };
  }
}
