import "server-only";
import { and, count, desc, eq, isNull, type Column } from "drizzle-orm";
import { db, schema } from "../db";
import type { ApiToken, ApiTokenScope } from "../db/schema";
import { audit } from "../service";
import type { InventorySource } from "./printer";
import { apiTokenFromHeader, checkApiToken, hashApiToken, newApiToken, requestIp, shouldRecordUse, TOKEN_DESCRIPTION_MAX, TOKEN_NAME_MAX } from "./tokens";

/** The database side of the inventory API (0.9.7): token checks, token management and the printer read. */

export class ApiAuthError extends Error {
  constructor(
    message: string,
    public status: 401 | 403 = 401,
  ) {
    super(message);
  }
}

/**
 * Authenticates an inventory API request: "Authorization: Bearer sfi_..." -> api_tokens row by SHA-256 -> not revoked
 * and carrying `scope`. Records the use (at most once a minute per token). Agent, sync and metrics tokens never match:
 * they are not of this format and are not in this table.
 */
export async function authenticateApiToken(req: Request, scope: ApiTokenScope): Promise<ApiToken> {
  const token = apiTokenFromHeader(req.headers.get("authorization"));
  if (!token) throw new ApiAuthError("missing or malformed API token");
  const [row] = await db().select().from(schema.apiTokens).where(eq(schema.apiTokens.tokenHash, hashApiToken(token))).limit(1);
  const check = checkApiToken(row, scope);
  if (!check.ok) throw new ApiAuthError(check.error, check.status);
  const now = new Date();
  const ip = requestIp(req.headers);
  if (shouldRecordUse(row, now, ip)) {
    await db()
      .update(schema.apiTokens)
      .set({ lastUsedAt: now, lastUsedIp: ip })
      .where(eq(schema.apiTokens.id, row.id))
      .catch((e) => console.warn(`[spoolfree] api token last use: ${(e as Error).message}`));
  }
  return row;
}

export async function listApiTokens(): Promise<ApiToken[]> {
  return db().select().from(schema.apiTokens).orderBy(desc(schema.apiTokens.createdAt));
}

export type CreateTokenResult = { ok: true; token: string; row: ApiToken } | { ok: false; error: string };

/** Creates an inventory:read token; the plain token is returned once and never stored. Audit-logged. */
export async function createApiToken(actor: string, input: { name: string; description?: string | null }): Promise<CreateTokenResult> {
  const name = input.name.trim();
  const description = input.description?.trim() || null;
  if (!name) return { ok: false, error: "Name is required" };
  if (name.length > TOKEN_NAME_MAX) return { ok: false, error: `Name is longer than ${TOKEN_NAME_MAX} characters` };
  if (description && description.length > TOKEN_DESCRIPTION_MAX) return { ok: false, error: `Description is longer than ${TOKEN_DESCRIPTION_MAX} characters` };
  if (/[\x00-\x1f\x7f]/.test(name)) return { ok: false, error: "Name has control characters" };
  const t = newApiToken();
  const scopes: ApiTokenScope[] = ["inventory:read"];
  const [row] = await db().insert(schema.apiTokens).values({ name, description, tokenHash: t.hash, tokenPrefix: t.prefix, scopes, createdBy: actor }).returning();
  await audit(actor, "api_token.create", "api_token", row.id, { name, scopes, prefix: t.prefix });
  return { ok: true, token: t.token, row };
}

/** Revokes a token (it stops working at once). Audit-logged; revoking twice changes nothing. */
export async function revokeApiToken(actor: string, id: string): Promise<boolean> {
  const [row] = await db()
    .update(schema.apiTokens)
    .set({ revokedAt: new Date(), revokedBy: actor })
    .where(and(eq(schema.apiTokens.id, id), isNull(schema.apiTokens.revokedAt)))
    .returning();
  if (!row) return false;
  await audit(actor, "api_token.revoke", "api_token", row.id, { name: row.name, prefix: row.tokenPrefix });
  return true;
}

/** Everything the inventory API shows, for all printers or one (id). Small: one query per table. */
export async function loadInventory(id?: string): Promise<InventorySource[]> {
  const d = db();
  const p = schema.printers;
  const printers = await d
    .select({
      id: p.id,
      name: p.name,
      host: p.host,
      port: p.port,
      ippPath: p.ippPath,
      useTls: p.useTls,
      location: p.location,
      model: p.model,
      deviceId: p.deviceId,
      deviceUuid: p.deviceUuid,
      macAddresses: p.macAddresses,
      serialNumber: p.serialNumber,
      serialNumberSource: p.serialNumberSource,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
      inventoryChangedAt: p.inventoryChangedAt,
    })
    .from(p)
    .where(id ? eq(p.id, id) : undefined);
  if (!printers.length) return [];
  const only = (col: Column) => (id ? eq(col, id) : undefined);
  const s = schema.printerStatus;
  const o = schema.computerOverrides;
  const [statuses, assignments, overrides] = await Promise.all([
    d
      .select({
        printerId: s.printerId,
        online: s.online,
        state: s.state,
        stateReasons: s.stateReasons,
        pageCount: s.pageCount,
        pageCountAt: s.pageCountAt,
        lastSeen: s.lastSeen,
        lastPolledAt: s.lastPolledAt,
        changedAt: s.changedAt,
      })
      .from(s)
      .where(only(s.printerId)),
    d.select({ printerId: schema.ouAssignments.printerId, ouDn: schema.ouAssignments.ouDn }).from(schema.ouAssignments).where(only(schema.ouAssignments.printerId)),
    d.select({ printerId: o.printerId, action: o.action, n: count() }).from(o).where(only(o.printerId)).groupBy(o.printerId, o.action),
  ]);
  const statusBy = new Map(statuses.map((r) => [r.printerId, r]));
  const ousBy = new Map<string, string[]>();
  for (const a of assignments) ousBy.set(a.printerId, [...(ousBy.get(a.printerId) ?? []), a.ouDn]);
  const ovBy = new Map<string, { add: number; block: number }>();
  for (const r of overrides) {
    const v = ovBy.get(r.printerId) ?? { add: 0, block: 0 };
    if (r.action === "add" || r.action === "block") v[r.action] += Number(r.n);
    ovBy.set(r.printerId, v);
  }
  return printers.map((printer) => ({
    printer,
    status: statusBy.get(printer.id) ?? null,
    ouDns: ousBy.get(printer.id) ?? [],
    overrides: ovBy.get(printer.id) ?? { add: 0, block: 0 },
  }));
}
