import type { KernelDB } from "../core/db/index.js";
import type { SentinelClient } from "../core/clients/sentinel.js";
import { verifyAppTokenHash } from "../core/auth/index.js";
import { loadRegistry } from "../core/registry/index.js";

export interface InternalLLMResult {
  status: number;
  body: string;
  contentType: string;
}

export class InternalLLMProxy {
  private readonly rpmHits = new Map<string, number[]>();

  constructor(
    private readonly db: KernelDB,
    private readonly sentinel: SentinelClient,
    private readonly registryPath: string,
  ) {}

  private checkRpm(appName: string, maxRpm: number): boolean {
    const now = Date.now();
    const cutoff = now - 60_000;
    const hits = (this.rpmHits.get(appName) ?? []).filter((t) => t > cutoff);
    if (hits.length >= maxRpm) {
      this.rpmHits.set(appName, hits);
      return false;
    }
    hits.push(now);
    this.rpmHits.set(appName, hits);
    return true;
  }

  private resolveAppByToken(token: string): string | null {
    const rows = this.db
      .prepare("SELECT app_name, token_hash FROM app_tokens WHERE revoked = 0")
      .all() as Array<{ app_name: string; token_hash: string }>;
    for (const row of rows) {
      if (verifyAppTokenHash(token, row.token_hash)) {
        return row.app_name;
      }
    }
    return null;
  }

  async handleChatCompletions(
    authHeader: string | undefined,
    payload: Record<string, unknown>,
  ): Promise<InternalLLMResult> {
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return { status: 401, contentType: "application/json", body: JSON.stringify({ error: "missing_app_token" }) };
    }
    const token = authHeader.slice("Bearer ".length).trim();
    const appName = this.resolveAppByToken(token);
    if (!appName) {
      return { status: 401, contentType: "application/json", body: JSON.stringify({ error: "invalid_app_token" }) };
    }

    const registry = loadRegistry(this.registryPath);
    const entry = registry.apps[appName];
    if (!entry || !entry.llm.enabled) {
      return { status: 403, contentType: "application/json", body: JSON.stringify({ error: "llm_not_enabled" }) };
    }

    const model = typeof payload.model === "string" ? payload.model : "";
    if (!model || !entry.llm.allowed_models.includes(model)) {
      return { status: 403, contentType: "application/json", body: JSON.stringify({ error: "model_not_allowed" }) };
    }

    if (entry.llm.max_rpm > 0 && !this.checkRpm(appName, entry.llm.max_rpm)) {
      return { status: 429, contentType: "application/json", body: JSON.stringify({ error: "app_rate_limited" }) };
    }

    const spendRow = this.db
      .prepare("SELECT COALESCE(SUM(cost_usd), 0) AS total FROM llm_usage WHERE app_name = ? AND created_at >= datetime('now', '-1 day')")
      .get(appName) as { total: number };
    if (entry.llm.daily_budget_usd >= 0 && Number(spendRow.total) >= entry.llm.daily_budget_usd) {
      return { status: 429, contentType: "application/json", body: JSON.stringify({ error: "daily_budget_exceeded" }) };
    }

    const upstream = await this.sentinel.chatCompletions(payload, undefined, `subapp:${appName}`);
    const body = await upstream.text();
    const contentType = upstream.headers.get("content-type") ?? "application/json";

    if (upstream.ok) {
      try {
        const parsed = JSON.parse(body) as {
          usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
        };
        const pt = Number(parsed.usage?.prompt_tokens ?? 0);
        const ct = Number(parsed.usage?.completion_tokens ?? 0);
        const cost = Number(parsed.usage?.cost ?? 0);
        this.db
          .prepare("INSERT INTO llm_usage (app_name, model, prompt_tokens, completion_tokens, cost_usd) VALUES (?, ?, ?, ?, ?)")
          .run(appName, model, pt, ct, cost);
      } catch { /* streaming or non-JSON body */ }
    }

    return { status: upstream.status, contentType, body };
  }
}
