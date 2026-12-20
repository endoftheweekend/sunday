import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createKernelApp } from "./server.js";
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

    const logoutRes = await fetch(`${base}/logout`, { method: "POST", headers: { cookie }, redirect: "manual" });
    assert.equal(logoutRes.status, 303);

    const verifyRevoked = await fetch(`${base}/internal/auth/verify`, { headers: { cookie } });
    assert.equal(verifyRevoked.status, 401);
  } finally {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
