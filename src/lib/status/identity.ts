import { eq } from "drizzle-orm";
import { config } from "../config";
import { db, schema } from "../db";
import { mergeIdentity, type PrinterIdentity } from "../identity";
import { identityChanged } from "../inventory/changes";
import { getPrinterAttributes } from "../ipp/client";
import { printerUri } from "../ipp/interpret";
import { cleanSerial, mergeSerial, serialFromDeviceId } from "../serial";
import { snmpIdentity } from "./snmp";

type PrinterRow = typeof schema.printers.$inferSelect;

/** Re-read at most this often by the poller (Test always re-reads). */
export const IDENTITY_MAX_AGE_MS = 24 * 3600_000;

/**
 * Reads the printer's IPP printer-uuid and SNMP MAC addresses and stores them (printers.device_uuid,
 * mac_addresses), with the serial number (0.9.7: 1284 device ID SN:, else SNMP prtGeneralSerialNumber, in the same
 * SNMP session). Failed lookups keep the stored values. `known` skips the IPP request when the caller already has the
 * attributes (Test). A change of anything the inventory API shows sets inventory_changed_at.
 */
export async function refreshIdentity(
  p: PrinterRow,
  known?: { uuid: string | null; model: string | null; deviceId?: string | null },
): Promise<PrinterIdentity> {
  const c = config();
  let uuid: string | null = known?.uuid ?? null;
  let model: string | null = known?.model ?? p.model;
  let deviceId: string | null = known?.deviceId ?? null;
  if (!known) {
    try {
      const attrs = await getPrinterAttributes(printerUri(p), ["printer-uuid", "printer-make-and-model", "printer-device-id"], c.POLL_TIMEOUT_MS);
      uuid = (attrs["printer-uuid"]?.[0] as string | undefined) ?? null;
      model = (attrs["printer-make-and-model"]?.[0] as string | undefined) ?? model;
      deviceId = (attrs["printer-device-id"]?.[0] as string | undefined) ?? null;
    } catch {
      uuid = null;
    }
  }
  let snmpMacs: Buffer[] | null = null;
  let snmpSerial: string | null | undefined = undefined;
  try {
    const r = await snmpIdentity(p.host, c.SNMP_COMMUNITY, c.POLL_TIMEOUT_MS);
    snmpMacs = r.macs;
    snmpSerial = r.serial === undefined ? undefined : cleanSerial(r.serial);
  } catch {
    snmpMacs = null;
  }
  const next = mergeIdentity({ deviceUuid: p.deviceUuid, macAddresses: p.macAddresses }, { uuid, model, snmpMacs });
  // 0.9.0: another device answers at this address: the WSD UUIDs agents reported for the old one are dropped too.
  const deviceChanged = !!p.deviceUuid && next.deviceUuid !== p.deviceUuid;
  // The stored 1284 device ID is kept when this lookup did not read one, as before; the serial follows it. When another
  // device answers, the old device's ID (and so its make, model and serial) is not carried over to the new one.
  const nextDeviceId = deviceId ?? (deviceChanged ? null : p.deviceId);
  const serial = mergeSerial(
    { serialNumber: p.serialNumber, serialNumberSource: p.serialNumberSource },
    { fromDeviceId: serialFromDeviceId(nextDeviceId), fromSnmp: snmpSerial, deviceChanged },
  );
  const now = new Date();
  const changed = identityChanged(
    { deviceUuid: p.deviceUuid, macAddresses: p.macAddresses, deviceId: p.deviceId, serialNumber: p.serialNumber },
    { deviceUuid: next.deviceUuid, macAddresses: next.macAddresses, deviceId: nextDeviceId, serialNumber: serial.serialNumber },
  );
  await db()
    .update(schema.printers)
    .set({
      deviceUuid: next.deviceUuid,
      macAddresses: next.macAddresses,
      identityCheckedAt: now,
      ...(deviceId || deviceChanged ? { deviceId: nextDeviceId } : {}),
      ...(deviceChanged ? { extraUuids: [] } : {}),
      ...serial,
      ...(changed ? { inventoryChangedAt: now } : {}),
    })
    .where(eq(schema.printers.id, p.id));
  return next;
}

export function identityDue(p: Pick<PrinterRow, "identityCheckedAt">, now: Date): boolean {
  return !p.identityCheckedAt || now.getTime() - p.identityCheckedAt.getTime() > IDENTITY_MAX_AGE_MS;
}
