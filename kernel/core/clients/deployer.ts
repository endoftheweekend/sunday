export interface DeployRequest {
  commit_sha: string;
  workspace_rel_path: string;
  llm_enabled: boolean;
  llm_token?: string;
  approval_id?: string;
  memory_mb?: number;
  cpus?: number;
}

export interface ContainerStats {
  app: string;
  container: string;
  state: string;
  status: string;
  cpu_percent: number;
  memory_mb: number;
  memory_limit_mb: number;
  pids: number;
}

export class DeployerClient {
  private readonly baseUrl: string;
  private readonly token: string;

  constructor(opts: { baseUrl: string; token: string }) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.token = opts.token;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return { "X-Deployer-Token": this.token, ...extra };
  }

  async deploy(app: string, req: DeployRequest): Promise<{ ok: boolean; image?: string; route?: string; error?: string; logs?: string }> {
    const res = await fetch(`${this.baseUrl}/v1/apps/${encodeURIComponent(app)}/deploy`, {
      method: "POST",
      headers: this.headers({ "Content-Type": "application/json" }),
      body: JSON.stringify(req),
    });
    return (await res.json()) as { ok: boolean; image?: string; route?: string; error?: string; logs?: string };
  }

  async stop(app: string): Promise<{ ok: boolean; status?: string; error?: string }> {
    const res = await fetch(`${this.baseUrl}/v1/apps/${encodeURIComponent(app)}/stop`, {
      method: "POST",
      headers: this.headers(),
    });
    return (await res.json()) as { ok: boolean; status?: string; error?: string };
  }

  async restart(app: string): Promise<{ ok: boolean; status?: string; error?: string }> {
    const res = await fetch(`${this.baseUrl}/v1/apps/${encodeURIComponent(app)}/restart`, {
      method: "POST",
      headers: this.headers(),
    });
    return (await res.json()) as { ok: boolean; status?: string; error?: string };
  }

  async logs(app: string, tail = 200): Promise<{ ok: boolean; logs?: string; error?: string }> {
    const res = await fetch(`${this.baseUrl}/v1/apps/${encodeURIComponent(app)}/logs?tail=${tail}`, {
      method: "GET",
      headers: this.headers(),
    });
    return (await res.json()) as { ok: boolean; logs?: string; error?: string };
  }

  async stats(): Promise<ContainerStats[]> {
    const res = await fetch(`${this.baseUrl}/v1/stats`, {
      method: "GET",
      headers: this.headers(),
    });
    if (!res.ok) throw new Error(`deployer stats failed: ${res.status}`);
    const data = (await res.json()) as { containers?: ContainerStats[] };
    return data.containers ?? [];
  }
}
