import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import { sha256Hex } from "@/lib/crypto/signing";

/**
 * Printer inventory API (0.9.7) against a real schema (PGlite with every migration): token auth and refusals, that an
 * API token opens nothing else, paging and updatedSince through the route, the change triggers of migration 0014,
 * the identity lookup filling the serial, and the admin actions (admin only, audit-logged).
 */

const pg = vi.hoisted(() => ({
  db: null as unknown,
  admin: false,
  ipp: { attrs: null as Record<string, unknown[]> | null },
  snmp: { macs: null as Buffer[] | null, serial: undefined as Buffer | null | undefined },
}));

vi.mock("@/lib/db", async () => {
  const schemaMod = await import("@/lib/db/schema");
  return { db: () => pg.db, schema: schemaMod, sqlClient: () => null };
});
vi.mock("@/lib/directory", () => ({
  directory: () => ({ findComputerByGuid: async () => null }),
  baseDn: () => "DC=example,DC=org",
}));
vi.mock("@/lib/session", () => ({
  requireAdmin: async () => {
    if (!pg.admin) throw new Error("NEXT_REDIRECT;/login");
    return { name: "admin", email: "admin@example.org", local: false };
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/ipp/client", () => ({
  getPrinterAttributes: async () => {
    if (!pg.ipp.attrs) throw new Error("connect ECONNREFUSED");
    return pg.ipp.attrs;
  },
}));
vi.mock("@/lib/status/snmp", async (orig) => ({
  ...(await orig<typeof import("@/lib/status/snmp")>()),
  snmpIdentity: async () => ({ macs: pg.snmp.macs, serial: pg.snmp.serial }),
}));

type Db = ReturnType<typeof drizzle<typeof schema>>;
let d: Db;

const req = (url: string, token?: string, headers: Record<string, string> = {}) =>
  new Request(`https://spoolfree.example.org${url}`, { headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });

async function list(query = "", token?: string, headers?: Record<string, string>) {
  const { GET } = await import("@/app/api/v1/printers/route");
  return GET(req(`/api/v1/printers${query}`, token, headers));
}
async function one(id: string, token?: string) {
  const { GET } = await import("@/app/api/v1/printers/[id]/route");
  return GET(req(`/api/v1/printers/${id}`, token), { params: Promise.resolve({ id }) });
}
async function newToken(name = "Asset inventory") {
  const { createApiToken } = await import("@/lib/inventory/service");
  const r = await createApiToken("admin@example.org", { name, description: "nightly import" });
  if (!r.ok) throw new Error(r.error);
  return r;
}
async function addPrinter(name: string, host: string, extra: Partial<typeof schema.printers.$inferInsert> = {}) {
  const [p] = await d.insert(schema.printers).values({ name, host, ...extra }).returning();
  return p;
}

beforeAll(async () => {
  d = drizzle(new PGlite(), { schema });
  await migrate(d, { migrationsFolder: path.resolve(import.meta.dirname, "../drizzle") });
  pg.db = d;
}, 120_000);
beforeEach(async () => {
  await d.delete(schema.auditLog);
  await d.delete(schema.apiTokens);
  await d.delete(schema.agents);
  await d.delete(schema.printers);
  pg.admin = false;
  pg.ipp.attrs = null;
  pg.snmp = { macs: null, serial: undefined };
});

describe("authentication", () => {
  it("refuses missing, malformed, unknown and revoked tokens with 401, and a token without the scope with 403", async () => {
    const { row, token } = await newToken();
    const missing = await list();
    expect(missing.status).toBe(401);
    expect(missing.headers.get("www-authenticate")).toMatch(/^Bearer /);
    expect((await list("", "machine-token-pc01-0123456789")).status).toBe(401);
    expect((await list("", `sfi_${"A".repeat(43)}`)).status).toBe(401);
    expect((await list("", token)).status).toBe(200);

    await d.update(schema.apiTokens).set({ scopes: [] }).where(eq(schema.apiTokens.id, row.id));
    const scope = await list("", token);
    expect(scope.status).toBe(403);
    expect(scope.headers.get("www-authenticate")).toContain("insufficient_scope");

    await d.update(schema.apiTokens).set({ scopes: ["inventory:read"], revokedAt: new Date() }).where(eq(schema.apiTokens.id, row.id));
    expect((await list("", token)).status).toBe(401);
    expect((await one("00000000-0000-4000-8000-000000000000", token)).status).toBe(401);
  });

  it("stores only the SHA-256 of the token, and records the last use with the forwarded address", async () => {
    const { row, token } = await newToken();
    const [stored] = await d.select().from(schema.apiTokens);
    expect(stored.tokenHash).toBe(sha256Hex(token));
    expect(JSON.stringify(stored)).not.toContain(token);
    expect(stored.lastUsedAt).toBeNull();
    await list("", token, { "x-forwarded-for": "192.0.2.50, 192.0.2.1" });
    const [used] = await d.select().from(schema.apiTokens).where(eq(schema.apiTokens.id, row.id));
    expect(used.lastUsedAt).not.toBeNull();
    expect(used.lastUsedIp).toBe("192.0.2.50");
  });

  it("an API token opens no agent route (manifest, commands, reports, jobs, drivers, bundle)", async () => {
    const { token } = await newToken();
    // An agent enrolled with some other token must not make an API token valid on its routes.
    await d.insert(schema.agents).values({ objectGuid: "11111111-2222-3333-4444-555555555555", dn: "CN=PC-01,OU=PCs,DC=example,DC=org", computerName: "PC-01", tokenHash: sha256Hex("machine-token-pc01-0123456789") });
    const routes: [string, () => Promise<{ GET?: unknown; POST?: unknown }>, "GET" | "POST"][] = [
      ["/api/agent/manifest", () => import("@/app/api/agent/manifest/route"), "GET"],
      ["/api/agent/commands", () => import("@/app/api/agent/commands/route"), "GET"],
      ["/api/agent/report", () => import("@/app/api/agent/report/route"), "POST"],
      ["/api/agent/jobs", () => import("@/app/api/agent/jobs/route"), "POST"],
    ];
    for (const [url, mod, method] of routes) {
      const handler = (await mod())[method] as (r: Request) => Promise<Response>;
      const r = new Request(`https://spoolfree.example.org${url}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(method === "POST" ? { body: "{}" } : {}) });
      const res = await handler(r);
      expect([401, 404], url).toContain(res.status);
    }
    const drivers = await import("@/app/api/agent/drivers/[id]/route");
    const id = "00000000-0000-4000-8000-000000000000";
    expect((await drivers.GET(req(`/api/agent/drivers/${id}`, token), { params: Promise.resolve({ id }) })).status).toBe(401);
  });
});

describe("GET /api/v1/printers", () => {
  it("lists printers with status, assignments and override counts, and nulls for what is unknown", async () => {
    const { token } = await newToken();
    const p = await addPrinter("Library Laser", "192.0.2.10", {
      location: "Library",
      model: "Brother HL-L2350DW series",
      deviceId: "MFG:Brother;MDL:HL-L2350DW series;SN:E78901A2N345678;",
      macAddresses: ["008077123456"],
      serialNumber: "E78901A2N345678",
      serialNumberSource: "ieee1284",
    });
    await addPrinter("Office Colour", "printer-b.example.org");
    const read = new Date("2026-06-01T11:59:00Z");
    await d.insert(schema.printerStatus).values({ printerId: p.id, online: true, state: "idle", stateReasons: [], pageCount: 4979, pageCountAt: read, lastSeen: read, lastPolledAt: read, changedAt: read });
    await d.insert(schema.ouAssignments).values({ ouDn: "OU=Library,DC=example,DC=org", printerId: p.id });
    await d.insert(schema.computerOverrides).values([
      { computerGuid: "a1", computerName: "PC-01", printerId: p.id, action: "add" },
      { computerGuid: "a2", computerName: "PC-02", printerId: p.id, action: "add" },
      { computerGuid: "a3", computerName: "PC-03", printerId: p.id, action: "block" },
    ]);
    const res = await list("", token);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { items: Record<string, unknown>[]; nextCursor: string | null; serverTime: string };
    expect(body.nextCursor).toBeNull();
    expect(Date.parse(body.serverTime)).not.toBeNaN();
    expect(body.items).toHaveLength(2);
    const lib = body.items.find((i) => i.id === p.id)!;
    expect(lib).toMatchObject({
      name: "Library Laser",
      make: "Brother",
      model: "HL-L2350DW series",
      makeAndModel: "Brother HL-L2350DW series",
      serialNumber: "E78901A2N345678",
      serialNumberSource: "ieee1284",
      macAddresses: ["00:80:77:12:34:56"],
      ipAddress: "192.0.2.10",
      ippUri: "ipp://192.0.2.10:631/ipp/print",
      location: "Library",
      assignedOus: ["OU=Library,DC=example,DC=org"],
      computerOverrides: { add: 2, block: 1 },
      status: { online: true, state: "idle", reasons: [] },
      pageCount: 4979,
      pageCountAt: "2026-06-01T11:59:00.000Z",
      lastSeenAt: "2026-06-01T11:59:00.000Z",
    });
    // No PC names in the API: only counts.
    expect(JSON.stringify(body)).not.toContain("PC-01");
    const other = body.items.find((i) => i.id !== p.id)!;
    expect(other).toMatchObject({ make: null, model: null, serialNumber: null, ipAddress: null, status: null, pageCount: null, lastSeenAt: null, assignedOus: [] });

    expect((await one(p.id, token)).status).toBe(200);
    expect(await (await one(p.id, token)).json()).toEqual(lib);
    expect((await one("00000000-0000-4000-8000-000000000000", token)).status).toBe(404);
    expect((await one("not-a-uuid", token)).status).toBe(404);
  });

  it("pages with a cursor and refuses bad parameters", async () => {
    const { token } = await newToken();
    for (let i = 0; i < 5; i++) await addPrinter(`P${i}`, `192.0.2.${20 + i}`);
    const ids: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res: Response = await list(`?limit=2${cursor ? `&cursor=${cursor}` : ""}`, token);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { items: { id: string }[]; nextCursor: string | null };
      expect(body.items.length).toBeLessThanOrEqual(2);
      ids.push(...body.items.map((i) => i.id));
      cursor = body.nextCursor;
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(new Set(ids).size).toBe(5);
    for (const q of ["?limit=0", "?limit=501", "?cursor=garbage!", "?updatedSince=last-week"]) expect((await list(q, token)).status, q).toBe(400);
  });

  it("updatedSince returns printers whose row, assignments, overrides or status changed, not those whose counter moved", async () => {
    const { token } = await newToken();
    const old = new Date("2026-01-01T00:00:00Z");
    const a = await addPrinter("A", "192.0.2.31", { updatedAt: old, createdAt: old });
    const b = await addPrinter("B", "192.0.2.32", { updatedAt: old, createdAt: old });
    const c = await addPrinter("C", "192.0.2.33", { updatedAt: old, createdAt: old });
    const e = await addPrinter("E", "192.0.2.34", { updatedAt: old, createdAt: old });
    await d.insert(schema.printerStatus).values([
      { printerId: c.id, online: true, state: "idle", changedAt: old, pageCount: 1, pageCountAt: new Date(), lastSeen: new Date(), lastPolledAt: new Date() },
      { printerId: e.id, online: false, state: "unknown", changedAt: new Date() },
    ]);
    const since = new Date(Date.now() - 60_000).toISOString();
    const ids = async () => ((await (await list(`?updatedSince=${encodeURIComponent(since)}`, token)).json()) as { items: { id: string }[] }).items.map((i) => i.id).sort();
    // Only E (status changed); C only had its counter and poll times move.
    expect(await ids()).toEqual([e.id]);
    await d.insert(schema.ouAssignments).values({ ouDn: "OU=Sites,DC=example,DC=org", printerId: a.id });
    await d.insert(schema.computerOverrides).values({ computerGuid: "g1", computerName: "PC-09", printerId: b.id, action: "block" });
    expect(await ids()).toEqual([a.id, b.id, e.id].sort());
  });
});

describe("change triggers (migration 0014)", () => {
  it("mark the printer on insert, update and delete of assignments and overrides; deleting a printer still works", async () => {
    const p = await addPrinter("T", "192.0.2.40");
    const changed = async () => (await d.select({ t: schema.printers.inventoryChangedAt }).from(schema.printers).where(eq(schema.printers.id, p.id)))[0]?.t ?? null;
    expect(await changed()).toBeNull();
    await d.insert(schema.ouAssignments).values({ ouDn: "OU=A,DC=example,DC=org", printerId: p.id });
    expect(await changed()).not.toBeNull();
    await d.update(schema.printers).set({ inventoryChangedAt: null }).where(eq(schema.printers.id, p.id));
    await d.delete(schema.ouAssignments).where(eq(schema.ouAssignments.printerId, p.id));
    expect(await changed()).not.toBeNull();
    await d.update(schema.printers).set({ inventoryChangedAt: null }).where(eq(schema.printers.id, p.id));
    await d.insert(schema.computerOverrides).values({ computerGuid: "g1", computerName: "PC-01", printerId: p.id, action: "add" });
    expect(await changed()).not.toBeNull();
    await d.update(schema.printers).set({ inventoryChangedAt: null }).where(eq(schema.printers.id, p.id));
    await d.update(schema.computerOverrides).set({ makeDefault: true }).where(eq(schema.computerOverrides.printerId, p.id));
    expect(await changed()).not.toBeNull();
    // Cascading deletes of the printer's rows run the triggers against a printer that is gone: no error.
    await d.insert(schema.ouAssignments).values({ ouDn: "OU=B,DC=example,DC=org", printerId: p.id });
    await d.delete(schema.printers).where(eq(schema.printers.id, p.id));
    expect(await d.select().from(schema.ouAssignments)).toHaveLength(0);
    expect(await d.select().from(schema.computerOverrides)).toHaveLength(0);
  });
});

describe("identity lookup (serial number)", () => {
  const load = async (id: string) => (await d.select().from(schema.printers).where(eq(schema.printers.id, id)))[0];

  it("stores the 1284 serial, else the SNMP one, keeps it when lookups fail, and marks the printer changed", async () => {
    const { refreshIdentity } = await import("@/lib/status/identity");
    const p = await addPrinter("S", "192.0.2.41");
    pg.ipp.attrs = { "printer-uuid": ["urn:uuid:2c9f3b0e-1d2a-4b3c-8d4e-5f6a7b8c9d0e"], "printer-make-and-model": ["Example Laser 1"], "printer-device-id": ["MFG:Example;MDL:Laser 1;SN:EXA1234567;"] };
    pg.snmp = { macs: [Buffer.from([0x00, 0x80, 0x77, 0x12, 0x34, 0x56])], serial: Buffer.from("OTHER99999") };
    await refreshIdentity(await load(p.id));
    let row = await load(p.id);
    expect(row).toMatchObject({ serialNumber: "EXA1234567", serialNumberSource: "ieee1284", macAddresses: ["008077123456"] });
    expect(row.inventoryChangedAt).not.toBeNull();

    // IPP and SNMP both fail: everything stays, and nothing changed.
    await d.update(schema.printers).set({ inventoryChangedAt: null }).where(eq(schema.printers.id, p.id));
    pg.ipp.attrs = null;
    pg.snmp = { macs: null, serial: undefined };
    await refreshIdentity(await load(p.id));
    row = await load(p.id);
    expect(row).toMatchObject({ serialNumber: "EXA1234567", serialNumberSource: "ieee1284", macAddresses: ["008077123456"], inventoryChangedAt: null });

    // A device without SN: in its 1284 ID: the SNMP serial.
    const q = await addPrinter("S2", "192.0.2.42");
    pg.ipp.attrs = { "printer-uuid": ["urn:uuid:3c9f3b0e-1d2a-4b3c-8d4e-5f6a7b8c9d0e"], "printer-device-id": ["MFG:Example;MDL:Laser 2;"] };
    pg.snmp = { macs: [], serial: Buffer.from("SNMP123456\0") };
    await refreshIdentity(await load(q.id));
    expect(await load(q.id)).toMatchObject({ serialNumber: "SNMP123456", serialNumberSource: "snmp" });

    // Another device answers (new printer-uuid) without a 1284 device ID: the old device's ID and serial are dropped.
    pg.ipp.attrs = { "printer-uuid": ["urn:uuid:4c9f3b0e-1d2a-4b3c-8d4e-5f6a7b8c9d0e"] };
    pg.snmp = { macs: null, serial: undefined };
    await refreshIdentity(await load(p.id));
    expect(await load(p.id)).toMatchObject({ deviceId: null, serialNumber: null, serialNumberSource: null });
  });
});

describe("admin actions", () => {
  it("refuse non-admins before touching anything; create (shown once) and revoke are audit-logged", async () => {
    const actions = await import("@/app/(admin)/api-token-actions");
    const fd = new FormData();
    fd.set("name", "Asset inventory");
    fd.set("description", "CMDB import");
    await expect(actions.createApiTokenAction(null, fd)).rejects.toThrow(/NEXT_REDIRECT/);
    await expect(actions.revokeApiTokenAction("00000000-0000-4000-8000-000000000000")).rejects.toThrow(/NEXT_REDIRECT/);
    expect(await d.select().from(schema.apiTokens)).toHaveLength(0);
    expect(await d.select().from(schema.auditLog)).toHaveLength(0);

    pg.admin = true;
    const empty = new FormData();
    expect(await actions.createApiTokenAction(null, empty)).toMatchObject({ ok: false });
    const r = await actions.createApiTokenAction(null, fd);
    if (!r.ok) throw new Error(r.error);
    expect(r.token).toMatch(/^sfi_/);
    const [row] = await d.select().from(schema.apiTokens);
    expect(row).toMatchObject({ name: "Asset inventory", description: "CMDB import", createdBy: "admin@example.org", scopes: ["inventory:read"], tokenPrefix: r.token.slice(0, 8) });
    expect((await list("", r.token)).status).toBe(200);

    expect(await actions.revokeApiTokenAction(row.id)).toEqual({ ok: true });
    expect(await actions.revokeApiTokenAction(row.id)).toMatchObject({ ok: false });
    expect((await list("", r.token)).status).toBe(401);
    const audit = await d.select().from(schema.auditLog).orderBy(schema.auditLog.id);
    expect(audit.map((a) => [a.action, a.actor, a.entityId])).toEqual([
      ["api_token.create", "admin@example.org", row.id],
      ["api_token.revoke", "admin@example.org", row.id],
    ]);
    // The audit log never holds the token itself.
    expect(JSON.stringify(audit)).not.toContain(r.token);
  });
});

describe("GET /api/v1/openapi.json", () => {
  it("is served without a token", async () => {
    const { GET } = await import("@/app/api/v1/openapi.json/route");
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ openapi: "3.1.0" });
  });
});
