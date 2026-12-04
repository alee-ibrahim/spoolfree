/**
 * What counts as a change for the inventory API's updatedAt (0.9.7, pure). See docs/inventory-api.md.
 */

export interface StatusChangeFields {
  online: boolean;
  state: string;
  stateReasons: string[];
}

const sameSet = (a: string[], b: string[]) => {
  const x = [...new Set(a)].sort();
  const y = [...new Set(b)].sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
};

/**
 * printer_status.changed_at after a poll: `now` for a first status or when online, state or the set of state reasons
 * changed; otherwise the previous value. The page counter, supplies, message and poll times never count.
 */
export function statusChangedAt(prev: (StatusChangeFields & { changedAt: Date | null }) | null | undefined, next: StatusChangeFields, now: Date): Date | null {
  if (!prev) return now;
  if (prev.online !== next.online || prev.state !== next.state || !sameSet(prev.stateReasons, next.stateReasons)) return now;
  return prev.changedAt;
}

export interface IdentityChangeFields {
  deviceUuid: string | null;
  macAddresses: string[];
  deviceId: string | null;
  serialNumber: string | null;
}

/** Whether an identity lookup changed anything the inventory API shows. */
export function identityChanged(before: IdentityChangeFields, after: IdentityChangeFields): boolean {
  return (
    before.deviceUuid !== after.deviceUuid ||
    before.deviceId !== after.deviceId ||
    before.serialNumber !== after.serialNumber ||
    !sameSet(before.macAddresses, after.macAddresses)
  );
}
