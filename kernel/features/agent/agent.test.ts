import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDatabase } from "../../core/db/index.js";
import { PolicyError } from "../../core/policy/index.js";
import type { SentinelClient } from "../../core/clients/sentinel.js";
import type { DeployerClient } from "../../core/clients/deployer.js";
import {
  assembleContext,
  buildApprovalGraph,
  callModelStreaming,
  createApprovalRecord,
  executeApprovedProposal,
  recordChatUsage,
  resumeApprovalGraph,
  searchHistoryFts,
  triageDocs,
} from "./graph.js";
import {
  gitCheckoutBranch,
  gitCommitSafe,
  listSandboxFiles,
  readSandboxFile,
  searchSandboxCode,
} from "./sandbox.js";
import { execFileSync } from "node:child_process";

test("triageDocs reads only first 2 lines and FTS5 searchHistory recalls messages", () => {
  const docsDir = fs.mkdtempSync(path.join(os.tmpdir(), "sunday-docs-"));
  const db = openDatabase(":memory:");
  try {
    fs.writeFileSync(path.join(docsDir, "a.md"), "# Title A\nPurpose: First doc.\nSecret body line 3\n");
    const triaged = triageDocs(docsDir);
    assert.equal(triaged.length, 1);
    assert.equal(triaged[0]!.header, "# Title A\nPurpose: First doc.");
    assert.doesNotMatch(triaged[0]!.header, /Secret body/);

    db.prepare("INSERT INTO sessions (id, title) VALUES ('s1', 'Hist')").run();
    db.prepare("INSERT INTO messages (id, session_id, seq, role, content) VALUES ('m1', 's1', 1, 'user', 'deploying sunday-app-metrics tomorrow')").run();
    const hits = searchHistoryFts(db, "s1", "metrics");
    assert.equal(hits.length, 1);
    assert.match(hits[0]!.content, /sunday-app-metrics/);
  } finally {
    db.close();
    fs.rmSync(docsDir, { recursive: true, force: true });
  }
});

