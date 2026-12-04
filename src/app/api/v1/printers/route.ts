import { NextResponse } from "next/server";
import { pageInventory, parseInventoryQuery } from "@/lib/inventory/paging";
import { inventoryUpdatedAt, toInventoryPrinter } from "@/lib/inventory/printer";
import { apiError, NO_STORE } from "@/lib/inventory/http";
import { authenticateApiToken, loadInventory } from "@/lib/inventory/service";

/**
 * Read-only printer inventory for other internal apps (0.9.7): an API token with scope inventory:read, paged by
 * (updatedAt, id) with an opaque cursor, optionally only printers changed since updatedSince. See docs/inventory-api.md.
 */
export async function GET(req: Request) {
  try {
    await authenticateApiToken(req, "inventory:read");
    const parsed = parseInventoryQuery(new URL(req.url).searchParams);
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400, headers: NO_STORE });
    const serverTime = new Date();
    const rows = (await loadInventory()).map((source) => ({ id: source.printer.id, updatedAt: inventoryUpdatedAt(source), source }));
    const page = pageInventory(rows, parsed.query);
    return NextResponse.json(
      { items: page.items.map((r) => toInventoryPrinter(r.source)), nextCursor: page.nextCursor, serverTime: serverTime.toISOString() },
      { headers: NO_STORE },
    );
  } catch (e) {
    return apiError(e);
  }
}
