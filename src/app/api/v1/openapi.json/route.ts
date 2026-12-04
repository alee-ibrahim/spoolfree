import { inventoryOpenApi } from "@/lib/inventory/openapi";

/** OpenAPI 3.1 description of the inventory API (0.9.7). No data in it, so no token is needed. */
export async function GET() {
  return Response.json(inventoryOpenApi());
}
