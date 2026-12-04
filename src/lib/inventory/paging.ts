/**
 * Paging and the updatedSince filter of GET /api/v1/printers (0.9.7, pure).
 *
 * Items are ordered by (updatedAt, id), ascending. The cursor is the position of the last item of a page (opaque to
 * clients: base64url of "<updatedAt ms>.<id>"), and the next page holds the items strictly after it. An item that
 * changes while a client pages moves to the end, so it is returned again rather than skipped. updatedSince is
 * inclusive (updatedAt >= updatedSince): a client that keeps the serverTime of its last full walk sees every change at
 * least once.
 */

export const DEFAULT_LIMIT = 100;
export const MAX_LIMIT = 500;

export interface InventoryCursor {
  /** updatedAt of the last item, in ms. */
  t: number;
  id: string;
}

export interface InventoryQuery {
  limit: number;
  cursor: InventoryCursor | null;
  updatedSince: Date | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** ISO 8601 date-time with a time zone (Z or +hh:mm); seconds and fractions optional. */
const ISO_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2})(?:[.,](\d+))?)?(Z|[+-]\d{2}:?\d{2})$/i;

export function encodeCursor(c: InventoryCursor): string {
  return Buffer.from(`${c.t}.${c.id}`, "utf8").toString("base64url");
}

export function decodeCursor(s: string): InventoryCursor | null {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(s)) return null;
  const m = /^(\d{1,15})\.(.+)$/.exec(Buffer.from(s, "base64url").toString("utf8"));
  if (!m || !UUID_RE.test(m[2])) return null;
  return { t: Number(m[1]), id: m[2] };
}

/** An ISO 8601 date-time with a time zone; null when it is not one or not a real date. */
export function parseIsoDateTime(s: string): Date | null {
  const m = ISO_RE.exec(s.trim());
  if (!m) return null;
  const [, date, hm, sec = "00", frac = "", zone] = m;
  const z = zone.toUpperCase() === "Z" ? "Z" : zone.length === 5 ? `${zone.slice(0, 3)}:${zone.slice(3)}` : zone;
  const ms = (frac + "000").slice(0, 3);
  const d = new Date(`${date}T${hm}:${sec}.${ms}${z}`);
  if (Number.isNaN(d.getTime())) return null;
  // Reject rolled-over dates such as 2026-02-30 (Date accepts them).
  const check = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(check.getTime()) || check.toISOString().slice(0, 10) !== date) return null;
  return d;
}

export type ParsedQuery = { ok: true; query: InventoryQuery } | { ok: false; error: string };

export function parseInventoryQuery(params: URLSearchParams): ParsedQuery {
  let limit = DEFAULT_LIMIT;
  const l = params.get("limit");
  if (l !== null) {
    if (!/^\d{1,4}$/.test(l) || Number(l) < 1 || Number(l) > MAX_LIMIT) return { ok: false, error: `limit must be an integer from 1 to ${MAX_LIMIT}` };
    limit = Number(l);
  }
  let cursor: InventoryCursor | null = null;
  const c = params.get("cursor");
  if (c !== null && c !== "") {
    cursor = decodeCursor(c);
    if (!cursor) return { ok: false, error: "invalid cursor" };
  }
  let updatedSince: Date | null = null;
  const u = params.get("updatedSince");
  if (u !== null && u !== "") {
    updatedSince = parseIsoDateTime(u);
    if (!updatedSince) return { ok: false, error: "updatedSince must be an ISO 8601 date-time with a time zone, e.g. 2026-01-31T12:00:00Z" };
  }
  return { ok: true, query: { limit, cursor, updatedSince } };
}

const after = (a: { t: number; id: string }, c: InventoryCursor) => a.t > c.t || (a.t === c.t && a.id > c.id);

/** Filters (updatedSince), orders by (updatedAt, id) and cuts one page; nextCursor is null on the last page. */
export function pageInventory<T extends { id: string; updatedAt: Date }>(rows: T[], q: InventoryQuery): { items: T[]; nextCursor: string | null } {
  const since = q.updatedSince?.getTime();
  const sorted = rows
    .map((r) => ({ r, t: r.updatedAt.getTime(), id: r.id }))
    .filter((x) => since === undefined || x.t >= since)
    .sort((a, b) => a.t - b.t || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const rest = q.cursor ? sorted.filter((x) => after(x, q.cursor!)) : sorted;
  const page = rest.slice(0, q.limit);
  const last = page[page.length - 1];
  return { items: page.map((x) => x.r), nextCursor: rest.length > q.limit && last ? encodeCursor({ t: last.t, id: last.id }) : null };
}
