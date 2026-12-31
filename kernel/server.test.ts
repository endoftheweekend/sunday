import http from "node:http";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createKernelApp, deriveSessionTitle, groupMessagesWithTools } from "./server.js";
import { computeTotpCode, generateTotpSecret } from "./core/auth/index.js";

test("kernel HTTP auth gate, login, auth_request verify, pages, and logout revocation", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sunday-kernel-http-"));
  const app = createKernelApp({
    port: 0,
    dbPath: path.join(tmp, "kernel.sqlite"),
    uploadsDir: path.join(tmp, "uploads"),
    registryPath: path.join(tmp, "registry.json"),
    docsDir: path.join(tmp, "docs"),
    appsWorkspaceDir: path.join(tmp, "apps"),
    stagingDir: path.join(tmp, "staging"),
    sentinelUrl: "http://127.0.0.1:9",
    sentinelToken: "tok",
    deployerUrl: "http://127.0.0.1:9",
    deployerToken: "tok",
    jwtSecret: "test-jwt-secret-value-at-least-32-chars-long",
    githubOrg: "org",
    hostProcDir: "/proc",
    hostRootDir: "/",
    staticDir: path.resolve("ui/static"),
    secureCookies: false,
  });

  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const addr = app.server.address();
  assert(addr && typeof addr === "object");
  const base = `http://127.0.0.1:${addr.port}`;

  const totpSecret = generateTotpSecret();
  app.auth.upsertUser("owner", "strong-password-123", totpSecret);

  try {
    const hz = await fetch(`${base}/healthz`);
    assert.equal(hz.status, 200);

    const verifyUnauth = await fetch(`${base}/internal/auth/verify`);
    assert.equal(verifyUnauth.status, 401);

    const metricsUnauth = await fetch(`${base}/api/metrics`);
    assert.equal(metricsUnauth.status, 401);

    const metricsHistUnauth = await fetch(`${base}/api/metrics/history`);
    assert.equal(metricsHistUnauth.status, 401);

    const metricsPageUnauth = await fetch(`${base}/metrics`, { redirect: "manual" });
    assert.equal(metricsPageUnauth.status, 302);
    assert.equal(metricsPageUnauth.headers.get("location"), "/login");

    const chatRedirect = await fetch(`${base}/chat`, { redirect: "manual" });
    assert.equal(chatRedirect.status, 302);
    assert.equal(chatRedirect.headers.get("location"), "/login");

    const loginRes = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        username: "owner",
        password: "strong-password-123",
        totp: computeTotpCode(totpSecret),
      }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get("set-cookie")?.split(";")[0] ?? "";
    assert.match(cookie, /^sunday_session=/);

    const verifyOk = await fetch(`${base}/internal/auth/verify`, { headers: { cookie } });
    assert.equal(verifyOk.status, 200);

    const homeRes = await fetch(`${base}/`, { headers: { cookie } });
    assert.equal(homeRes.status, 200);
    const homeHtml = await homeRes.text();
    assert.match(homeHtml, /Chat/);
    assert.match(homeHtml, /href="\/metrics"/);

    const metricsPageRes = await fetch(`${base}/metrics`, { headers: { cookie } });
    assert.equal(metricsPageRes.status, 200);
    const metricsHtml = await metricsPageRes.text();
    assert.match(metricsHtml, /metricsDashboard/);

    const metricsApiRes = await fetch(`${base}/api/metrics?range=1h`, { headers: { cookie } });
    assert.equal(metricsApiRes.status, 200);

    const metricsHistRes = await fetch(`${base}/api/metrics/history?range=1h`, { headers: { cookie } });
    assert.equal(metricsHistRes.status, 200);

    const badRangeRes = await fetch(`${base}/api/metrics/history?range=bogus`, { headers: { cookie } });
    assert.equal(badRangeRes.status, 400);

    const chatRes = await fetch(`${base}/chat`, { headers: { cookie } });
    assert.equal(chatRes.status, 200);
    const chatHtml = await chatRes.text();
    assert.match(chatHtml, /data:image\/svg\+xml/);
    assert.match(chatHtml, /@tailwindcss\/browser@4/);

    const newSessRes = await fetch(`${base}/api/sessions`, {
      method: "POST",
      headers: { cookie, accept: "application/json" },
    });
    assert.equal(newSessRes.status, 201);
    const { id: sessId } = (await newSessRes.json()) as { id: string };

    const renameRes = await fetch(`${base}/api/sessions/${sessId}`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ title: "Metrics Polish" }),
    });
    assert.equal(renameRes.status, 200);
    assert.equal(((await renameRes.json()) as { title: string }).title, "Metrics Polish");

    const badRename = await fetch(`${base}/api/sessions/${sessId}`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ title: "   " }),
    });
    assert.equal(badRename.status, 400);

    const logoutRes = await fetch(`${base}/logout`, { method: "POST", headers: { cookie }, redirect: "manual" });
    assert.equal(logoutRes.status, 303);

    const verifyRevoked = await fetch(`${base}/internal/auth/verify`, { headers: { cookie } });
    assert.equal(verifyRevoked.status, 401);
  } finally {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("deriveSessionTitle and groupMessagesWithTools handle markdown and tool runs", () => {
  assert.equal(deriveSessionTitle("  # Check   metrics   latency\nmore"), "Check metrics latency more");
  assert.equal(deriveSessionTitle("   "), "New Session");
  assert.equal(
    deriveSessionTitle("Please inspect the entire codebase and suggest a clean mobile layout fix").endsWith("…"),
    true,
  );

  const grouped = groupMessagesWithTools([
    { seq: 1, role: "user", content: "hi" },
    { seq: 2, role: "tool", tool_name: "read_file", content: 'Tool result (read_file):\n{"path":"kernel/ui/pages.ts"}' },
    { seq: 3, role: "tool", tool_name: "git_commit", content: "Tool error (git_commit): path_not_evolvable:plans/" },
    { seq: 4, role: "assistant", content: "Done." },
    { seq: 5, role: "tool", tool_name: "approval_outcome", content: "✓ Approved and executed `deploy_app` on `chronos`." },
  ]);
  assert.equal(grouped.messages.length, 3);
  assert.equal(grouped.messages[1]?.tools?.length, 2);
  assert.equal(grouped.messages[1]?.tools?.[0]?.ok, true);
  assert.equal(grouped.messages[1]?.tools?.[0]?.label, "✓ read_file kernel/ui/pages.ts");
  assert.equal(grouped.messages[1]?.tools?.[1]?.ok, false);
  assert.equal(grouped.messages[2]?.role, "assistant");
  assert.equal(grouped.messages[2]?.content, "✓ Approved and executed `deploy_app` on `chronos`.");
  assert.equal(grouped.trailingTools.length, 0);
});

test("app stop/restart updates registry status and GET / reconciles live deployer state", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sunday-app-state-"));
  const regPath = path.join(tmp, "registry.json");
  fs.writeFileSync(
    regPath,
    JSON.stringify({
      apps: {
        demo: {
          name: "demo",
          title: "Demo App",
          repo_url: "https://github.com/org/sunday-app-demo",
          visibility: "public",
          commit_sha: "abc1234",
          route: "/apps/demo/",
          status: "running",
          resources: { memory_mb: 256, cpus: 0.5 },
          llm: { enabled: false, allowed_models: [], max_rpm: 0, daily_budget_usd: 0 },
        },
      },
    }),
  );

  let liveState = "running";
  const fakeDeployer = http.createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.method === "POST" && req.url === "/v1/apps/demo/stop") {
      liveState = "exited";
      res.end(JSON.stringify({ ok: true, status: "stopped" }));
      return;
    }
    if (req.method === "POST" && req.url === "/v1/apps/demo/restart") {
      liveState = "running";
      res.end(JSON.stringify({ ok: true, status: "running" }));
      return;
    }
    if (req.method === "GET" && req.url === "/v1/stats") {
      res.end(JSON.stringify({ containers: [{ app: "demo", container: "sunday-app-demo", state: liveState, status: liveState, cpu_percent: 0, memory_mb: 10, memory_limit_mb: 256, pids: 1 }] }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ ok: false }));
  });
  await new Promise<void>((resolve) => fakeDeployer.listen(0, "127.0.0.1", resolve));
  const depAddr = fakeDeployer.address();
  assert(depAddr && typeof depAddr === "object");

  const app = createKernelApp({
    port: 0,
    dbPath: path.join(tmp, "kernel.sqlite"),
    uploadsDir: path.join(tmp, "uploads"),
    registryPath: regPath,
    docsDir: path.join(tmp, "docs"),
    appsWorkspaceDir: path.join(tmp, "apps"),
    stagingDir: path.join(tmp, "staging"),
    sentinelUrl: "http://127.0.0.1:9",
    sentinelToken: "tok",
    deployerUrl: `http://127.0.0.1:${depAddr.port}`,
    deployerToken: "tok",
    jwtSecret: "test-jwt-secret-value-at-least-32-chars-long",
    githubOrg: "org",
    hostProcDir: "/proc",
    hostRootDir: "/",
    staticDir: path.resolve("ui/static"),
    secureCookies: false,
  });
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const addr = app.server.address();
  assert(addr && typeof addr === "object");
  const base = `http://127.0.0.1:${addr.port}`;

  const totpSecret = generateTotpSecret();
  app.auth.upsertUser("owner", "strong-password-123", totpSecret);

  try {
    const loginRes = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "owner", password: "strong-password-123", totp: computeTotpCode(totpSecret) }),
    });
    const cookie = loginRes.headers.get("set-cookie")?.split(";")[0] ?? "";

    // 1. Stop updates registry.json to stopped
    const stopRes = await fetch(`${base}/api/apps/demo/stop`, { method: "POST", headers: { cookie }, redirect: "manual" });
    assert.equal(stopRes.status, 303);
    const afterStop = JSON.parse(fs.readFileSync(regPath, "utf8")) as { apps: Record<string, { status: string }> };
    assert.equal(afterStop.apps.demo?.status, "stopped");

    // 2. Restart updates registry.json back to running
    const restartRes = await fetch(`${base}/api/apps/demo/restart`, { method: "POST", headers: { cookie }, redirect: "manual" });
    assert.equal(restartRes.status, 303);
    const afterRestart = JSON.parse(fs.readFileSync(regPath, "utf8")) as { apps: Record<string, { status: string }> };
    assert.equal(afterRestart.apps.demo?.status, "running");

    // 3. GET / reconciles exited container state even when registry.json says running
    liveState = "exited";
    const homeRes = await fetch(`${base}/`, { headers: { cookie } });
    assert.equal(homeRes.status, 200);
    const homeHtml = await homeRes.text();
    assert.match(homeHtml, /stopped/);

    // 4. Archive and unarchive session reflected in /chat bootstrap data
    const createSess = await fetch(`${base}/api/sessions`, { method: "POST", headers: { cookie }, redirect: "manual" });
    assert.equal(createSess.status, 303);
    const loc = createSess.headers.get("location") ?? "";
    const sid = new URL(loc, base).searchParams.get("session") ?? "";
    assert.ok(sid);

    const archRes = await fetch(`${base}/api/sessions/${encodeURIComponent(sid)}/archive`, { method: "POST", headers: { cookie }, redirect: "manual" });
    assert.equal(archRes.status, 303);
    const chatAfterArch = await (await fetch(`${base}/chat`, { headers: { cookie } })).text();
    assert.match(chatAfterArch, /"archivedSessions":\[\{"id":"[^"]+","title":"New Session","archived":1\}\]/);
    assert.match(chatAfterArch, /Show archived/);

    const unarchRes = await fetch(`${base}/api/sessions/${encodeURIComponent(sid)}/unarchive`, { method: "POST", headers: { cookie }, redirect: "manual" });
    assert.equal(unarchRes.status, 303);
    const chatAfterUnarch = await (await fetch(`${base}/chat`, { headers: { cookie } })).text();
    assert.match(chatAfterUnarch, /"archivedSessions":\[\]/);
  } finally {
    await app.close();
    await new Promise<void>((resolve) => fakeDeployer.close(() => resolve()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
