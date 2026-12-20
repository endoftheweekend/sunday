import fs from "node:fs";
import path from "node:path";

export interface AppRegistryEntry {
  name: string;
  title: string;
  repo_url: string;
  visibility: "public" | "private";
  commit_sha: string;
  route: string;
  status: "running" | "stopped" | "error";
  resources: { memory_mb: number; cpus: number };
  llm: {
    enabled: boolean;
    allowed_models: string[];
    max_rpm: number;
    daily_budget_usd: number;
  };
}

export interface AppRegistry {
  apps: Record<string, AppRegistryEntry>;
}

export function loadRegistry(registryPath: string): AppRegistry {
  try {
    const raw = fs.readFileSync(registryPath, "utf8");
    const parsed = JSON.parse(raw) as AppRegistry;
    return { apps: parsed.apps ?? {} };
  } catch {
    return { apps: {} };
  }
}

export function saveRegistry(registryPath: string, registry: AppRegistry): void {
  fs.mkdirSync(path.dirname(registryPath), { recursive: true });
  const tmp = `${registryPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(registry, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, registryPath);
}
