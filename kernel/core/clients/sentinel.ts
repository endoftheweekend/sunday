export interface SentinelClientOptions {
  baseUrl: string;
  token: string;
}

export class SentinelClient {
  private readonly baseUrl: string;
  private readonly token: string;

  constructor(opts: SentinelClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.token = opts.token;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      "X-Sentinel-Token": this.token,
      ...extra,
    };
  }

  async chatCompletions(
    body: Record<string, unknown>,
    signal?: AbortSignal,
    approvalId?: string,
  ): Promise<Response> {
    const extra: Record<string, string> = { "Content-Type": "application/json" };
    if (approvalId) extra["X-Approval-Id"] = approvalId;
    return fetch(`${this.baseUrl}/v1/openrouter/chat/completions`, {
      method: "POST",
      headers: this.headers(extra),
      body: JSON.stringify(body),
      signal,
    });
  }

  async listModels(signal?: AbortSignal): Promise<unknown> {
    const res = await fetch(`${this.baseUrl}/v1/openrouter/models`, {
      method: "GET",
      headers: this.headers(),
      signal,
    });
    if (!res.ok) throw new Error(`sentinel models failed: ${res.status}`);
    return res.json();
  }

  async getOpenRouterKey(signal?: AbortSignal): Promise<unknown> {
    const res = await fetch(`${this.baseUrl}/v1/openrouter/key`, {
      method: "GET",
      headers: this.headers(),
      signal,
    });
    if (!res.ok) throw new Error(`sentinel key failed: ${res.status}`);
    return res.json();
  }

  async createAppRepo(
    input: { name: string; description?: string; private?: boolean },
    approvalId: string,
  ): Promise<unknown> {
    const res = await fetch(`${this.baseUrl}/v1/github/create-app-repo`, {
      method: "POST",
      headers: this.headers({ "Content-Type": "application/json", "X-Approval-Id": approvalId }),
      body: JSON.stringify(input),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`sentinel create-app-repo failed (${res.status}): ${text}`);
    return text ? JSON.parse(text) : {};
  }

  async createPullRequest(
    owner: string,
    repo: string,
    input: { title: string; body: string; head: string; base: string },
    approvalId: string,
  ): Promise<unknown> {
    const res = await fetch(`${this.baseUrl}/v1/github/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`, {
      method: "POST",
      headers: this.headers({ "Content-Type": "application/json", "X-Approval-Id": approvalId }),
      body: JSON.stringify(input),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`sentinel create PR failed (${res.status}): ${text}`);
    return text ? JSON.parse(text) : {};
  }
}
