import { DEFAULT_LIMIT, MAX_LIMIT } from "./paging";

/**
 * OpenAPI 3.1 description of the read-only printer inventory API (0.9.7), served at GET /api/v1/openapi.json. It holds
 * no data, so it is served without a token. Keep it in step with src/lib/inventory/printer.ts and docs/inventory-api.md.
 */

const nullable = (schema: Record<string, unknown>) => ({ ...schema, type: [schema.type as string, "null"] });
const dateTime = { type: "string", format: "date-time" };

const error = {
  description: "Error",
  content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
};

/** The API version (the /v1 path), independent of the Spoolfree release. */
export const INVENTORY_API_VERSION = "1.0.0";

export function inventoryOpenApi() {
  return {
    openapi: "3.1.0",
    info: {
      title: "Spoolfree printer inventory API",
      version: INVENTORY_API_VERSION,
      description:
        "Read-only list of the printers Spoolfree manages, for other internal apps (asset inventory, CMDB, monitoring). " +
        "Use an API token with scope inventory:read, created by an admin on the API tokens page. No print jobs, document " +
        "names, user names or analytics are part of this API. Unknown values are null.",
      license: { name: "MIT", identifier: "MIT" },
    },
    servers: [{ url: "/" }],
    security: [{ apiToken: [] }],
    paths: {
      "/api/v1/printers": {
        get: {
          operationId: "listPrinters",
          summary: "List printers",
          description:
            "Printers ordered by (updatedAt, id), ascending, one page at a time. Follow nextCursor until it is null. " +
            "With updatedSince only printers with updatedAt >= updatedSince are returned. updatedAt changes when the " +
            "printer's settings, OU assignments, per-PC overrides, device identity (MACs, UUID, 1284 device ID, serial) " +
            "or status (online, state, reasons) change; NOT when only pageCount, pageCountAt, lastSeenAt or " +
            "status.polledAt change. Deleted printers are not listed: compare ids with a full listing.",
          parameters: [
            { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: MAX_LIMIT, default: DEFAULT_LIMIT } },
            { name: "cursor", in: "query", description: "nextCursor of the previous page (opaque).", schema: { type: "string" } },
            {
              name: "updatedSince",
              in: "query",
              description: "ISO 8601 date-time with a time zone. Inclusive. Use the serverTime of your previous sync, minus a few minutes.",
              schema: dateTime,
            },
          ],
          responses: {
            "200": {
              description: "One page of printers",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["items", "nextCursor", "serverTime"],
                    properties: {
                      items: { type: "array", items: { $ref: "#/components/schemas/Printer" } },
                      nextCursor: nullable({ type: "string" }),
                      serverTime: { ...dateTime, description: "Server time when this page was read." },
                    },
                  },
                },
              },
            },
            "400": error,
            "401": error,
            "403": error,
          },
        },
      },
      "/api/v1/printers/{id}": {
        get: {
          operationId: "getPrinter",
          summary: "One printer",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
          responses: {
            "200": { description: "The printer", content: { "application/json": { schema: { $ref: "#/components/schemas/Printer" } } } },
            "401": error,
            "403": error,
            "404": error,
          },
        },
      },
    },
    components: {
      securitySchemes: {
        apiToken: { type: "http", scheme: "bearer", description: "An API token (sfi_...) with scope inventory:read." },
      },
      schemas: {
        Error: { type: "object", required: ["error"], properties: { error: { type: "string" } } },
        Printer: {
          type: "object",
          required: [
            "id", "name", "make", "model", "makeAndModel", "serialNumber", "serialNumberSource", "ieee1284DeviceId", "deviceUuid",
            "macAddresses", "host", "ipAddress", "port", "ippUri", "location", "assignedOus", "computerOverrides", "status",
            "pageCount", "pageCountAt", "firstSeenAt", "lastSeenAt", "updatedAt",
          ],
          properties: {
            id: { type: "string", format: "uuid" },
            name: { type: "string", description: "Queue name shown on PCs." },
            make: nullable({ type: "string", description: "MFG: of the IEEE 1284 device ID the printer reported." }),
            model: nullable({ type: "string", description: "MDL: of the IEEE 1284 device ID the printer reported." }),
            makeAndModel: nullable({ type: "string", description: "The model text stored in Spoolfree (admin or import; usually IPP printer-make-and-model)." }),
            serialNumber: nullable({ type: "string", description: "As reported by the device; see serialNumberSource." }),
            serialNumberSource: { type: ["string", "null"], enum: ["ieee1284", "snmp", null] },
            ieee1284DeviceId: nullable({ type: "string", description: "IPP printer-device-id." }),
            deviceUuid: nullable({ type: "string", description: "IPP printer-uuid." }),
            macAddresses: { type: "array", items: { type: "string", pattern: "^([0-9a-f]{2}:){5}[0-9a-f]{2}$" } },
            host: { type: "string" },
            ipAddress: nullable({ type: "string", description: "host when it is an IP address; null for a DNS name." }),
            port: { type: "integer" },
            ippUri: { type: "string", format: "uri" },
            location: nullable({ type: "string" }),
            assignedOus: { type: "array", items: { type: "string" }, description: "DNs of the OUs the printer is assigned to." },
            computerOverrides: {
              type: "object",
              required: ["add", "block"],
              properties: { add: { type: "integer", minimum: 0 }, block: { type: "integer", minimum: 0 } },
              description: "Number of per-PC overrides that add or block this printer.",
            },
            status: {
              type: ["object", "null"],
              description: "null: never polled.",
              required: ["online", "state", "reasons", "polledAt"],
              properties: {
                online: { type: "boolean" },
                state: { type: "string", enum: ["idle", "processing", "stopped", "unknown"] },
                reasons: { type: "array", items: { type: "string" }, description: "IPP printer-state-reasons keywords." },
                polledAt: nullable(dateTime),
              },
            },
            pageCount: nullable({ type: "integer", description: "Lifetime page counter." }),
            pageCountAt: nullable({ ...dateTime, description: "When pageCount was read from the device." }),
            firstSeenAt: { ...dateTime, description: "When the printer was added to Spoolfree." },
            lastSeenAt: nullable({ ...dateTime, description: "The last poll that reached the printer." }),
            updatedAt: dateTime,
          },
        },
      },
    },
  } as const;
}
