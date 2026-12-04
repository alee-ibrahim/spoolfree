import { NextResponse } from "next/server";
import { toInventoryPrinter } from "@/lib/inventory/printer";
import { apiError, NO_STORE } from "@/lib/inventory/http";
import { authenticateApiToken, loadInventory } from "@/lib/inventory/service";

/** One printer of the inventory API (0.9.7); 404 for an unknown id. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    await authenticateApiToken(req, "inventory:read");
    const headers = NO_STORE;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return NextResponse.json({ error: "not found" }, { status: 404, headers });
    const [source] = await loadInventory(id.toLowerCase());
    if (!source) return NextResponse.json({ error: "not found" }, { status: 404, headers });
    return NextResponse.json(toInventoryPrinter(source), { headers });
  } catch (e) {
    return apiError(e);
  }
}
