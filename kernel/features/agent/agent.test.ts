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
  runChatTurn,
  searchHistoryFts,
  triageDocs,
} from "./graph.js";
import {
  editSandboxFile,
  gitCheckoutBranch,
  gitCherryPickSafe,
  gitCommitSafe,
  gitFetchViaSentinel,
  gitInitAppRepo,
  gitLog,
  gitMergeSafe,
  gitPushBranchViaSentinel,
  gitRmSafe,
  gitShow,
  gitSyncMainSafe,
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

    assert.throws(
      () => editSandboxFile(root, "staging", "kernel/core/auth.ts", "AUTH_OK = true", "AUTH_OK = false"),
      PolicyError,
    );
    assert.throws(
      () => editSandboxFile(root, "staging", "kernel/ui/view.ts", "MISSING", "X"),
      PolicyError,
    );
    editSandboxFile(root, "staging", "kernel/ui/view.ts", "VIEW_OK = true", "VIEW_OK = false");
    assert.match(fs.readFileSync(path.join(root, "kernel/ui/view.ts"), "utf8"), /VIEW_OK = false/);
    const modCommitRes = await gitCommitSafe(sbCfg, "staging", "modify tracked ui file");
    assert.match(modCommitRes, /modify tracked ui file/);

    fs.mkdirSync(path.join(root, "plans"), { recursive: true });
    fs.writeFileSync(path.join(root, "plans/demo.md"), "# Plan\n");
    const planCommitRes = await gitCommitSafe(sbCfg, "staging", "add demo plan");
    assert.match(planCommitRes, /add demo plan/);

    const logRes = await gitLog(sbCfg, "staging", 2);
    assert.match(logRes, /add demo plan/);
    assert.match(logRes, /modify tracked ui file/);
    assert.equal(logRes.trim().split("\n").length, 2);

    await assert.rejects(() => gitFetchViaSentinel(sbCfg, "templates"), PolicyError);

    await assert.rejects(() => gitInitAppRepo(sbCfg, "staging", "todo", "my-org"), PolicyError);
    await assert.rejects(() => gitInitAppRepo(sbCfg, "templates", "todo", "my-org"), PolicyError);
    const appDir = path.join(root, "todo");
    fs.mkdirSync(appDir, { recursive: true });
    const initOut = await gitInitAppRepo(sbCfg, "app", "todo", "my-org");
    assert.match(initOut, /origin -> http:\/\/127\.0\.0\.1:9\/v1\/github\/git\/my-org\/sunday-app-todo\.git/);
    assert.equal(fs.existsSync(path.join(appDir, ".git")), true);
    fs.rmSync(appDir, { recursive: true, force: true });

    await assert.rejects(() => gitMergeSafe(sbCfg, "templates", "main"), PolicyError);
    await assert.rejects(() => gitMergeSafe(sbCfg, "staging", "--abort"), PolicyError);
    execFileSync("git", ["checkout", "main"], { cwd: root });
    await assert.rejects(() => gitMergeSafe(sbCfg, "staging", "feat/ui-tweak"), PolicyError);
    execFileSync("git", ["checkout", "feat/ui-tweak"], { cwd: root });
    execFileSync("git", ["checkout", "-b", "feat/other"], { cwd: root });
    fs.writeFileSync(path.join(root, "kernel/ui/extra.ts"), "export const EXTRA = true;\n");
    await gitCommitSafe(sbCfg, "staging", "add extra");
    execFileSync("git", ["checkout", "feat/ui-tweak"], { cwd: root });
    const mergeRes = await gitMergeSafe(sbCfg, "staging", "feat/other");
    assert.match(mergeRes, /Merge made by|extra\.ts/);

    execFileSync("git", ["checkout", "-b", "feat/cp-src"], { cwd: root });
    fs.writeFileSync(path.join(root, "kernel/ui/picked.ts"), "export const PICKED = true;\n");
    await gitCommitSafe(sbCfg, "staging", "add picked");
    const pickedSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
    fs.writeFileSync(path.join(root, "kernel/core/auth.ts"), "export const AUTH_OK = false;\n");
    execFileSync("git", ["add", "kernel/core/auth.ts"], { cwd: root });
    execFileSync("git", ["commit", "-m", "touch frozen core"], { cwd: root });
    const frozenSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
    execFileSync("git", ["checkout", "main"], { cwd: root });
    await assert.rejects(() => gitCherryPickSafe(sbCfg, "staging", [pickedSha]), PolicyError);
    execFileSync("git", ["checkout", "feat/ui-tweak"], { cwd: root });
    await assert.rejects(() => gitCherryPickSafe(sbCfg, "templates", [pickedSha]), PolicyError);
    await assert.rejects(() => gitCherryPickSafe(sbCfg, "staging", []), PolicyError);
    await assert.rejects(() => gitCherryPickSafe(sbCfg, "staging", ["--abort"]), PolicyError);
    await assert.rejects(() => gitCherryPickSafe(sbCfg, "staging", ["not-a-sha"]), PolicyError);
    const beforeFrozen = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
    await assert.rejects(() => gitCherryPickSafe(sbCfg, "staging", [frozenSha]), PolicyError);
    const afterFrozen = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
    assert.equal(afterFrozen, beforeFrozen);
    const cpRes = await gitCherryPickSafe(sbCfg, "staging", [pickedSha]);
    assert.match(cpRes, /add picked|picked\.ts/);
    assert.equal(fs.existsSync(path.join(root, "kernel/ui/picked.ts")), true);

    await assert.rejects(() => gitPushBranchViaSentinel(sbCfg, "templates", "feat/ui-tweak"), PolicyError);
    await assert.rejects(() => gitPushBranchViaSentinel(sbCfg, "staging", "main"), PolicyError);
    await assert.rejects(() => gitPushBranchViaSentinel(sbCfg, "staging", "chore/nope"), PolicyError);
    await assert.rejects(() => gitPushBranchViaSentinel(sbCfg, "staging", "+feat/ui-tweak"), PolicyError);
    await assert.rejects(() => gitPushBranchViaSentinel(sbCfg, "staging", ":feat/ui-tweak"), PolicyError);

    await assert.rejects(() => gitRmSafe(sbCfg, "templates", "plans/demo.md"), PolicyError);
    await assert.rejects(() => gitRmSafe(sbCfg, "staging", "kernel/core/auth.ts"), PolicyError);
    await assert.rejects(() => gitRmSafe(sbCfg, "staging", ".env"), PolicyError);
    await assert.rejects(() => gitRmSafe(sbCfg, "staging", "../x"), PolicyError);
    await assert.rejects(() => gitRmSafe(sbCfg, "staging", "-rf"), PolicyError);
    const rmRes = await gitRmSafe(sbCfg, "staging", "plans/demo.md");
    assert.match(rmRes, /rm 'plans\/demo\.md'/);
    const rmCommitRes = await gitCommitSafe(sbCfg, "staging", "remove demo plan");
    assert.match(rmCommitRes, /remove demo plan/);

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

test("runChatTurn rejects empty finish_reason=length responses and deduplicates repeated reads", async () => {
  const db = openDatabase(":memory:");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sunday-loop-"));
  try {
    db.prepare("INSERT INTO sessions (id, title) VALUES ('s1', 'Loop')").run();
    db.prepare("INSERT INTO turns (id, session_id, status, model) VALUES ('t1', 's1', 'running', 'm:free')").run();
    fs.writeFileSync(path.join(tmp, "note.txt"), "hello world\n");

    const emptySentinel = {
      async chatCompletions() {
        return new Response(
          `data: {"choices":[{"delta":{"content":""},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      },
    } as unknown as SentinelClient;

    const deps = {
      db,
      sentinel: emptySentinel,
      deployer: {} as unknown as DeployerClient,
      docsDir: tmp,
      appsWorkspaceDir: tmp,
      stagingDir: tmp,
      registryPath: path.join(tmp, "registry.json"),
    };

    await assert.rejects(
      () =>
        runChatTurn(deps, {
          sessionId: "s1",
          turnId: "t1",
          model: "m:free",
          stepLimit: 3,
          signal: new AbortController().signal,
          emit: () => {},
        }),
      /model_empty_response \(finish_reason=length\)/,
    );
    const blankCount = db.prepare("SELECT COUNT(*) AS n FROM messages WHERE role = 'assistant'").get() as { n: number };
    assert.equal(Number(blankCount.n), 0);

    let callNum = 0;
    const dupSentinel = {
      async chatCompletions() {
        callNum++;
        if (callNum <= 2) {
          return new Response(
            `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c${callNum}","function":{"name":"read_file","arguments":"{\\"scope\\":\\"staging\\",\\"path\\":\\"note.txt\\"}"}}]}}]}\n\ndata: [DONE]\n\n`,
            { status: 200, headers: { "content-type": "text/event-stream" } },
          );
        }
        return new Response(
          `data: {"choices":[{"delta":{"content":"done"}}]}\n\ndata: [DONE]\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      },
    } as unknown as SentinelClient;

    const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const status = await runChatTurn(
      { ...deps, sentinel: dupSentinel },
      {
        sessionId: "s1",
        turnId: "t1",
        model: "m:free",
        stepLimit: 4,
        signal: new AbortController().signal,
        emit: (type, payload) => events.push({ type, payload }),
      },
    );
    assert.equal(status, "completed");
    assert.equal(events.some((e) => e.type === "tool_result" && e.payload.cached === true), true);
    const toolRows = db.prepare("SELECT COUNT(*) AS n FROM messages WHERE role = 'tool'").get() as { n: number };
    assert.equal(Number(toolRows.n), 1);

    let nudgeStep = 0;
    const nudgeSentinel = {
      async chatCompletions() {
        nudgeStep++;
        if (nudgeStep === 1) {
          return new Response(
            `data: {"choices":[{"delta":{"content":"Let me first check git status:"}}]}\n\ndata: [DONE]\n\n`,
            { status: 200, headers: { "content-type": "text/event-stream" } },
          );
        }
        return new Response(
          `data: {"choices":[{"delta":{"content":"All done."}}]}\n\ndata: [DONE]\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      },
    } as unknown as SentinelClient;
    const nudgeStatus = await runChatTurn(
      { ...deps, sentinel: nudgeSentinel },
      {
        sessionId: "s1",
        turnId: "t1",
        model: "m:free",
        stepLimit: 4,
        signal: new AbortController().signal,
        emit: () => {},
      },
    );
    assert.equal(nudgeStatus, "completed");
    assert.equal(nudgeStep, 2);

    let cbStep = 0;
    const cbSentinel = {
      async chatCompletions() {
        cbStep++;
        if (cbStep === 1) {
          return new Response(
            `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"e1","function":{"name":"edit_workspace_file","arguments":"{\\"scope\\":\\"staging\\",\\"path\\":\\"kernel/ui/note.ts\\",\\"target\\":\\"A\\",\\"replacement\\":\\"B\\"}"}}]}}]}\n\ndata: [DONE]\n\n`,
            { status: 200, headers: { "content-type": "text/event-stream" } },
          );
        }
        if (cbStep === 2) {
          return new Response(
            `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"e2","function":{"name":"edit_workspace_file","arguments":"{\\"scope\\":\\"staging\\",\\"path\\":\\"kernel/ui/note.ts\\",\\"target\\":\\"DIFFERENT\\",\\"replacement\\":\\"B\\"}"}}]}}]}\n\ndata: [DONE]\n\n`,
            { status: 200, headers: { "content-type": "text/event-stream" } },
          );
        }
        return new Response(
          `data: {"choices":[{"delta":{"content":"recovered"}}]}\n\ndata: [DONE]\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      },
    } as unknown as SentinelClient;
    fs.mkdirSync(path.join(tmp, "kernel/ui"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "kernel/ui/note.ts"), "export const x = 1;\n");
    const cbEvents: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const cbStatus = await runChatTurn(
      { ...deps, sentinel: cbSentinel },
      {
        sessionId: "s1",
        turnId: "t1",
        model: "m:free",
        stepLimit: 4,
        signal: new AbortController().signal,
        emit: (type, payload) => cbEvents.push({ type, payload }),
      },
    );
    assert.equal(cbStatus, "completed");
    assert.equal(cbEvents.some((e) => e.type === "circuit_breaker"), false);
    assert.equal(cbEvents.some((e) => e.type === "tool_call" && e.payload.target === "kernel/ui/note.ts"), true);
    assert.equal(cbEvents.some((e) => e.type === "tool_result" && e.payload.target === "kernel/ui/note.ts"), true);

    let prStep = 0;
    const prSentinel = {
      async chatCompletions() {
        prStep++;
        if (prStep === 1) {
          return new Response(
            `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"p1","function":{"name":"propose_action","arguments":"{\\"action_type\\":\\"open_pr\\",\\"target\\":\\"main\\",\\"summary\\":\\"test\\",\\"diff_text\\":\\"diff\\",\\"payload\\":{}}"}}]}}]}\n\ndata: [DONE]\n\n`,
            { status: 200, headers: { "content-type": "text/event-stream" } },
          );
        }
        return new Response(
          `data: {"choices":[{"delta":{"content":"retrying with payload"}}]}\n\ndata: [DONE]\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      },
    } as unknown as SentinelClient;
    const prEvents: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const prStatus = await runChatTurn(
      { ...deps, sentinel: prSentinel },
      {
        sessionId: "s1",
        turnId: "t1",
        model: "m:free",
        stepLimit: 3,
        signal: new AbortController().signal,
        emit: (type, payload) => prEvents.push({ type, payload }),
      },
    );
    assert.equal(prStatus, "completed");
    assert.equal(prEvents.some((e) => e.type === "approval_required"), false);
    assert.equal(
      prEvents.some(
        (e) =>
          e.type === "tool_result" &&
          e.payload.ok === false &&
          String(e.payload.error ?? "").includes("payload.owner"),
      ),
      true,
    );

    const capSentinel = {
      async chatCompletions() {
        return new Response(
          `data: {"choices":[{"delta":{"content":"Working through files now...","tool_calls":[{"index":0,"id":"c1","function":{"name":"list_apps","arguments":"{}"}}]}}]}\n\ndata: [DONE]\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      },
    } as unknown as SentinelClient;
    const capEvents: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const capStatus = await runChatTurn(
      { ...deps, sentinel: capSentinel },
      {
        sessionId: "s1",
        turnId: "t1",
        model: "m:free",
        stepLimit: 1,
        signal: new AbortController().signal,
        emit: (type, payload) => capEvents.push({ type, payload }),
      },
    );
    assert.equal(capStatus, "paused_at_cap");
    assert.equal(
      capEvents.some((e) => e.type === "assistant_done" && e.payload.content === "Working through files now..."),
      true,
    );
    const savedRow = db
      .prepare("SELECT content FROM messages WHERE session_id = 's1' AND role = 'assistant' ORDER BY seq DESC LIMIT 1")
      .get() as { content: string } | undefined;
    assert.equal(savedRow?.content, "Working through files now...");

    execFileSync("git", ["init", "-b", "feat/rm-test"], { cwd: tmp });
    execFileSync("git", ["config", "user.name", "test"], { cwd: tmp });
    execFileSync("git", ["config", "user.email", "t@localhost"], { cwd: tmp });
    fs.mkdirSync(path.join(tmp, "plans"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "plans/obsolete.md"), "# Old\n");
    execFileSync("git", ["add", "plans/obsolete.md"], { cwd: tmp });
    execFileSync("git", ["commit", "-m", "add obsolete"], { cwd: tmp });

    let rmStep = 0;
    const rmSentinel = {
      async chatCompletions() {
        rmStep++;
        if (rmStep === 1) {
          return new Response(
            `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"r1","function":{"name":"git_rm","arguments":"{\\"scope\\":\\"staging\\",\\"path\\":\\"plans/obsolete.md\\"}"}}]}}]}\n\ndata: [DONE]\n\n`,
            { status: 200, headers: { "content-type": "text/event-stream" } },
          );
        }
        return new Response(
          `data: {"choices":[{"delta":{"content":"removed"}}]}\n\ndata: [DONE]\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      },
    } as unknown as SentinelClient;
    const rmEvents: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const rmStatus = await runChatTurn(
      { ...deps, sentinel: rmSentinel },
      {
        sessionId: "s1",
        turnId: "t1",
        model: "m:free",
        stepLimit: 3,
        signal: new AbortController().signal,
        emit: (type, payload) => rmEvents.push({ type, payload }),
      },
    );
    assert.equal(rmStatus, "completed");
    assert.equal(rmEvents.some((e) => e.type === "tool_call" && e.payload.name === "git_rm" && e.payload.target === "plans/obsolete.md"), true);
    assert.equal(rmEvents.some((e) => e.type === "tool_result" && e.payload.name === "git_rm" && e.payload.ok === true && e.payload.target === "plans/obsolete.md"), true);
    assert.equal(fs.existsSync(path.join(tmp, "plans/obsolete.md")), false);

    let unlStep = 0;
    const unlSentinel = {
      async chatCompletions() {
        unlStep++;
        if (unlStep <= 12) {
          return new Response(
            `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"u${unlStep}","function":{"name":"list_apps","arguments":"{}"}}]}}]}\n\ndata: [DONE]\n\n`,
            { status: 200, headers: { "content-type": "text/event-stream" } },
          );
        }
        return new Response(
          `data: {"choices":[{"delta":{"content":"finished step 13"}}]}\n\ndata: [DONE]\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      },
    } as unknown as SentinelClient;
    const unlStatus = await runChatTurn(
      { ...deps, sentinel: unlSentinel },
      {
        sessionId: "s1",
        turnId: "t1",
        model: "m:free",
        stepLimit: 0,
        signal: new AbortController().signal,
        emit: () => {},
      },
    );
    assert.equal(unlStatus, "completed");
    assert.equal(unlStep, 13);

    let wrStep = 0;
    const wrSentinel = {
      async chatCompletions() {
        wrStep++;
        if (wrStep === 1) {
          return new Response(
            `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"w1","function":{"name":"write_workspace_file","arguments":"{\\"scope\\":\\"app\\",\\"path\\":\\"bad.ts\\",\\"content\\":\\"x\\"}"}}]}}]}\n\ndata: [DONE]\n\n`,
            { status: 200, headers: { "content-type": "text/event-stream" } },
          );
        }
        if (wrStep === 2) {
          return new Response(
            `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"w2","function":{"name":"write_workspace_file","arguments":"{\\"scope\\":\\"app\\",\\"app_name\\":\\"todo\\",\\"path\\":\\"src/ok.ts\\",\\"content\\":\\"export const OK = true;\\\\n\\"}"}}]}}]}\n\ndata: [DONE]\n\n`,
            { status: 200, headers: { "content-type": "text/event-stream" } },
          );
        }
        return new Response(
          `data: {"choices":[{"delta":{"content":"wrote app file"}}]}\n\ndata: [DONE]\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      },
    } as unknown as SentinelClient;
    const wrEvents: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const wrStatus = await runChatTurn(
      { ...deps, sentinel: wrSentinel },
      {
        sessionId: "s1",
        turnId: "t1",
        model: "m:free",
        stepLimit: 4,
        signal: new AbortController().signal,
        emit: (type, payload) => wrEvents.push({ type, payload }),
      },
    );
    assert.equal(wrStatus, "completed");
    assert.equal(wrEvents.some((e) => e.type === "tool_result" && e.payload.name === "write_workspace_file" && e.payload.ok === false), true);
    assert.equal(fs.existsSync(path.join(tmp, "bad.ts")), false);
    assert.equal(fs.existsSync(path.join(tmp, "todo/src/ok.ts")), true);
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("proposal validation, payload_sha256 binding, create_app_repo, githubOrg fallback, and deploy_app registry update", async () => {
  const db = openDatabase(":memory:");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sunday-harden-"));
  const regPath = path.join(tmpDir, "registry.json");
  const appsDir = path.join(tmpDir, "apps");
  fs.mkdirSync(path.join(appsDir, "notes"), { recursive: true });
  let createdRepos: Array<{ name: string; private?: boolean }> = [];
  let deployedShas: string[] = [];

  const sentinel = {
    async createAppRepo(body: { name: string; private?: boolean }) {
      createdRepos.push(body);
      return { ok: true, full_name: `myorg/${body.name}` };
    },
  } as unknown as SentinelClient;
  const deployer = {
    async deploy(_app: string, req: { commit_sha: string }) {
      deployedShas.push(req.commit_sha);
      return { ok: true, route: "/apps/notes/" };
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
    githubOrg: "myorg",
  };

  try {
    db.prepare("INSERT INTO sessions (id, title) VALUES ('s1', 'Harden')").run();
    db.prepare("INSERT INTO turns (id, session_id, status, model) VALUES ('t1', 's1', 'running', 'm:free')").run();

    // 1. create_app_repo succeeds with githubOrg and rejects when empty
    const repoProp = createApprovalRecord(db, "s1", "t1", {
      actionType: "create_app_repo",
      target: "sunday-app-notes",
      summary: "Create notes repo",
      diffText: "create notes",
      payload: { app: "notes", visibility: "public" },
    });
    const repoOut = await executeApprovedProposal(deps, repoProp);
    assert.equal(repoOut.repo_url, "https://github.com/myorg/sunday-app-notes");
    assert.equal(createdRepos.length, 1);

    await assert.rejects(
      () => executeApprovedProposal({ ...deps, githubOrg: "" }, repoProp),
      (err: unknown) => err instanceof PolicyError && err.message === "github_org_not_configured",
    );

    // 2. Tampered payload rejected by payload_sha256 (409)
    await assert.rejects(
      () => executeApprovedProposal(deps, { ...repoProp, payload: { app: "notes", visibility: "private" } }),
      (err: unknown) => err instanceof PolicyError && err.statusCode === 409 && err.message === "payload_hash_mismatch",
    );

    // 3. Reject missing / all-zero commit_sha
    const badShaProp = createApprovalRecord(db, "s1", "t1", {
      actionType: "deploy_app",
      target: "notes",
      summary: "Bad sha",
      diffText: "deploy",
      payload: { app: "notes", commit_sha: "0000000" },
    });
    await assert.rejects(
      () => executeApprovedProposal(deps, badShaProp),
      (err: unknown) => err instanceof PolicyError && err.message === "invalid_commit_sha",
    );

    // 4. create_and_deploy_app with empty githubOrg uses 'org' fallback, never '//'
    const cndProp = createApprovalRecord(db, "s1", "t1", {
      actionType: "create_and_deploy_app",
      target: "notes",
      summary: "Create and deploy notes",
      diffText: "initial notes",
      payload: { app: "notes", title: "Notes", commit_sha: "1a2b3c4d" },
    });
    await executeApprovedProposal({ ...deps, githubOrg: "" }, cndProp);
    const regAfterCreate = JSON.parse(fs.readFileSync(regPath, "utf8")) as { apps: Record<string, { repo_url: string; commit_sha: string; title: string; status: string }> };
    assert.equal(regAfterCreate.apps.notes?.repo_url, "https://github.com/org/sunday-app-notes");
    assert.equal(regAfterCreate.apps.notes?.commit_sha, "1a2b3c4d");

    // 5. deploy_app updates commit_sha and status while preserving metadata
    const redeployProp = createApprovalRecord(db, "s1", "t1", {
      actionType: "deploy_app",
      target: "notes",
      summary: "Redeploy notes",
      diffText: "redeploy notes",
      payload: { app: "notes", commit_sha: "9f8e7d6c5b4a" },
    });
    await executeApprovedProposal(deps, redeployProp);
    const regAfterRedeploy = JSON.parse(fs.readFileSync(regPath, "utf8")) as { apps: Record<string, { repo_url: string; commit_sha: string; title: string; status: string }> };
    assert.equal(regAfterRedeploy.apps.notes?.commit_sha, "9f8e7d6c5b4a");
    assert.equal(regAfterRedeploy.apps.notes?.title, "Notes");
    assert.equal(regAfterRedeploy.apps.notes?.repo_url, "https://github.com/org/sunday-app-notes");
    assert.equal(regAfterRedeploy.apps.notes?.status, "running");
    assert.deepEqual(deployedShas, ["1a2b3c4d", "9f8e7d6c5b4a"]);

    // 6. validateProposalPayload rejects bad deploy payloads via runChatTurn
    let step = 0;
    const valSentinel = {
      async chatCompletions() {
        step++;
        if (step === 1) {
          return new Response(
            `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"p1","function":{"name":"propose_action","arguments":"{\\"action_type\\":\\"deploy_app\\",\\"target\\":\\"notes\\",\\"summary\\":\\"bad\\",\\"diff_text\\":\\"d\\",\\"payload\\":{\\"app\\":\\"notes\\",\\"commit_sha\\":\\"0000000\\"}}"}}]}}]}\n\ndata: [DONE]\n\n`,
            { status: 200, headers: { "content-type": "text/event-stream" } },
          );
        }
        return new Response(
          `data: {"choices":[{"delta":{"content":"stopped"}}]}\n\ndata: [DONE]\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      },
    } as unknown as SentinelClient;
    const valEvents: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const valStatus = await runChatTurn(
      { ...deps, sentinel: valSentinel },
      {
        sessionId: "s1",
        turnId: "t1",
        model: "m:free",
        stepLimit: 3,
        signal: new AbortController().signal,
        emit: (type, payload) => valEvents.push({ type, payload }),
      },
    );
    assert.equal(valStatus, "completed");
    assert.equal(
      valEvents.some((e) => e.type === "tool_result" && e.payload.name === "propose_action" && e.payload.ok === false),
      true,
    );

    // 7. open_pr on app scope defaults owner to deps.githubOrg when omitted
    let prOwner = "";
    const prSentinel = {
      async createPullRequest(owner: string) {
        prOwner = owner;
        return { number: 1, html_url: `https://github.com/${owner}/sunday-app-notes/pull/1` };
      },
    } as unknown as SentinelClient;
    const prProp = createApprovalRecord(db, "s1", "t1", {
      actionType: "open_pr",
      target: "sunday-app-notes",
      summary: "Open PR",
      diffText: "diff",
      payload: { scope: "app", app_name: "notes", repo: "sunday-app-notes", head: "feat/init", base: "main" },
    });
    await executeApprovedProposal({ ...deps, sentinel: prSentinel }, prProp);
    assert.equal(prOwner, "myorg");

    // 8. deploy_app throws when deployer returns ok: false (never silently marks executed)
    const failDeployer = {
      async deploy() {
        return { ok: false, error: "healthz_failed", logs: "ERR_SQLITE_ERROR" };
      },
    } as unknown as DeployerClient;
    const failProp = createApprovalRecord(db, "s1", "t1", {
      actionType: "deploy_app",
      target: "notes",
      summary: "Fail deploy",
      diffText: "fail",
      payload: { app: "notes", commit_sha: "abcdef1" },
    });
    await assert.rejects(
      () => executeApprovedProposal({ ...deps, deployer: failDeployer }, failProp),
      /deploy_failed \(healthz_failed\): ERR_SQLITE_ERROR/,
    );
    const failRow = db.prepare("SELECT status FROM approvals WHERE id = ?").get(failProp.approvalId) as { status: string };
    assert.equal(failRow.status, "pending");
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("friction fixes: assembleContext approval_outcome/pinning/compaction, dedupe, gitLog ref, gitSyncMainSafe, list_apps, get_app_logs", async () => {
  const db = openDatabase(":memory:");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sunday-friction-"));
  const regPath = path.join(tmpDir, "registry.json");
  const appsDir = path.join(tmpDir, "apps");
  fs.mkdirSync(appsDir, { recursive: true });
  fs.writeFileSync(
    regPath,
    JSON.stringify({
      apps: {
        chronos: {
          name: "chronos",
          title: "Chronos",
          repo_url: "https://github.com/myorg/sunday-app-chronos",
          visibility: "public",
          commit_sha: "2d519ba",
          route: "/apps/chronos/",
          status: "running",
          resources: { memory_mb: 256, cpus: 0.5 },
          llm: { enabled: false, allowed_models: [], max_rpm: 0, daily_budget_usd: 0 },
        },
      },
    }),
  );

  try {
    db.prepare("INSERT INTO sessions (id, title) VALUES ('s1', 'Friction')").run();
    db.prepare("INSERT INTO turns (id, session_id, status, model) VALUES ('t1', 's1', 'running', 'm:free')").run();

    // 1. assembleContext pins first user goal, recent approvals, live apps, compacts old tools, emits approval_outcome as user
    const insMsg = db.prepare(
      "INSERT INTO messages (id, session_id, seq, role, content, tool_name) VALUES (?, 's1', ?, ?, ?, ?)",
    );
    insMsg.run("m1", 1, "user", "Build chronos sub-app", null);
    for (let s = 2; s <= 15; s++) {
      insMsg.run(`m${s}`, s, "tool", "x".repeat(900), "read_file");
    }
    insMsg.run("m16", 16, "tool", "✓ Approved and executed `deploy_app` on `chronos`.", "approval_outcome");
    createApprovalRecord(db, "s1", "t1", {
      actionType: "deploy_app",
      target: "chronos",
      summary: "Deploy chronos",
      diffText: "deploy",
      payload: { app: "chronos", commit_sha: "2d519ba" },
    });

    const ctx = assembleContext(db, "s1", 14, regPath);
    assert.equal(ctx.some((m) => m.role === "system" && m.content.includes("Recent approvals")), true);
    assert.equal(ctx.some((m) => m.role === "system" && m.content.includes("Live runtime apps: chronos@2d519ba")), true);
    assert.equal(ctx.some((m) => m.role === "system" && m.content.includes("Original user goal (seq 1)")), true);
    assert.equal(ctx.some((m) => m.content.includes("truncated older tool output")), true);
    const lastMsg = ctx[ctx.length - 1]!;
    assert.equal(lastMsg.role, "user");
    assert.match(lastMsg.content, /\[Platform approval outcome — AUTHORITATIVE\]/);

    // 2. Duplicate pending propose_action is rejected/deduplicated
    let step = 0;
    const dupPropSentinel = {
      async chatCompletions() {
        step++;
        if (step === 1) {
          return new Response(
            `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"d1","function":{"name":"propose_action","arguments":"{\\"action_type\\":\\"deploy_app\\",\\"target\\":\\"chronos\\",\\"summary\\":\\"Deploy chronos\\",\\"diff_text\\":\\"deploy\\",\\"payload\\":{\\"app\\":\\"chronos\\",\\"commit_sha\\":\\"2d519ba\\"}}"}}]}}]}\n\ndata: [DONE]\n\n`,
            { status: 200, headers: { "content-type": "text/event-stream" } },
          );
        }
        return new Response(
          `data: {"choices":[{"delta":{"content":"waiting"}}]}\n\ndata: [DONE]\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      },
    } as unknown as SentinelClient;
    const depLogsSentinel = {
      async logs() {
        return { ok: true, logs: "started ok token=sk-or-v1-supersecretkeyvalue1234567890" };
      },
    } as unknown as DeployerClient;
    const deps = {
      db,
      sentinel: dupPropSentinel,
      deployer: depLogsSentinel,
      docsDir: tmpDir,
      appsWorkspaceDir: appsDir,
      stagingDir: tmpDir,
      registryPath: regPath,
      githubOrg: "myorg",
    };
    const dupEvents: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const status = await runChatTurn(deps, {
      sessionId: "s1",
      turnId: "t1",
      model: "m:free",
      stepLimit: 3,
      signal: new AbortController().signal,
      emit: (type, payload) => dupEvents.push({ type, payload }),
    });
    assert.equal(status, "completed");
    assert.equal(dupEvents.some((e) => e.type === "tool_result" && e.payload.name === "propose_action" && e.payload.cached === true), true);
    const pendingCount = db.prepare("SELECT COUNT(*) AS n FROM approvals WHERE status = 'pending'").get() as { n: number };
    assert.equal(Number(pendingCount.n), 1);

    // 3. list_apps includes live_runtime_registry source & read_file staging registry adds static note
    fs.mkdirSync(path.join(tmpDir, "apps"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "apps/registry.json"), '{"apps":{}}');
    let toolStep = 0;
    const infoSentinel = {
      async chatCompletions() {
        toolStep++;
        if (toolStep === 1) {
          return new Response(
            `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"i1","function":{"name":"list_apps","arguments":"{}"}},{"index":1,"id":"i2","function":{"name":"read_file","arguments":"{\\"scope\\":\\"staging\\",\\"path\\":\\"apps/registry.json\\"}"}},{"index":2,"id":"i3","function":{"name":"get_app_logs","arguments":"{\\"app_name\\":\\"chronos\\",\\"tail\\":20}"}}]}}]}\n\ndata: [DONE]\n\n`,
            { status: 200, headers: { "content-type": "text/event-stream" } },
          );
        }
        return new Response(
          `data: {"choices":[{"delta":{"content":"checked"}}]}\n\ndata: [DONE]\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      },
    } as unknown as SentinelClient;
    await runChatTurn(
      { ...deps, sentinel: infoSentinel },
      {
        sessionId: "s1",
        turnId: "t1",
        model: "m:free",
        stepLimit: 3,
        signal: new AbortController().signal,
        emit: () => {},
      },
    );
    const listRow = db.prepare("SELECT content FROM messages WHERE tool_name = 'list_apps' ORDER BY seq DESC LIMIT 1").get() as { content: string };
    assert.match(listRow.content, /live_runtime_registry/);
    const readRegRow = db.prepare("SELECT content FROM messages WHERE tool_name = 'read_file' ORDER BY seq DESC LIMIT 1").get() as { content: string };
    assert.match(readRegRow.content, /static git template/);
    const logsRow = db.prepare("SELECT content FROM messages WHERE tool_name = 'get_app_logs' ORDER BY seq DESC LIMIT 1").get() as { content: string };
    assert.match(logsRow.content, /\[REDACTED\]/);
    assert.doesNotMatch(logsRow.content, /sk-or-v1-/);

    // 4. gitLog(ref) validation and gitSyncMainSafe guards
    const repoDir = path.join(appsDir, "chronos");
    fs.mkdirSync(repoDir, { recursive: true });
    execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
    execFileSync("git", ["config", "user.name", "t"], { cwd: repoDir });
    execFileSync("git", ["config", "user.email", "t@localhost"], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, "a.txt"), "1\n");
    execFileSync("git", ["add", "a.txt"], { cwd: repoDir });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir });
    const sbCfg = {
      appsWorkspaceDir: appsDir,
      stagingDir: tmpDir,
      templatesDir: tmpDir,
      sentinelUrl: "http://127.0.0.1:9",
      sentinelToken: "tok",
    };
    const mainLog = await gitLog(sbCfg, "app", 5, "chronos", "main");
    assert.match(mainLog, /init/);
    await assert.rejects(() => gitLog(sbCfg, "app", 5, "chronos", "--all"), PolicyError);
    await assert.rejects(() => gitLog(sbCfg, "app", 5, "chronos", "main..HEAD"), PolicyError);
    await assert.rejects(() => gitSyncMainSafe(sbCfg, "staging", "chronos"), PolicyError);
    fs.writeFileSync(path.join(repoDir, "a.txt"), "dirty\n");
    await assert.rejects(() => gitSyncMainSafe(sbCfg, "app", "chronos"), /working_tree_dirty/);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("searchHistoryFts handles punctuation/identifiers, target_not_unique reports lines, gitLog(stat) & gitShow work", async () => {
  const db = openDatabase(":memory:");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sunday-search-"));
  try {
    db.prepare("INSERT INTO sessions (id, title) VALUES ('s1', 'Search')").run();
    const ins = db.prepare(
      "INSERT INTO messages (id, session_id, seq, role, content, tool_name) VALUES (?, 's1', ?, ?, ?, ?)",
    );
    ins.run("m1", 1, "tool", "Edited docs/metrics-dashboard.md for reconcileRegistryStatus", "edit_workspace_file");

    const byPath = searchHistoryFts(db, "s1", "docs/metrics-dashboard.md");
    assert.equal(byPath.length, 1);
    assert.equal(byPath[0]?.seq, 1);
    assert.equal(byPath[0]?.tool_name, "edit_workspace_file");

    const byIdent = searchHistoryFts(db, "s1", "reconcileRegistryStatus");
    assert.equal(byIdent.length, 1);

    // Partial substring falls back to LIKE when FTS5 token match returns empty
    const bySubstring = searchHistoryFts(db, "s1", "ashboard.md");
    assert.equal(bySubstring.length, 1);
    assert.equal(bySubstring[0]?.seq, 1);

    const dupFile = path.join(tmpDir, "dup.ts");
    fs.writeFileSync(dupFile, "const a = 1;\nconst x = 1;\nconst a = 1;\n");
    assert.throws(
      () => editSandboxFile(tmpDir, "app", "dup.ts", "const a = 1;", "const a = 2;"),
      /target_not_unique: matched 2 times \(lines 1, 3\)/,
    );

    fs.mkdirSync(path.join(tmpDir, ".git"), { recursive: true });
    assert.throws(
      () => readSandboxFile(tmpDir, ".git/HEAD"),
      /git_log\(ref: 'HEAD'\).*git_show/,
    );
    fs.rmSync(path.join(tmpDir, ".git"), { recursive: true, force: true });

    execFileSync("git", ["init", "-b", "main"], { cwd: tmpDir });
    execFileSync("git", ["config", "user.name", "t"], { cwd: tmpDir });
    execFileSync("git", ["config", "user.email", "t@localhost"], { cwd: tmpDir });
    execFileSync("git", ["add", "dup.ts"], { cwd: tmpDir });
    execFileSync("git", ["commit", "-m", "add dup"], { cwd: tmpDir });
    const sbCfg = {
      appsWorkspaceDir: tmpDir,
      stagingDir: tmpDir,
      templatesDir: tmpDir,
      sentinelUrl: "http://127.0.0.1:9",
      sentinelToken: "tok",
    };
    const statLog = await gitLog(sbCfg, "staging", 5, undefined, undefined, true);
    assert.match(statLog, /dup\.ts/);
    const shown = await gitShow(sbCfg, "staging", "HEAD", undefined, true);
    assert.match(shown, /add dup/);
    assert.match(shown, /dup\.ts/);
    await assert.rejects(() => gitShow(sbCfg, "staging", "--all"), PolicyError);
    await assert.rejects(() => gitShow(sbCfg, "staging", "main..HEAD"), PolicyError);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("run_tests dispatches to deployer.runTests, validates scope/suite, and redacts secrets", async () => {
  const db = openDatabase(":memory:");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sunday-runtests-"));
  const calls: Array<{ scope: string; app_name?: string; suite: string }> = [];
  const fakeDeployer = {
    async runTests(req: { scope: string; app_name?: string; suite: string }) {
      calls.push(req);
      return { ok: true, exit_code: 0, output: "pass key=sk-or-v1-supersecretkeyvalue1234567890" };
    },
  } as unknown as DeployerClient;
  let step = 0;
  const fakeSentinel = {
    async chatCompletions() {
      step++;
      if (step === 1) {
        return new Response(
          `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"r1","function":{"name":"run_tests","arguments":"{\\"scope\\":\\"app\\",\\"app_name\\":\\"demo\\",\\"suite\\":\\"kernel_test\\"}"}},{"index":1,"id":"r2","function":{"name":"run_tests","arguments":"{\\"scope\\":\\"app\\",\\"app_name\\":\\"demo\\",\\"suite\\":\\"ts_test\\"}"}}]}}]}\n\ndata: [DONE]\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      }
      return new Response(
        `data: {"choices":[{"delta":{"content":"tests ran"}}]}\n\ndata: [DONE]\n\n`,
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    },
  } as unknown as SentinelClient;

  try {
    db.prepare("INSERT INTO sessions (id, title) VALUES ('s1', 'Tests')").run();
    db.prepare("INSERT INTO turns (id, session_id, status, model) VALUES ('t1', 's1', 'running', 'm:free')").run();
    const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const status = await runChatTurn(
      {
        db,
        sentinel: fakeSentinel,
        deployer: fakeDeployer,
        docsDir: tmpDir,
        appsWorkspaceDir: tmpDir,
        stagingDir: tmpDir,
        registryPath: path.join(tmpDir, "registry.json"),
      },
      {
        sessionId: "s1",
        turnId: "t1",
        model: "m:free",
        stepLimit: 3,
        signal: new AbortController().signal,
        emit: (type, payload) => events.push({ type, payload }),
      },
    );
    assert.equal(status, "completed");
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], { scope: "app", app_name: "demo", suite: "ts_test" });
    assert.equal(
      events.some((e) => e.type === "tool_result" && e.payload.name === "run_tests" && e.payload.ok === false),
      true,
    );
    const toolRow = db
      .prepare("SELECT content FROM messages WHERE tool_name = 'run_tests' ORDER BY seq DESC LIMIT 1")
      .get() as { content: string };
    assert.match(toolRow.content, /\[REDACTED\]/);
    assert.doesNotMatch(toolRow.content, /sk-or-v1-/);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
