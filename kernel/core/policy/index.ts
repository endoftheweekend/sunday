import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const FROZEN_PREFIXES = [
  "kernel/core/",
  "kernel/core",
  "sentinel/",
  "sentinel",
  "deployer/",
  "deployer",
  "nginx/",
  "nginx",
  "scripts/",
  "scripts",
];

const SECRET_REGEXES = [
  /sk-or-v1-[A-Za-z0-9_-]{20,}/g,
  /sk-[A-Za-z0-9_-]{32,}/g,
  /gh[pousr]_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g,
];

export class PolicyError extends Error {
  constructor(
    message: string,
    readonly statusCode = 403,
  ) {
    super(message);
    this.name = "PolicyError";
  }
}

export function resolveSafePath(allowedRoot: string, userPath: string): string {
  if (!userPath || userPath.includes("\0")) {
    throw new PolicyError("invalid_path");
  }
  const normalizedSegments = userPath.replaceAll("\\", "/").split("/");
  if (normalizedSegments.includes("..")) {
    throw new PolicyError("path_traversal_blocked");
  }
  if (path.isAbsolute(userPath)) {
    throw new PolicyError("absolute_path_blocked");
  }

  const realRoot = fs.realpathSync(allowedRoot);
  const candidate = path.resolve(realRoot, userPath);
  if (candidate !== realRoot && !candidate.startsWith(realRoot + path.sep)) {
    throw new PolicyError("path_escape_blocked");
  }

  // Walk upward to the deepest existing parent so non-existent leaf targets still catch symlink escapes.
  let probe = candidate;
  const missingTail: string[] = [];
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    missingTail.unshift(path.basename(probe));
    probe = parent;
  }
  const realProbe = fs.realpathSync(probe);
  const resolved = missingTail.length > 0 ? path.join(realProbe, ...missingTail) : realProbe;
  if (resolved !== realRoot && !resolved.startsWith(realRoot + path.sep)) {
    throw new PolicyError("symlink_escape_blocked");
  }
  return resolved;
}

export function assertMutableControlRepoPath(relPath: string): void {
  const clean = path.posix.normalize(relPath.replaceAll("\\", "/")).replace(/^\/+/, "");
  if (clean.startsWith("..") || clean.includes("/../")) {
    throw new PolicyError("path_traversal_blocked");
  }
  for (const frozen of FROZEN_PREFIXES) {
    if (clean === frozen || clean.startsWith(frozen.endsWith("/") ? frozen : `${frozen}/`)) {
      throw new PolicyError(`frozen_core_blocked:${clean}`);
    }
  }
  const allowedEvolvable =
    clean.startsWith("kernel/ui/") ||
    clean.startsWith("kernel/features/") ||
    ((clean.startsWith("docs/") || clean.startsWith("plans/")) && clean.endsWith(".md"));
  if (!allowedEvolvable) {
    throw new PolicyError(`path_not_evolvable:${clean}`);
  }
}

export function computeDiffSha256(content: string): string {
  return crypto.createHash("sha256").update(content, "utf8").digest("hex");
}

export function verifyDiffSha256(expectedHex: string, actualContent: string): void {
  const actualHex = computeDiffSha256(actualContent);
  const a = Buffer.from(actualHex, "hex");
  const b = Buffer.from(expectedHex, "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new PolicyError("diff_hash_mismatch", 409);
  }
}

export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJson(obj[k])}`).join(",")}}`;
}

export function computePayloadSha256(payload: Record<string, unknown>): string {
  return crypto.createHash("sha256").update(canonicalizeJson(payload), "utf8").digest("hex");
}

export function verifyPayloadSha256(expectedHex: string, payload: Record<string, unknown>): void {
  if (!expectedHex) return;
  const actualHex = computePayloadSha256(payload);
  const a = Buffer.from(actualHex, "hex");
  const b = Buffer.from(expectedHex, "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new PolicyError("payload_hash_mismatch", 409);
  }
}

export function redactSecrets(input: string, extraSecrets: string[] = []): string {
  let out = input;
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 6) {
      out = out.replaceAll(secret, "[REDACTED]");
    }
  }
  for (const rx of SECRET_REGEXES) {
    out = out.replace(rx, "[REDACTED]");
  }
  return out;
}