test("LangGraph approval interrupt executes side effects once and rejects tampered diffs", async () => {
  const db = openDatabase(":memory:");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sunday-graph-"));
  const regPath = path.join(tmpDir, "registry.json");
  const appsDir = path.join(tmpDir, "apps");
  fs.mkdirSync(path.join(appsDir, "metrics"), { recursive: true });
  fs.writeFileSync(path.join(appsDir, "metrics", "main.go"), "package main\n");

  let repoCalls = 0;
  let deployCalls = 0;
  const sentinel = {
    async createAppRepo() {
      repoCalls++;
      return { ok: true };
    },
  } as unknown as SentinelClient;
  const deployer = {
    async deploy() {
      deployCalls++;
      return { ok: true, route: "/apps/metrics/" };
    },
  } as unknown as DeployerClient;

  const deps = {
    db,
    sentinel,
    deployer,
    docsDir: tmpDir,
    appsWorkspaceDir: appsDir,
    stagingDir: tmpDir,
    registryPath: regPath,
    githubOrg: "acme-sunday-apps",
  };

  try {
    db.prepare("INSERT INTO sessions (id, title) VALUES ('s1', 'Build')").run();
    db.prepare("INSERT INTO turns (id, session_id, status, model) VALUES ('t1', 's1', 'running', 'openrouter/auto')").run();

    const proposal = createApprovalRecord(db, "s1", "t1", {
      actionType: "create_and_deploy_app",
      target: "metrics",
      summary: "Create sunday-app-metrics",
      diffText: "package main\n",
      payload: {
        app: "metrics",
        commit_sha: "a1b2c3d",
        workspace_app: "metrics",
        workspace_file: "main.go",
      },
    });

    const compiled = buildApprovalGraph(deps);
    const out = await resumeApprovalGraph(compiled, "thread-1", proposal, true);
    assert.equal(out.status, "executed");
    assert.equal(repoCalls, 1);
    assert.equal(deployCalls, 1);

    fs.writeFileSync(path.join(appsDir, "metrics", "main.go"), "package main // TAMPERED\n");
    await assert.rejects(
      () => executeApprovedProposal(deps, proposal),
      (err: unknown) => err instanceof PolicyError && err.statusCode === 409,
    );
    assert.equal(repoCalls, 1);
    assert.equal(deployCalls, 1);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("callModelStreaming separates parallel tool calls by index and parses usage", async () => {
  const sseBody = [
    `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"triage_","arguments":"{"}}]}}]}`,
    `data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"c2","function":{"name":"list_","arguments":"{"}}]}}]}`,
    `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"docs","arguments":"}"}}]}}]}`,
    `data: {"choices":[{"delta":{"tool_calls":[{"index":1,"function":{"name":"apps","arguments":"}"}}]}}]}`,
    `data: {"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":30,"cost":0.05}}`,
    `data: [DONE]`,
  ].join("\n\n") + "\n\n";

  const fakeSentinel = {
    async chatCompletions(body: Record<string, unknown>) {
      assert.equal(body.max_tokens, 4096);
      assert.deepEqual(body.stream_options, { include_usage: true });
      return new Response(sseBody, { status: 200, headers: { "content-type": "text/event-stream" } });
    },
  } as unknown as SentinelClient;

  const out = await callModelStreaming(
    fakeSentinel,
    "nvidia/test:free",
    [{ role: "user", content: "hi" }],
    new AbortController().signal,
    () => {},
    4096,
  );
  assert.equal(out.toolCalls.length, 2);
  assert.equal(out.toolCalls[0]!.name, "triage_docs");
  assert.equal(out.toolCalls[1]!.name, "list_apps");
  assert.equal(out.usage.promptTokens, 120);
  assert.equal(out.usage.completionTokens, 30);

  const db = openDatabase(":memory:");
  recordChatUsage(db, "nvidia/test:free", out.usage);
  const row = db.prepare("SELECT app_name, prompt_tokens, completion_tokens, cost_usd FROM llm_usage").get() as {
    app_name: string;
    prompt_tokens: number;
    completion_tokens: number;
    cost_usd: number;
  };
  assert.equal(row.app_name, "kernel-chat");
  assert.equal(row.prompt_tokens, 120);
  assert.equal(row.completion_tokens, 30);
  assert.equal(row.cost_usd, 0);
  db.close();
});

test("sandbox read/search excludes secrets, allows Frozen Core reads, and blocks unsafe git ops", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sunday-sandbox-"));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "sunday-sb-out-"));
  try {
    fs.mkdirSync(path.join(root, "kernel/core"), { recursive: true });
    fs.mkdirSync(path.join(root, "kernel/ui"), { recursive: true });
    fs.writeFileSync(path.join(root, "kernel/core/auth.ts"), "export const AUTH_OK = true;\n");
    fs.writeFileSync(path.join(root, "kernel/ui/view.ts"), "export const VIEW_OK = true;\n");
    fs.writeFileSync(path.join(root, ".env"), "API_KEY=AUTH_OK\n");
    fs.writeFileSync(path.join(root, "routes.yaml"), "openrouter_key: AUTH_OK\n");
    fs.writeFileSync(path.join(root, "key.pem"), "AUTH_OK\n");
    fs.writeFileSync(path.join(outside, "nope.txt"), "secret");
    fs.symlinkSync(outside, path.join(root, "escape"));

    const files = listSandboxFiles(root);
    assert.deepEqual(files, ["kernel/core/auth.ts", "kernel/ui/view.ts"]);

    const frozen = readSandboxFile(root, "kernel/core/auth.ts");
    assert.match(frozen.content, /AUTH_OK/);
    assert.throws(() => readSandboxFile(root, ".env"), PolicyError);
    assert.throws(() => readSandboxFile(root, "routes.yaml"), PolicyError);
    assert.throws(() => readSandboxFile(root, "key.pem"), PolicyError);
    assert.throws(() => readSandboxFile(root, "../nope.txt"), PolicyError);
    assert.throws(() => readSandboxFile(root, "escape/nope.txt"), PolicyError);

    const hits = searchSandboxCode(root, "AUTH_OK");
    assert.equal(hits.length, 1);
    assert.equal(hits[0]!.path, "kernel/core/auth.ts");

    execFileSync("git", ["init", "-b", "main"], { cwd: root });
    execFileSync("git", ["config", "user.name", "test"], { cwd: root });
    execFileSync("git", ["config", "user.email", "t@localhost"], { cwd: root });
    execFileSync("git", ["add", "kernel/core/auth.ts"], { cwd: root });
    execFileSync("git", ["commit", "-m", "init"], { cwd: root });

    const sbCfg = {
      appsWorkspaceDir: root,
      stagingDir: root,
      templatesDir: root,
      sentinelUrl: "http://127.0.0.1:9",
      sentinelToken: "tok",
    };

    await assert.rejects(() => gitCheckoutBranch(sbCfg, "staging", "main"), PolicyError);
    await assert.rejects(() => gitCheckoutBranch(sbCfg, "staging", "--orphan"), PolicyError);
    await gitCheckoutBranch(sbCfg, "staging", "feat/ui-tweak");

    fs.writeFileSync(path.join(root, "kernel/core/auth.ts"), "export const AUTH_OK = false;\n");
    await assert.rejects(() => gitCommitSafe(sbCfg, "staging", "bad edit"), PolicyError);
    fs.writeFileSync(path.join(root, "kernel/core/auth.ts"), "export const AUTH_OK = true;\n");

    await assert.rejects(() => gitCommitSafe(sbCfg, "staging", "leak env"), /secret_file_commit_blocked/);
    fs.rmSync(path.join(root, ".env"));
    fs.rmSync(path.join(root, "routes.yaml"));
    fs.rmSync(path.join(root, "key.pem"));
    fs.rmSync(path.join(root, "escape"));

    const commitRes = await gitCommitSafe(sbCfg, "staging", "ui tweak");
    assert.match(commitRes, /feat\/ui-tweak|ui tweak/);

    const db = openDatabase(":memory:");
    db.prepare("INSERT INTO sessions (id, title) VALUES ('s1', 'Cont')").run();
    db.prepare("INSERT INTO messages (id, session_id, seq, role, content, tool_name) VALUES ('t1', 's1', 1, 'tool', 'Tool result (list_files): ok', 'list_files')").run();
    const ctx = assembleContext(db, "s1");
    assert.equal(ctx.some((m) => m.content.includes("list_files")), true);
    db.close();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});
