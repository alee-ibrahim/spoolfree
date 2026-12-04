import type snmp from "net-snmp";
import { describe, expect, it } from "vitest";
import { identityChanged, statusChangedAt } from "@/lib/inventory/changes";
import { inventoryOpenApi } from "@/lib/inventory/openapi";
import { decodeCursor, encodeCursor, MAX_LIMIT, pageInventory, parseInventoryQuery, parseIsoDateTime } from "@/lib/inventory/paging";
import { formatMac, inventoryUpdatedAt, ipLiteral, toInventoryPrinter, type InventorySource } from "@/lib/inventory/printer";
import {
  apiTokenFromHeader,
  checkApiToken,
  hashApiToken,
  isApiTokenFormat,
  LAST_USED_INTERVAL_MS,
  newApiToken,
  parseScopes,
  requestIp,
  shouldRecordUse,
} from "@/lib/inventory/tokens";
import { cleanSerial, mergeSerial, serialFromDeviceId } from "@/lib/serial";
import { OID, snmpIdentity } from "@/lib/status/snmp";

/** Printer inventory API (0.9.7), pure parts: tokens, serials, serialization, paging and updatedSince. */

describe("API tokens", () => {
  it("are sfi_ + 43 base64url characters, stored as their SHA-256 with a short visible prefix", () => {
    const t = newApiToken();
    expect(t.token).toMatch(/^sfi_[A-Za-z0-9_-]{43}$/);
    expect(isApiTokenFormat(t.token)).toBe(true);
    expect(t.hash).toBe(hashApiToken(t.token));
    expect(t.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(t.hash).not.toContain(t.token.slice(4));
    expect(t.prefix).toBe(t.token.slice(0, 8));
    expect(newApiToken().token).not.toBe(t.token);
  });

  it("reads only well-formed sfi_ bearer tokens from the Authorization header", () => {
    const { token } = newApiToken();
    expect(apiTokenFromHeader(`Bearer ${token}`)).toBe(token);
    expect(apiTokenFromHeader(`bearer ${token} `)).toBe(token);
    expect(apiTokenFromHeader(null)).toBeNull();
    expect(apiTokenFromHeader(token)).toBeNull();
    expect(apiTokenFromHeader(`Basic ${token}`)).toBeNull();
    // An agent machine token (base64url, no prefix) or another bearer secret is not an API token.
    expect(apiTokenFromHeader("Bearer machine-token-pc01-0123456789")).toBeNull();
    expect(apiTokenFromHeader(`Bearer ${token}x`)).toBeNull();
    expect(apiTokenFromHeader(`Bearer ${token} extra`)).toBeNull();
  });

  it("refuses unknown and revoked tokens (401) and tokens without the scope (403)", () => {
    expect(checkApiToken(undefined, "inventory:read")).toMatchObject({ ok: false, status: 401 });
    expect(checkApiToken({ scopes: ["inventory:read"], revokedAt: new Date() }, "inventory:read")).toMatchObject({ ok: false, status: 401 });
    expect(checkApiToken({ scopes: [], revokedAt: null }, "inventory:read")).toMatchObject({ ok: false, status: 403 });
    expect(checkApiToken({ scopes: ["admin"], revokedAt: null }, "inventory:read")).toMatchObject({ ok: false, status: 403 });
    expect(checkApiToken({ scopes: ["inventory:read"], revokedAt: null }, "inventory:read")).toEqual({ ok: true });
  });

  it("knows only the inventory:read scope", () => {
    expect(parseScopes(["inventory:read", "inventory:read"])).toEqual(["inventory:read"]);
    expect(() => parseScopes([])).toThrow();
    expect(() => parseScopes(["inventory:write"])).toThrow(/unknown scope/);
    expect(() => parseScopes(["agent"])).toThrow(/unknown scope/);
  });

  it("records a use at most once a minute, or when the address changes", () => {
    const now = new Date("2026-06-01T12:00:00Z");
    const recent = new Date(now.getTime() - LAST_USED_INTERVAL_MS + 1000);
    expect(shouldRecordUse({ lastUsedAt: null, lastUsedIp: null }, now, null)).toBe(true);
    expect(shouldRecordUse({ lastUsedAt: recent, lastUsedIp: "192.0.2.5" }, now, "192.0.2.5")).toBe(false);
    expect(shouldRecordUse({ lastUsedAt: recent, lastUsedIp: "192.0.2.5" }, now, "192.0.2.6")).toBe(true);
    expect(shouldRecordUse({ lastUsedAt: new Date(now.getTime() - LAST_USED_INTERVAL_MS), lastUsedIp: null }, now, null)).toBe(true);
  });

  it("takes the client address from X-Forwarded-For, then X-Real-IP", () => {
    expect(requestIp(new Headers({ "x-forwarded-for": "192.0.2.7, 192.0.2.1" }))).toBe("192.0.2.7");
    expect(requestIp(new Headers({ "x-real-ip": "192.0.2.8" }))).toBe("192.0.2.8");
    expect(requestIp(new Headers())).toBeNull();
    expect(requestIp(new Headers({ "x-forwarded-for": "x".repeat(65) }))).toBeNull();
  });
});

describe("serial numbers", () => {
  it("cleans reported values and drops placeholders", () => {
    expect(cleanSerial("  E78901A2N345678\0\0")).toBe("E78901A2N345678");
    expect(cleanSerial(Buffer.from("VNB3K12345"))).toBe("VNB3K12345");
    for (const bad of ["", "  ", "0000000000", "XXXXXXXX", "unknown", "N/A", "Serial Number", "ab", "bad\u0007serial", null, undefined]) {
      expect(cleanSerial(bad as string | null | undefined)).toBeNull();
    }
  });

  it("reads one serial from a 1284 device ID: undefined without an ID, null for none or several", () => {
    expect(serialFromDeviceId("MFG:Brother;CMD:PJL,PCL;MDL:HL-L2350DW series;CLS:PRINTER;SN:E78901A2N345678;")).toBe("E78901A2N345678");
    expect(serialFromDeviceId("MFG:HP;MDL:LaserJet;SERN:cnbjq12345;")).toBe("CNBJQ12345");
    expect(serialFromDeviceId("MFG:HP;MDL:LaserJet;")).toBeNull();
    expect(serialFromDeviceId("MFG:X;SN:AAAA11111;SERN:BBBB22222;")).toBeNull();
    expect(serialFromDeviceId("MFG:X;SN:AAAA11111;SERN:AAAA11111;")).toBe("AAAA11111");
    expect(serialFromDeviceId(null)).toBeUndefined();
  });

  it("prefers the 1284 serial, then SNMP, and keeps the stored value when a lookup failed", () => {
    const stored = { serialNumber: "OLD12345", serialNumberSource: "snmp" as const };
    expect(mergeSerial(stored, { fromDeviceId: "NEW12345", fromSnmp: "SNMP1234" })).toEqual({ serialNumber: "NEW12345", serialNumberSource: "ieee1284" });
    expect(mergeSerial(stored, { fromDeviceId: null, fromSnmp: "SNMP1234" })).toEqual({ serialNumber: "SNMP1234", serialNumberSource: "snmp" });
    // SNMP failed (undefined), 1284 has none: keep.
    expect(mergeSerial(stored, { fromDeviceId: null, fromSnmp: undefined })).toEqual(stored);
    // Nothing read at all: keep.
    expect(mergeSerial(stored, { fromDeviceId: undefined, fromSnmp: undefined })).toEqual(stored);
    // Both read, neither has one: the device reports none.
    expect(mergeSerial(stored, { fromDeviceId: null, fromSnmp: null })).toEqual({ serialNumber: null, serialNumberSource: null });
    // Another device answers now: the old serial goes.
    expect(mergeSerial(stored, { fromDeviceId: undefined, fromSnmp: undefined, deviceChanged: true })).toEqual({ serialNumber: null, serialNumberSource: null });
  });

  it("reads prtGeneralSerialNumber in the identity SNMP session, even when the MAC walk fails", async () => {
    const session = (opts: { walkFails?: boolean; serial?: unknown; getFails?: boolean }) =>
      ({
        get: (oids: string[], cb: (err: Error | null, vbs?: snmp.Varbind[]) => void) => {
          if (opts.getFails) return cb(new Error("Request timed out"));
          expect(oids).toEqual([OID.prtGeneralSerialNumber]);
          cb(null, [(opts.serial === undefined ? { oid: oids[0], type: 128, value: null } : { oid: oids[0], type: 4, value: opts.serial }) as unknown as snmp.Varbind]);
        },
        subtree: (oid: string, feed: (vbs: snmp.Varbind[]) => void, done: (err?: Error) => void) => {
          if (opts.walkFails) return done(new Error("Request timed out"));
          feed([{ oid: `${oid}.1`, type: 4, value: Buffer.from([0x00, 0x80, 0x77, 0x12, 0x34, 0x56]) } as unknown as snmp.Varbind]);
          done();
        },
        close: () => undefined,
      }) as unknown as snmp.Session;
    const ok = await snmpIdentity("192.0.2.10", "public", 1000, () => session({ serial: Buffer.from("VNB3K12345") }));
    expect(ok.macs?.[0].toString("hex")).toBe("008077123456");
    expect(cleanSerial(ok.serial)).toBe("VNB3K12345");
    const noWalk = await snmpIdentity("192.0.2.10", "public", 1000, () => session({ walkFails: true, serial: Buffer.from("VNB3K12345") }));
    expect(noWalk.macs).toBeNull();
    expect(cleanSerial(noWalk.serial)).toBe("VNB3K12345");
    expect((await snmpIdentity("192.0.2.10", "public", 1000, () => session({}))).serial).toBeNull(); // noSuchObject
    expect((await snmpIdentity("192.0.2.10", "public", 1000, () => session({ getFails: true }))).serial).toBeUndefined();
  });
});

describe("what changes updatedAt", () => {
  const now = new Date("2026-06-01T12:00:00Z");
  const before = new Date("2026-05-01T08:00:00Z");
  const prev = { online: true, state: "idle", stateReasons: ["media-low"], changedAt: before };

  it("status: online, state and the set of reasons count; nothing else", () => {
    expect(statusChangedAt(null, prev, now)).toBe(now);
    expect(statusChangedAt(prev, { online: true, state: "idle", stateReasons: ["media-low"] }, now)).toBe(before);
    expect(statusChangedAt(prev, { online: true, state: "idle", stateReasons: ["media-low", "media-low"] }, now)).toBe(before);
    expect(statusChangedAt(prev, { online: false, state: "idle", stateReasons: ["media-low"] }, now)).toBe(now);
    expect(statusChangedAt(prev, { online: true, state: "processing", stateReasons: ["media-low"] }, now)).toBe(now);
    expect(statusChangedAt(prev, { online: true, state: "idle", stateReasons: [] }, now)).toBe(now);
    // A row from before 0.9.7 (no changedAt) stays null until something changes.
    expect(statusChangedAt({ ...prev, changedAt: null }, { online: true, state: "idle", stateReasons: ["media-low"] }, now)).toBeNull();
  });

  it("identity: UUID, MAC set, 1284 device ID and serial", () => {
    const a = { deviceUuid: "u", macAddresses: ["b", "a"], deviceId: "MFG:X;", serialNumber: "S1234" };
    expect(identityChanged(a, { ...a, macAddresses: ["a", "b"] })).toBe(false);
    expect(identityChanged(a, { ...a, macAddresses: ["a"] })).toBe(true);
    expect(identityChanged(a, { ...a, deviceUuid: null })).toBe(true);
    expect(identityChanged(a, { ...a, deviceId: "MFG:Y;" })).toBe(true);
    expect(identityChanged(a, { ...a, serialNumber: null })).toBe(true);
  });
});

const ID1 = "0b0a2f9e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";

function source(over: Partial<InventorySource["printer"]> = {}, rest: Partial<Omit<InventorySource, "printer">> = {}): InventorySource {
  return {
    printer: {
      id: ID1,
      name: "Library Laser",
      host: "192.0.2.10",
      port: 631,
      ippPath: "/ipp/print",
      useTls: false,
      location: null,
      model: null,
      deviceId: null,
      deviceUuid: null,
      macAddresses: [],
      serialNumber: null,
      serialNumberSource: null,
      createdAt: new Date("2026-01-10T09:00:00Z"),
      updatedAt: new Date("2026-01-10T09:00:00Z"),
      inventoryChangedAt: null,
      ...over,
    },
    status: null,
    ouDns: [],
    overrides: { add: 0, block: 0 },
    ...rest,
  };
}

describe("printer serialization", () => {
  it("uses null for everything Spoolfree does not know, and never guesses the make", () => {
    const p = toInventoryPrinter(source({ host: "printer-a.example.org", model: "Brother HL-L2350DW series" }));
    expect(p).toEqual({
      id: ID1,
      name: "Library Laser",
      make: null,
      model: null,
      makeAndModel: "Brother HL-L2350DW series",
      serialNumber: null,
      serialNumberSource: null,
      ieee1284DeviceId: null,
      deviceUuid: null,
      macAddresses: [],
      host: "printer-a.example.org",
      ipAddress: null,
      port: 631,
      ippUri: "ipp://printer-a.example.org:631/ipp/print",
      location: null,
      assignedOus: [],
      computerOverrides: { add: 0, block: 0 },
      status: null,
      pageCount: null,
      pageCountAt: null,
      firstSeenAt: "2026-01-10T09:00:00.000Z",
      lastSeenAt: null,
      updatedAt: "2026-01-10T09:00:00.000Z",
    });
  });

  it("takes make and model from the 1284 device ID and shows status, counter and assignments", () => {
    const p = toInventoryPrinter(
      source(
        {
          useTls: true,
          port: 443,
          location: " Library, level 1 ",
          deviceId: "MFG:Brother;CMD:PJL,PCL,PCLXL,URF;MDL:HL-L2350DW series;CLS:PRINTER;SN:E78901A2N345678;",
          deviceUuid: "e3248000-80ce-11db-8000-008077123456",
          macAddresses: ["008077123456", "0080771234AB", "bogus"],
          serialNumber: "E78901A2N345678",
          serialNumberSource: "ieee1284",
        },
        {
          status: {
            online: true,
            state: "idle",
            stateReasons: ["toner-low"],
            pageCount: 12345,
            pageCountAt: new Date("2026-06-01T11:59:00Z"),
            lastSeen: new Date("2026-06-01T11:59:00Z"),
            lastPolledAt: new Date("2026-06-01T11:59:00Z"),
            changedAt: new Date("2026-05-30T07:00:00Z"),
          },
          ouDns: ["OU=Library,OU=Sites,DC=example,DC=org", "OU=Admin,OU=Sites,DC=example,DC=org"],
          overrides: { add: 2, block: 1 },
        },
      ),
    );
    expect(p).toMatchObject({
      make: "Brother",
      model: "HL-L2350DW series",
      makeAndModel: null,
      serialNumber: "E78901A2N345678",
      serialNumberSource: "ieee1284",
      macAddresses: ["00:80:77:12:34:56", "00:80:77:12:34:ab"],
      ipAddress: "192.0.2.10",
      ippUri: "ipps://192.0.2.10:443/ipp/print",
      location: "Library, level 1",
      assignedOus: ["OU=Admin,OU=Sites,DC=example,DC=org", "OU=Library,OU=Sites,DC=example,DC=org"],
      computerOverrides: { add: 2, block: 1 },
      status: { online: true, state: "idle", reasons: ["toner-low"], polledAt: "2026-06-01T11:59:00.000Z" },
      pageCount: 12345,
      pageCountAt: "2026-06-01T11:59:00.000Z",
      lastSeenAt: "2026-06-01T11:59:00.000Z",
      updatedAt: "2026-05-30T07:00:00.000Z",
    });
  });

  it("has no print job, document, user or analytics fields", () => {
    const keys = Object.keys(toInventoryPrinter(source())).join(",").toLowerCase();
    for (const banned of ["job", "document", "user", "owner", "pages", "notes"]) expect(keys).not.toContain(banned);
  });

  it("formats MACs and recognises literal addresses only", () => {
    expect(formatMac("0080771234ab")).toBe("00:80:77:12:34:ab");
    expect(formatMac("00-80-77-12-34-AB")).toBe("00:80:77:12:34:ab");
    expect(formatMac("nope")).toBeNull();
    expect(ipLiteral("192.0.2.10")).toBe("192.0.2.10");
    expect(ipLiteral("[2001:db8::10]")).toBe("2001:db8::10");
    expect(ipLiteral("printer-a.example.org")).toBeNull();
    expect(ipLiteral("192.0.2.300")).toBeNull();
  });

  it("updatedAt is the latest of the row, the inventory changes and the status change", () => {
    const s = source({ updatedAt: new Date("2026-01-01T00:00:00Z"), inventoryChangedAt: new Date("2026-02-01T00:00:00Z") });
    expect(inventoryUpdatedAt(s).toISOString()).toBe("2026-02-01T00:00:00.000Z");
    const withStatus = { ...s, status: { ...s.status, changedAt: new Date("2026-03-01T00:00:00Z") } as InventorySource["status"] };
    expect(inventoryUpdatedAt(withStatus).toISOString()).toBe("2026-03-01T00:00:00.000Z");
    // Only the counter or poll time moved (changedAt older): updatedAt does not.
    const counter = { ...s, status: { ...s.status, changedAt: new Date("2025-01-01T00:00:00Z"), pageCountAt: new Date("2026-06-01T00:00:00Z") } as InventorySource["status"] };
    expect(inventoryUpdatedAt(counter).toISOString()).toBe("2026-02-01T00:00:00.000Z");
  });
});

describe("paging and updatedSince", () => {
  const q = (s: string) => {
    const r = parseInventoryQuery(new URLSearchParams(s));
    if (!r.ok) throw new Error(r.error);
    return r.query;
  };

  it("parses limit, cursor and updatedSince, and refuses bad values", () => {
    expect(q("")).toEqual({ limit: 100, cursor: null, updatedSince: null });
    expect(q("limit=500").limit).toBe(MAX_LIMIT);
    for (const bad of ["limit=0", "limit=501", "limit=abc", "limit=-1", "limit=1.5", "cursor=%%%", "cursor=bm9wZQ", "updatedSince=yesterday", "updatedSince=2026-02-30T00:00:00Z", "updatedSince=2026-01-01T00:00:00"]) {
      expect(parseInventoryQuery(new URLSearchParams(bad)).ok, bad).toBe(false);
    }
    expect(q("updatedSince=2026-01-31T12:00:00Z").updatedSince?.toISOString()).toBe("2026-01-31T12:00:00.000Z");
    expect(q("updatedSince=2026-01-31T13:00:00.123456%2B01:00").updatedSince?.toISOString()).toBe("2026-01-31T12:00:00.123Z");
    expect(q("updatedSince=2026-01-31T13:00%2B0100").updatedSince?.toISOString()).toBe("2026-01-31T12:00:00.000Z");
  });

  it("round-trips cursors and refuses tampered ones", () => {
    const c = { t: 1767225600000, id: ID1 };
    expect(decodeCursor(encodeCursor(c))).toEqual(c);
    expect(decodeCursor(Buffer.from(`1767225600000.not-a-uuid`).toString("base64url"))).toBeNull();
    expect(parseIsoDateTime("2026-13-01T00:00:00Z")).toBeNull();
  });

  const rows = Array.from({ length: 7 }, (_, i) => ({
    id: `${i % 2 ? "b" : "a"}${i}000000-0000-4000-8000-000000000000`.slice(0, 36),
    // Two items share each timestamp: the id breaks the tie.
    updatedAt: new Date(Date.UTC(2026, 0, 1 + Math.floor(i / 2))),
  }));

  it("walks every item exactly once in (updatedAt, id) order", () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: ReturnType<typeof pageInventory<(typeof rows)[number]>> = pageInventory(rows, { limit: 3, cursor: cursor ? decodeCursor(cursor) : null, updatedSince: null });
      seen.push(...page.items.map((r) => r.id));
      cursor = page.nextCursor;
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    const expected = [...rows].sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime() || (a.id < b.id ? -1 : 1)).map((r) => r.id);
    expect(seen).toEqual(expected);
  });

  it("filters by updatedSince inclusively, and the last page has no cursor", () => {
    const page = pageInventory(rows, { limit: 100, cursor: null, updatedSince: new Date(Date.UTC(2026, 0, 3)) });
    expect(page.items.map((r) => r.updatedAt.getUTCDate())).toEqual([3, 3, 4]);
    expect(page.nextCursor).toBeNull();
    expect(pageInventory(rows, { limit: 3, cursor: null, updatedSince: new Date(Date.UTC(2026, 0, 3)) }).nextCursor).toBeNull();
  });

  it("returns an item that changed while a client was paging again, never skipping it", () => {
    const first = pageInventory(rows, { limit: 3, cursor: null, updatedSince: null });
    const moved = rows.map((r) => (r.id === first.items[0].id ? { ...r, updatedAt: new Date(Date.UTC(2026, 1, 1)) } : r));
    const rest: string[] = [];
    let cursor = first.nextCursor;
    while (cursor) {
      const p = pageInventory(moved, { limit: 3, cursor: decodeCursor(cursor), updatedSince: null });
      rest.push(...p.items.map((r) => r.id));
      cursor = p.nextCursor;
    }
    expect(rest[rest.length - 1]).toBe(first.items[0].id);
    expect(new Set([...first.items.map((r) => r.id), ...rest]).size).toBe(rows.length);
  });
});

describe("OpenAPI description", () => {
  it("is OpenAPI 3.1 with both paths, bearer auth and every serialized field", () => {
    const doc = inventoryOpenApi();
    expect(doc.openapi).toBe("3.1.0");
    expect(Object.keys(doc.paths)).toEqual(["/api/v1/printers", "/api/v1/printers/{id}"]);
    expect(doc.components.securitySchemes.apiToken).toMatchObject({ type: "http", scheme: "bearer" });
    const fields = Object.keys(toInventoryPrinter(source())).sort();
    expect(Object.keys(doc.components.schemas.Printer.properties).sort()).toEqual(fields);
    expect([...doc.components.schemas.Printer.required].sort()).toEqual(fields);
    expect(JSON.stringify(doc)).not.toMatch(/sfi_[A-Za-z0-9_-]{20}/);
  });
});
