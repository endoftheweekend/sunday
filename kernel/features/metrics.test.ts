import test from "node:test";
import assert from "node:assert/strict";
import { openDatabase } from "../core/db/index.js";
import type { DeployerClient } from "../core/clients/deployer.js";
import type { SentinelClient } from "../core/clients/sentinel.js";
import {
  chooseBucketSec,
  MetricsRangeError,
  MetricsService,
  parseMetricsRange,
} from "./metrics.js";

test("parseMetricsRange validates relative presets and absolute ranges", () => {
  const now = Date.parse("2026-12-20T12:00:00.000Z");

  const r1h = parseMetricsRange(new URLSearchParams("range=1h"), "24h", now);
  assert.equal(r1h.mode, "relative");
  assert.equal(r1h.key, "1h");
  assert.equal(r1h.toMs - r1h.fromMs, 3600_000);

  const abs = parseMetricsRange(
    new URLSearchParams("from=2026-12-20T10:00:00Z&to=2026-12-20T11:30:00Z&range=7d"),
    "1h",
    now,
  );
  assert.equal(abs.mode, "absolute");
  assert.equal(abs.toMs - abs.fromMs, 90 * 60_000);

  assert.throws(() => parseMetricsRange(new URLSearchParams("range=99y"), "1h", now), MetricsRangeError);
  assert.throws(() => parseMetricsRange(new URLSearchParams("from=2026-12-20T10:00:00Z"), "1h", now), MetricsRangeError);
  assert.throws(
    () => parseMetricsRange(new URLSearchParams("from=2026-12-20T12:00:00Z&to=2026-12-20T10:00:00Z"), "1h", now),
    MetricsRangeError,
  );
  assert.throws(
    () => parseMetricsRange(new URLSearchParams("from=2026-10-01T00:00:00Z&to=2026-12-20T00:00:00Z"), "1h", now),
    MetricsRangeError,
  );
});

test("MetricsService records samples, buckets 30d <=240 pts, filters llm_usage, and prunes", async () => {
  const db = openDatabase(":memory:");
  const deployer = {
    async stats() {
      return [
        {
          app: "metrics",
          container: "sunday-app-metrics",
          state: "running",
          status: "Up",
          cpu_percent: 12.5,
          memory_mb: 64.2,
          memory_limit_mb: 256,
          pids: 8,
        },
      ];
    },
  } as unknown as DeployerClient;
  const sentinel = {
    async getOpenRouterKey() {
      return { data: { usage: 1.25, limit_remaining: 8.75 } };
    },
    async getSecretAudit() {
      return [
        {
          event_id: "ev-1",
          ts: "2026-12-20T11:45:00.000Z",
          event: "secret_rotated",
          secret_id: "openrouter_key",
          fingerprint: "sha256:abcdef123456",
          status: "ok",
        },
        {
          event_id: "ev-2",
          ts: "2026-12-18T00:00:00.000Z",
          event: "secret_admin_lockout",
          secret_id: "openrouter_key",
          status: "locked",
        },
      ];
    },
  } as unknown as SentinelClient;

  const svc = new MetricsService({
    db,
    deployer,
    sentinel,
    hostProcDir: "/proc",
    hostRootDir: "/",
    retentionDays: 30,
  });

  const baseMs = Date.parse("2026-12-20T12:00:00.000Z");
  await svc.recordSample(baseMs - 60_000);
  await svc.recordSample(baseMs);

  db.prepare(
    "INSERT INTO llm_usage (app_name, model, prompt_tokens, completion_tokens, cost_usd, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run("alpha", "openai/gpt-4o-mini", 100, 50, 0.01, "2026-12-20 11:30:00");
  db.prepare(
    "INSERT INTO llm_usage (app_name, model, prompt_tokens, completion_tokens, cost_usd, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run("beta", "openai/gpt-4o-mini", 200, 100, 0.02, "2026-12-18 00:00:00");

  const range1h = parseMetricsRange(new URLSearchParams("range=1h"), "1h", baseMs);
  const snap = await svc.collect(range1h);
  const llmUsage = snap.llm_usage as Array<{ app_name: string; cost_usd: number }>;
  assert.equal(llmUsage.length, 1);
  assert.equal(llmUsage[0]!.app_name, "alpha");

  const hist = svc.collectHistory(range1h) as {
    host_series: unknown[];
    container_series: Record<string, unknown[]>;
    llm_series: Array<{ requests: number; cost_usd: number }>;
    openrouter_series: unknown[];
    secret_events: Array<{ event_id: string; secret_id: string }>;
  };
  assert.equal(hist.host_series.length, 2);
  assert.equal(hist.container_series["metrics"]?.length, 2);
  assert.equal(hist.llm_series.length, 1);
  assert.equal(hist.llm_series[0]!.requests, 1);
  assert.equal(hist.openrouter_series.length, 2);
  assert.equal(hist.secret_events.length, 1);
  assert.equal(hist.secret_events[0]!.event_id, "ev-1");
  assert.equal(await svc.syncSecretAuditEvents(), 0);

  const thirtyDaysMs = 30 * 24 * 60 * 60_000;
  const bucket30d = chooseBucketSec(thirtyDaysMs);
  assert.ok(Math.ceil(thirtyDaysMs / 1000 / bucket30d) <= 240);

  db.prepare(
    "INSERT INTO metrics_samples (ts, load_1m, load_5m, load_15m, mem_used_mb, mem_total_mb, disk_used_gb, disk_total_gb) VALUES (?, 0, 0, 0, 0, 0, 0, 0)",
  ).run(baseMs - 40 * 24 * 60 * 60_000);
  const pruned = svc.pruneOldSamples(baseMs);
  assert.equal(pruned, 1);

  db.close();
});
