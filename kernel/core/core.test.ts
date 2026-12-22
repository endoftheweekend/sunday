import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDatabase } from "./db/index.js";
import {
  AuthService,
  buildSessionCookie,
  computeTotpCode,
  generateTotpSecret,
  hashAppToken,
} from "./auth/index.js";
import {
  assertMutableControlRepoPath,
  computeDiffSha256,
  PolicyError,
  redactSecrets,
  resolveSafePath,
  verifyDiffSha256,
} from "./policy/index.js";
import { TurnRunner } from "./turns/index.js";
import { saveRegistry } from "./registry/index.js";
import { InternalLLMProxy } from "../features/internal-llm.js";
import type { SentinelClient } from "./clients/sentinel.js";

test("Argon2id + TOTP + JWT + immediate logout JTI revocation", () => {
  const db = openDatabase(":memory:");
  const auth = new AuthService(db, "jwt-test-secret-value-at-least-32-chars");
  const totpSecret = generateTotpSecret();
  auth.upsertUser("owner", "correct-horse-battery-staple", totpSecret);

  assert.equal(auth.authenticate("owner", "wrong", computeTotpCode(totpSecret)), null);
  assert.equal(auth.authenticate("owner", "correct-horse-battery-staple", "000000"), null);

  const ok = auth.authenticate("owner", "correct-horse-battery-staple", computeTotpCode(totpSecret));
  assert(ok !== null);
  const cookieHeader = buildSessionCookie(ok.token).split(";")[0]!;
  assert.equal(auth.verifyCookieHeader(cookieHeader)?.username, "owner");

  auth.revoke(ok.payload);
  assert.equal(auth.verifyCookieHeader(cookieHeader), null);
  assert.equal(auth.pruneExpiredRevocations(ok.payload.exp + 1), 1);
  db.close();
});

test("Policy Gate blocks traversal, symlink escape, frozen core, and tampered diffs", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sunday-policy-"));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "sunday-outside-"));
  try {
    fs.writeFileSync(path.join(outside, "secret.txt"), "nope");
    fs.symlinkSync(outside, path.join(root, "escape"));

    assert.throws(() => resolveSafePath(root, "../outside/secret.txt"), PolicyError);
    assert.throws(() => resolveSafePath(root, "escape/secret.txt"), PolicyError);
    assert.throws(() => resolveSafePath(root, "escape/new-file.txt"), PolicyError);
    assert.equal(
      resolveSafePath(root, "src/index.ts"),
      path.join(fs.realpathSync(root), "src/index.ts"),
    );

    assert.throws(() => assertMutableControlRepoPath("kernel/core/auth/index.ts"), PolicyError);
    assert.throws(() => assertMutableControlRepoPath("sentinel/cmd/sentinel/main.go"), PolicyError);
    assert.throws(() => assertMutableControlRepoPath("deployer/cmd/deployer/main.go"), PolicyError);
    assert.throws(() => assertMutableControlRepoPath("nginx/nginx.conf"), PolicyError);
    assert.throws(() => assertMutableControlRepoPath("scripts/sunday-ctl"), PolicyError);
    assert.doesNotThrow(() => assertMutableControlRepoPath("kernel/ui/home.ts"));
    assert.doesNotThrow(() => assertMutableControlRepoPath("kernel/features/custom.ts"));
    assert.doesNotThrow(() => assertMutableControlRepoPath("docs/new-guide.md"));
    assert.doesNotThrow(() => assertMutableControlRepoPath("plans/ui-refresh.md"));
    assert.throws(() => assertMutableControlRepoPath("docs/script.sh"), PolicyError);
    assert.throws(() => assertMutableControlRepoPath("plans/run.ts"), PolicyError);

    const hash = computeDiffSha256("diff --git a/x b/x");
    assert.doesNotThrow(() => verifyDiffSha256(hash, "diff --git a/x b/x"));
    assert.throws(() => verifyDiffSha256(hash, "diff --git a/x b/y"), (err: unknown) => {
      return err instanceof PolicyError && err.statusCode === 409;
    });

    assert.equal(
      redactSecrets("oops sk-or-v1-abcdefghijklmnopqrstuvwxyz123456"),
      "oops [REDACTED]",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("Sub-app internal LLM proxy enforces token, allowlist, and daily budget", async () => {
  const db = openDatabase(":memory:");
  const regDir = fs.mkdtempSync(path.join(os.tmpdir(), "sunday-reg-"));
  const regPath = path.join(regDir, "registry.json");
  saveRegistry(regPath, {
    apps: {
      demo: {
        name: "demo",
        title: "Demo",
        repo_url: "https://github.com/org/sunday-app-demo",
        visibility: "public",
        commit_sha: "abc1234",
        route: "/apps/demo/",
        status: "running",
        resources: { memory_mb: 256, cpus: 0.5 },
        llm: { enabled: true, allowed_models: ["openai/gpt-4o-mini"], max_rpm: 10, daily_budget_usd: 0.05 },
      },
    },
  });
  db.prepare("INSERT INTO app_tokens (app_name, token_hash) VALUES (?, ?)").run("demo", hashAppToken("app-tok-123"));

  let sentinelCalls = 0;
  const fakeSentinel = {
    async chatCompletions() {
      sentinelCalls++;
      return new Response(
        JSON.stringify({ id: "cmpl", usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.06 } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  } as unknown as SentinelClient;

  const proxy = new InternalLLMProxy(db, fakeSentinel, regPath);
  try {
    const rBadModel = await proxy.handleChatCompletions("Bearer app-tok-123", { model: "anthropic/claude-opus" });
    assert.equal(rBadModel.status, 403);
    assert.equal(sentinelCalls, 0);

    const rOk = await proxy.handleChatCompletions("Bearer app-tok-123", { model: "openai/gpt-4o-mini" });
    assert.equal(rOk.status, 200);
    assert.equal(sentinelCalls, 1);

    const rBudget = await proxy.handleChatCompletions("Bearer app-tok-123", { model: "openai/gpt-4o-mini" });
    assert.equal(rBudget.status, 429);
    assert.equal(sentinelCalls, 1);
  } finally {
    db.close();
    fs.rmSync(regDir, { recursive: true, force: true });
  }
});

test("TurnRunner replays missed events in seq order and cancels via stop()", async () => {
  const db = openDatabase(":memory:");
  db.prepare("INSERT INTO sessions (id, title) VALUES ('s1', 'Test')").run();
  const runner = new TurnRunner(db);
  let aborted = false;

  runner.startTurn("s1", "openrouter/auto", 10, async ({ signal, emit }) => {
    emit("chunk", { delta: "a" });
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 500);
      signal.addEventListener("abort", () => {
        aborted = true;
        clearTimeout(timer);
        resolve();
      });
    });
    return "completed";
  });

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(runner.isRunning("s1"), true);
  assert.equal(runner.stop("s1"), true);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(aborted, true);
  assert.equal(runner.isRunning("s1"), false);

  const events = runner.getEventsAfter("s1", 0);
  assert.deepEqual(events.map((e) => e.seq), events.map((_, i) => i + 1));
  assert.equal(events.some((e) => e.event_type === "chunk"), true);
  assert.equal(events.some((e) => e.event_type === "turn_stopped"), true);
  db.close();
});
