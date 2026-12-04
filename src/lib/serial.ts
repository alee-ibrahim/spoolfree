import type { SerialNumberSource } from "./db/schema";
import { serialsFromDeviceId } from "./unmanaged";

/**
 * Printer serial numbers (0.9.7, pure). Only values the device itself reports are used, in this order:
 * 1. "ieee1284": SN:/SERN:/SERIALNUMBER: in the IEEE 1284 device ID (IPP printer-device-id), when it names exactly one;
 * 2. "snmp": Printer-MIB prtGeneralSerialNumber (1.3.6.1.2.1.43.5.1.1.17.1).
 * Nothing is derived from names, MACs or UUIDs.
 */

const PLACEHOLDER_RE = /^(?:unknown|none|null|n\/?a|not ?available|serial ?(?:number|no\.?)?|default|-+|\?+)$/i;

/** A reported serial cleaned up (NULs and outer spaces removed); null for empty, placeholder or implausible values. */
export function cleanSerial(value: string | Buffer | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const s = (Buffer.isBuffer(value) ? value.toString("latin1") : value).replace(/\0/g, "").trim();
  if (s.length < 3 || s.length > 64) return null;
  if (!/^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(s)) return null;
  if (PLACEHOLDER_RE.test(s)) return null;
  if (/^(.)\1*$/.test(s)) return null; // 000000, XXXXXX
  return s;
}

/**
 * The serial in a 1284 device ID: undefined when there is no device ID (unknown), null when it has none or names
 * several different ones (ambiguous), else the serial.
 */
export function serialFromDeviceId(deviceId: string | null | undefined): string | null | undefined {
  if (!deviceId) return undefined;
  const all = serialsFromDeviceId(deviceId).map((s) => cleanSerial(s)).filter((s): s is string => s !== null);
  return all.length === 1 ? all[0] : null;
}

export interface StoredSerial {
  serialNumber: string | null;
  serialNumberSource: SerialNumberSource | null;
}

/**
 * Merges a fresh lookup into the stored serial. For each source, undefined means "not read" (lookup failed or not
 * made) and null means "read, no serial". A serial that was read wins (1284 first). When neither gave one, the stored
 * value stays unless both sources were read (the device reports none) or another device now answers (deviceChanged).
 */
export function mergeSerial(
  previous: StoredSerial,
  lookup: { fromDeviceId: string | null | undefined; fromSnmp: string | null | undefined; deviceChanged?: boolean },
): StoredSerial {
  if (lookup.fromDeviceId) return { serialNumber: lookup.fromDeviceId, serialNumberSource: "ieee1284" };
  if (lookup.fromSnmp) return { serialNumber: lookup.fromSnmp, serialNumberSource: "snmp" };
  if (lookup.deviceChanged || (lookup.fromDeviceId === null && lookup.fromSnmp === null)) return { serialNumber: null, serialNumberSource: null };
  return { serialNumber: previous.serialNumber, serialNumberSource: previous.serialNumberSource };
}
