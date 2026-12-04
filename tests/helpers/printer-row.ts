import type { schema } from "@/lib/db";

export type PrinterRow = typeof schema.printers.$inferSelect;

/**
 * A complete printers row for unit tests, with neutral defaults. Tests pass only the fields they care about, so a new
 * column needs a default here only, not in every test.
 */
export function printerRow(over: Partial<PrinterRow> = {}): PrinterRow {
  return {
    id: "p1",
    name: "Staff Room Copier",
    host: "192.0.2.10",
    port: 631,
    ippPath: "/ipp/print",
    ippPathAuto: true,
    useTls: false,
    location: null,
    model: null,
    notes: null,
    revision: 1,
    legacyTakeover: "off",
    legacyShares: [],
    legacyAliases: [],
    defaultSides: "auto",
    deviceUuid: null,
    driverMode: "auto",
    driverPackageId: null,
    driverName: null,
    vendorProtocol: "raw9100",
    lprQueue: null,
    autoVendorReason: null,
    autoVendorAt: null,
    deviceId: null,
    speedSamples: [],
    speedCheckedAt: null,
    jobsUnsupportedRevision: null,
    jobsUnsupportedReason: null,
    macAddresses: [],
    extraUuids: [],
    identityCheckedAt: null,
    lastTestAt: null,
    lastTest: null,
    serialNumber: null,
    serialNumberSource: null,
    inventoryChangedAt: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...over,
  };
}
