import { isIP } from "node:net";
import type { Printer, PrinterStatusRow, SerialNumberSource } from "../db/schema";
import { parseDeviceId } from "../drivers/auto";
import { printerUri } from "../ipp/interpret";

/**
 * The printer inventory API's record (0.9.7, pure): GET /api/v1/printers and /api/v1/printers/{id}. Every field is
 * read from what Spoolfree stores; a value Spoolfree does not know is null, never guessed. No print jobs, document
 * names, user names or analytics are part of it. docs/inventory-api.md and the OpenAPI description document it.
 */

export type InventoryPrinterRow = Pick<
  Printer,
  | "id"
  | "name"
  | "host"
  | "port"
  | "ippPath"
  | "useTls"
  | "location"
  | "model"
  | "deviceId"
  | "deviceUuid"
  | "macAddresses"
  | "serialNumber"
  | "serialNumberSource"
  | "createdAt"
  | "updatedAt"
  | "inventoryChangedAt"
>;

export type InventoryStatusRow = Pick<PrinterStatusRow, "online" | "state" | "stateReasons" | "pageCount" | "pageCountAt" | "lastSeen" | "lastPolledAt" | "changedAt">;

/** What the loader reads for one printer. */
export interface InventorySource {
  printer: InventoryPrinterRow;
  /** null: never polled. */
  status: InventoryStatusRow | null;
  /** DNs of the OUs the printer is assigned to (ou_assignments). */
  ouDns: string[];
  /** Per-PC overrides (computer_overrides) of this printer, by action. */
  overrides: { add: number; block: number };
}

export interface InventoryPrinter {
  id: string;
  name: string;
  /** IEEE 1284 device ID MFG: (MANUFACTURER:); null without one. */
  make: string | null;
  /** IEEE 1284 device ID MDL: (MODEL:); null without one. */
  model: string | null;
  /** The printer's model text in Spoolfree (entered by an admin or imported; usually IPP printer-make-and-model). */
  makeAndModel: string | null;
  serialNumber: string | null;
  serialNumberSource: SerialNumberSource | null;
  /** The raw IEEE 1284 device ID the printer reported (IPP printer-device-id). */
  ieee1284DeviceId: string | null;
  /** IPP printer-uuid (lower case, no urn:uuid: prefix). */
  deviceUuid: string | null;
  /** aa:bb:cc:dd:ee:ff, sorted. */
  macAddresses: string[];
  /** The configured host name or address. */
  host: string;
  /** host when it is a literal IPv4 or IPv6 address; null for a DNS name (never resolved here). */
  ipAddress: string | null;
  port: number;
  ippUri: string;
  location: string | null;
  assignedOus: string[];
  computerOverrides: { add: number; block: number };
  /** null: never polled. */
  status: { online: boolean; state: string; reasons: string[]; polledAt: string | null } | null;
  pageCount: number | null;
  /** When pageCount was read from the device; null when unknown. */
  pageCountAt: string | null;
  /** When the printer was added to Spoolfree. */
  firstSeenAt: string;
  /** The last poll that reached the printer. */
  lastSeenAt: string | null;
  updatedAt: string;
}

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

/** "0080771234ab" -> "00:80:77:12:34:ab"; anything that is not 12 hex digits is dropped. */
export function formatMac(mac: string): string | null {
  const hex = mac.toLowerCase().replace(/[:-]/g, "");
  return /^[0-9a-f]{12}$/.test(hex) ? hex.match(/../g)!.join(":") : null;
}

/** The host when it is a literal IP address ("[2001:db8::1]" -> "2001:db8::1"), else null. */
export function ipLiteral(host: string): string | null {
  const h = host.trim().replace(/^\[(.*)\]$/, "$1");
  return isIP(h) ? h : null;
}

/**
 * The API's updatedAt: the latest of the printer row's updated_at (admin edits), inventory_changed_at (identity read by
 * Test or the poller, OU assignments, per-PC overrides) and printer_status.changed_at (online, state, state reasons).
 */
export function inventoryUpdatedAt(s: Pick<InventorySource, "printer" | "status">): Date {
  let t = s.printer.updatedAt.getTime();
  for (const d of [s.printer.inventoryChangedAt, s.status?.changedAt]) if (d && d.getTime() > t) t = d.getTime();
  return new Date(t);
}

export function toInventoryPrinter(s: InventorySource): InventoryPrinter {
  const p = s.printer;
  const { mfg, mdl } = parseDeviceId(p.deviceId);
  return {
    id: p.id,
    name: p.name,
    make: mfg,
    model: mdl,
    makeAndModel: p.model?.trim() || null,
    serialNumber: p.serialNumber ?? null,
    serialNumberSource: p.serialNumber ? (p.serialNumberSource ?? null) : null,
    ieee1284DeviceId: p.deviceId?.trim() || null,
    deviceUuid: p.deviceUuid ?? null,
    macAddresses: [...new Set((p.macAddresses ?? []).map(formatMac).filter((m): m is string => m !== null))].sort(),
    host: p.host,
    ipAddress: ipLiteral(p.host),
    port: p.port,
    ippUri: printerUri(p),
    location: p.location?.trim() || null,
    assignedOus: [...s.ouDns].sort((a, b) => a.localeCompare(b)),
    computerOverrides: { add: s.overrides.add, block: s.overrides.block },
    status: s.status ? { online: s.status.online, state: s.status.state, reasons: [...s.status.stateReasons], polledAt: iso(s.status.lastPolledAt) } : null,
    pageCount: s.status?.pageCount ?? null,
    pageCountAt: s.status?.pageCount !== null && s.status?.pageCount !== undefined ? iso(s.status.pageCountAt) : null,
    firstSeenAt: p.createdAt.toISOString(),
    lastSeenAt: iso(s.status?.lastSeen),
    updatedAt: inventoryUpdatedAt(s).toISOString(),
  };
}
