import crypto from "node:crypto";
import type { KernelDB } from "../db/index.js";

const ARGON_MEMORY = 65536;
const ARGON_PASSES = 3;
const ARGON_PARALLELISM = 1;
const ARGON_TAG_LEN = 32;
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function hashPassword(password: string): string {
  const nonce = crypto.randomBytes(16);
  const key = crypto.argon2Sync("argon2id", {
    message: password,
    nonce,
    parallelism: ARGON_PARALLELISM,
    tagLength: ARGON_TAG_LEN,
    memory: ARGON_MEMORY,
    passes: ARGON_PASSES,
  });
  const saltB64 = nonce.toString("base64").replace(/=+$/, "");
  const hashB64 = key.toString("base64").replace(/=+$/, "");
  return `$argon2id$v=19$m=${ARGON_MEMORY},t=${ARGON_PASSES},p=${ARGON_PARALLELISM}$${saltB64}$${hashB64}`;
}

export function verifyPassword(password: string, encoded: string): boolean {
  const parts = encoded.split("$");
  if (parts.length !== 6 || parts[1] !== "argon2id") return false;
  const params = parts[3] ?? "";
  const saltB64 = parts[4] ?? "";
  const expectedB64 = parts[5] ?? "";
  const mMatch = /m=(\d+)/.exec(params);
  const tMatch = /t=(\d+)/.exec(params);
  const pMatch = /p=(\d+)/.exec(params);
  if (!mMatch || !tMatch || !pMatch) return false;

  const nonce = Buffer.from(saltB64, "base64");
  const expected = Buffer.from(expectedB64, "base64");
  const derived = crypto.argon2Sync("argon2id", {
    message: password,
    nonce,
    memory: Number(mMatch[1]),
    passes: Number(tMatch[1]),
    parallelism: Number(pMatch[1]),
    tagLength: expected.length,
  });
  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
}

export function generateTotpSecret(byteLen = 20): string {
  const bytes = crypto.randomBytes(byteLen);
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function computeTotpCode(secretBase32: string, timestampMs = Date.now(), stepSec = 30): string {
  const counter = Math.floor(timestampMs / 1000 / stepSec);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const key = base32Decode(secretBase32);
  const digest = crypto.createHmac("sha1", key).update(msg).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
  const code =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    (((digest[offset + 1] ?? 0) & 0xff) << 16) |
    (((digest[offset + 2] ?? 0) & 0xff) << 8) |
    ((digest[offset + 3] ?? 0) & 0xff);
  return String(code % 1_000_000).padStart(6, "0");
}

export function verifyTotp(secretBase32: string, code: string, timestampMs = Date.now(), windowSteps = 1): boolean {
  const normalized = code.trim();
  if (!/^\d{6}$/.test(normalized)) return false;
  const provided = Buffer.from(normalized);
  for (let delta = -windowSteps; delta <= windowSteps; delta++) {
    const expected = Buffer.from(computeTotpCode(secretBase32, timestampMs + delta * 30_000));
    if (crypto.timingSafeEqual(provided, expected)) return true;
  }
  return false;
}

export interface JwtPayload {
  sub: string;
  username: string;
  jti: string;
  iat: number;
  exp: number;
}

export function signJwt(
  subject: { id: string; username: string },
  secret: string,
  ttlSec = 86_400,
  nowSec = Math.floor(Date.now() / 1000),
): { token: string; payload: JwtPayload } {
  const payload: JwtPayload = {
    sub: subject.id,
    username: subject.username,
    jti: crypto.randomUUID(),
    iat: nowSec,
    exp: nowSec + ttlSec,
  };
  const headerB64 = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const unsigned = `${headerB64}.${payloadB64}`;
  const sig = crypto.createHmac("sha256", secret).update(unsigned).digest("base64url");
  return { token: `${unsigned}.${sig}`, payload };
}

export function verifyJwt(token: string, secret: string, nowSec = Math.floor(Date.now() / 1000)): JwtPayload | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) return null;
  const unsigned = `${headerB64}.${payloadB64}`;
  const expectedSig = crypto.createHmac("sha256", secret).update(unsigned).digest();
  const actualSig = Buffer.from(sigB64, "base64url");
  if (actualSig.length !== expectedSig.length || !crypto.timingSafeEqual(actualSig, expectedSig)) {
    return null;
  }
  try {
    const header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8")) as { alg?: string };
    if (header.alg !== "HS256") return null;
    const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as JwtPayload;
    if (!payload.sub || !payload.jti || typeof payload.exp !== "number") return null;
    if (payload.exp <= nowSec) return null;
    return payload;
  } catch {
    return null;
  }
}

export const SESSION_COOKIE_NAME = "sunday_session";

export function parseCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    if (k === name) {
      return decodeURIComponent(part.slice(eq + 1).trim());
    }
  }
  return null;
}

export function buildSessionCookie(token: string, maxAgeSec = 86_400, secure = true): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    `Max-Age=${maxAgeSec}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function buildClearSessionCookie(secure = true): string {
  return buildSessionCookie("", 0, secure);
}

export class AuthService {
  constructor(
    private readonly db: KernelDB,
    private readonly jwtSecret: string,
  ) {}

  authenticate(username: string, password: string, totpCode: string): { token: string; payload: JwtPayload } | null {
    const row = this.db
      .prepare("SELECT id, username, password_hash, totp_secret FROM users WHERE username = ?")
      .get(username) as { id: string; username: string; password_hash: string; totp_secret: string } | undefined;
    if (!row) return null;
    if (!verifyPassword(password, row.password_hash)) return null;
    if (!verifyTotp(row.totp_secret, totpCode)) return null;
    return signJwt({ id: row.id, username: row.username }, this.jwtSecret);
  }

  verifyCookieHeader(cookieHeader: string | undefined): JwtPayload | null {
    const tok = parseCookie(cookieHeader, SESSION_COOKIE_NAME);
    if (!tok) return null;
    const payload = verifyJwt(tok, this.jwtSecret);
    if (!payload) return null;
    const revoked = this.db.prepare("SELECT 1 FROM revoked_jtis WHERE jti = ?").get(payload.jti);
    if (revoked) return null;
    return payload;
  }

  revoke(payload: JwtPayload): void {
    this.db
      .prepare("INSERT OR IGNORE INTO revoked_jtis (jti, expires_at) VALUES (?, ?)")
      .run(payload.jti, payload.exp);
  }

  pruneExpiredRevocations(nowSec = Math.floor(Date.now() / 1000)): number {
    const res = this.db.prepare("DELETE FROM revoked_jtis WHERE expires_at <= ?").run(nowSec);
    return Number(res.changes);
  }

  upsertUser(username: string, password: string, totpSecret: string): string {
    const existing = this.db.prepare("SELECT id FROM users WHERE username = ?").get(username) as
      | { id: string }
      | undefined;
    const hash = hashPassword(password);
    if (existing) {
      this.db
        .prepare("UPDATE users SET password_hash = ?, totp_secret = ?, updated_at = datetime('now') WHERE id = ?")
        .run(hash, totpSecret, existing.id);
      return existing.id;
    }
    const id = crypto.randomUUID();
    this.db
      .prepare("INSERT INTO users (id, username, password_hash, totp_secret) VALUES (?, ?, ?, ?)")
      .run(id, username, hash, totpSecret);
    return id;
  }
}

export function hashAppToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function verifyAppTokenHash(token: string, expectedHex: string): boolean {
  const actual = Buffer.from(hashAppToken(token), "hex");
  const expected = Buffer.from(expectedHex, "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}
