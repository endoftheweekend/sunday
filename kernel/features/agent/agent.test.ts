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
  buildApprovalGraph,
  createApprovalRecord,
  executeApprovedProposal,
  resumeApprovalGraph,
  searchHistoryFts,
  triageDocs,
} from "./graph.js";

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
