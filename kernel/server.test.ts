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
    assert.match(homeHtml, /Metrics/);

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
