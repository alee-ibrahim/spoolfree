import { randomToken, sha256Hex } from "../crypto/signing";
import { API_TOKEN_SCOPES, type ApiTokenScope } from "../db/schema";

/**
 * Read-only API tokens for the printer inventory (0.9.7), pure parts: format, hashing, the checks a presented token
 * must pass, and when a use is recorded. Like agent machine tokens, only the SHA-256 is stored.
 *
 * A token is "sfi_" + 43 base64url characters (32 random bytes). The prefix lets secret scanners and people recognise
 * it, and lets the API refuse other bearer tokens (agent machine tokens, sync or metrics tokens) without a lookup.
 */

export const API_TOKEN_PREFIX = "sfi_";
const TOKEN_RE = /^sfi_[A-Za-z0-9_-]{43}$/;
/** Shown in the UI so admins can tell tokens apart ("sfi_" + 4 characters). */
export const TOKEN_PREFIX_SHOWN = API_TOKEN_PREFIX.length + 4;
/** lastUsedAt is written at most this often per token (unless the address changes). */
export const LAST_USED_INTERVAL_MS = 60_000;
export const TOKEN_NAME_MAX = 100;
export const TOKEN_DESCRIPTION_MAX = 500;

export function newApiToken(): { token: string; hash: string; prefix: string } {
  const token = API_TOKEN_PREFIX + randomToken(32);
  return { token, hash: hashApiToken(token), prefix: token.slice(0, TOKEN_PREFIX_SHOWN) };
}

export function hashApiToken(token: string): string {
  return sha256Hex(token);
}

export function isApiTokenFormat(token: string): boolean {
  return TOKEN_RE.test(token);
}

/** The API token in an Authorization header ("Bearer sfi_..."); null when absent or not of this format. */
export function apiTokenFromHeader(header: string | null | undefined): string | null {
  if (!header) return null;
  const m = /^bearer\s+(\S+)\s*$/i.exec(header.trim());
  if (!m) return null;
  return isApiTokenFormat(m[1]) ? m[1] : null;
}

export interface ApiTokenRowLike {
  scopes: string[];
  revokedAt: Date | null;
}

export type TokenCheck = { ok: true } | { ok: false; status: 401 | 403; error: string };

/** Whether a stored token (null: no token with that hash) may be used for `scope`. */
export function checkApiToken(row: ApiTokenRowLike | null | undefined, scope: ApiTokenScope): TokenCheck {
  if (!row) return { ok: false, status: 401, error: "unknown or revoked API token" };
  if (row.revokedAt) return { ok: false, status: 401, error: "unknown or revoked API token" };
  if (!Array.isArray(row.scopes) || !row.scopes.includes(scope)) return { ok: false, status: 403, error: `token lacks scope ${scope}` };
  return { ok: true };
}

/** Only known scopes, each once; an empty or unknown list is refused (throws). */
export function parseScopes(v: unknown): ApiTokenScope[] {
  const list = Array.isArray(v) ? v : [v];
  const out = [...new Set(list.map(String))];
  if (!out.length) throw new Error("a token needs a scope");
  for (const s of out) if (!(API_TOKEN_SCOPES as readonly string[]).includes(s)) throw new Error(`unknown scope ${s}`);
  return out as ApiTokenScope[];
}

/** Record a use when none is recorded, the last one is older than LAST_USED_INTERVAL_MS, or the address changed. */
export function shouldRecordUse(row: { lastUsedAt: Date | null; lastUsedIp: string | null }, now: Date, ip: string | null): boolean {
  if (!row.lastUsedAt) return true;
  if ((ip ?? null) !== (row.lastUsedIp ?? null)) return true;
  return now.getTime() - row.lastUsedAt.getTime() >= LAST_USED_INTERVAL_MS;
}

/**
 * First X-Forwarded-For address (set by the ingress or gateway), else X-Real-IP; null when neither. Informational only:
 * a client that reaches the server directly can set these headers. (Same rule as the local login's clientIp.)
 */
export function requestIp(headers: Headers): string | null {
  const xff = headers.get("x-forwarded-for");
  const ip = xff?.split(",")[0]?.trim() || headers.get("x-real-ip")?.trim();
  return ip && ip.length <= 64 ? ip : null;
}
