import "server-only";
import { NextResponse } from "next/server";
import { ApiAuthError } from "./service";

export const NO_STORE = { "Cache-Control": "no-store" };

/** Error answers of the inventory API routes: 401/403 with WWW-Authenticate (RFC 6750), anything else 500. */
export function apiError(e: unknown): NextResponse {
  if (e instanceof ApiAuthError) {
    const challenge = e.status === 401 ? 'Bearer realm="spoolfree-inventory"' : 'Bearer realm="spoolfree-inventory", error="insufficient_scope", scope="inventory:read"';
    return NextResponse.json({ error: e.message }, { status: e.status, headers: { ...NO_STORE, "WWW-Authenticate": challenge } });
  }
  console.error("inventory api error", e);
  return NextResponse.json({ error: "internal error" }, { status: 500, headers: NO_STORE });
}
