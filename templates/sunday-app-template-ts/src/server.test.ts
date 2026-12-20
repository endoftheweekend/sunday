import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAppServer, normalizeBasePath, openStorage, url } from "./server.js";

test("normalizeBasePath and url() helper", () => {
  assert.equal(normalizeBasePath(undefined), "");
  assert.equal(normalizeBasePath("/"), "");
  assert.equal(normalizeBasePath("/apps/demo/"), "/apps/demo");
  assert.equal(normalizeBasePath("apps/demo"), "/apps/demo");

  assert.equal(url("/api/status", ""), "/api/status");
  assert.equal(url("api/status", ""), "/api/status");
  assert.equal(url("/api/status", "/apps/demo"), "/apps/demo/api/status");
  assert.equal(url("styles.css", "/apps/demo"), "/apps/demo/styles.css");
});

test("healthz, status, and BASE_PATH HTML rendering", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sunday-tpl-ts-"));
  const storage = openStorage(dir);
  const server = createAppServer(
    { port: 0, basePath: "/apps/demo", storageDir: dir, appName: "demo" },
    storage,
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert(addr && typeof addr === "object");
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const hz = await fetch(`${baseUrl}/healthz`);
    assert.equal(hz.status, 200);
    const hzJson = await hz.json() as { ok: boolean; app: string };
    assert.equal(hzJson.ok, true);

    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /href="\/apps\/demo\/api\/status"/);
    assert.match(html, /href="\/apps\/demo\/healthz"/);
    assert.match(html, /const BASE_PATH = "\/apps\/demo"/);

    const notFound = await fetch(`${baseUrl}/missing`);
    assert.equal(notFound.status, 404);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    storage.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
