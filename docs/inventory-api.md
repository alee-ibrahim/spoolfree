# Printer inventory API

From 0.9.7, other internal apps (an asset inventory, a CMDB, a monitoring system) can read the printers Spoolfree
manages over a small read-only API. It returns printers only: no print jobs, document names, user names, PC names or
analytics. The OpenAPI 3.1 description is at `GET /api/v1/openapi.json` (no token needed; it holds no data).

## Tokens

1. In the admin UI, open **Admin → API tokens** and choose **New token**. Give it a name (the app that uses it) and,
   optionally, a description.
2. Copy the token (`sfi_` + 43 characters). It is shown **once**: Spoolfree stores only its SHA-256.
3. The app sends it on every request:

   ```
   curl -H "Authorization: Bearer sfi_..." "https://spoolfree.example.org/api/v1/printers"
   ```

A token has the scope `inventory:read`, the only scope there is. It opens `GET /api/v1/printers` and
`GET /api/v1/printers/{id}` and nothing else: agent, enrollment, manifest, driver, analytics, internal, metrics and admin
endpoints do not accept it. The page shows when each token was last used and from which address (the first
`X-Forwarded-For` address, so only as reliable as your ingress), and **Revoke** stops a token at once. Creating and
revoking tokens is written to the audit log (`api_token.create`, `api_token.revoke`); the token itself never is.

| Answer | When |
|---|---|
| `401` | No token, not an `sfi_` token, unknown or revoked |
| `403` | The token lacks `inventory:read` |
| `400` | A bad `limit`, `cursor` or `updatedSince` |
| `404` | `/api/v1/printers/{id}` for an id that does not exist |

## Listing printers

`GET /api/v1/printers`

| Parameter | |
|---|---|
| `limit` | 1 to 500, default 100 |
| `cursor` | `nextCursor` of the previous page. Opaque. |
| `updatedSince` | ISO 8601 date-time with a time zone, e.g. `2026-01-31T12:00:00Z`. Only printers with `updatedAt >= updatedSince` (inclusive). |

```json
{
  "items": [ { "id": "...", "name": "Library Laser", "...": "..." } ],
  "nextCursor": "MTc2Nzk2MDAwMDAwMC4wYjBh...",
  "serverTime": "2026-06-01T12:00:03.120Z"
}
```

Printers come ordered by `(updatedAt, id)`, ascending. Follow `nextCursor` until it is `null`. A printer that changes
while you page moves to the end, so you may see it twice but never miss it.

`GET /api/v1/printers/{id}` returns one printer (the same object, not wrapped).

### Incremental sync

1. Do a full listing (no `updatedSince`) and remember the `serverTime` of its **first** page.
2. Next time, list with `updatedSince` = that `serverTime` minus a few minutes (changes are stamped by the app and the
   database, which can be a little apart, and a change may commit while you read). Duplicates are harmless; updates
   are by `id`.
3. **Deleted printers are not listed.** Compare ids with a full listing now and then (for example nightly), or treat a
   `404` from `/api/v1/printers/{id}` as deleted.

### What changes `updatedAt`

`updatedAt` is the latest of:

- the printer's own settings (`printers.updated_at`: create, edit, rename, replace, bulk import);
- `printers.inventory_changed_at`, set when
  - Test or the daily identity poll finds different MACs, IPP printer-uuid, IEEE 1284 device ID or serial number, or
  - any of the printer's OU assignments or per-PC overrides is added, changed or removed (database triggers, so every
    path counts: admin UI, printer form, bulk CLI);
- `printer_status.changed_at`, set by the poller when `online`, `state` or the set of state reasons changes.

These do **not** change `updatedAt`, because they move on every poll: `pageCount`, `pageCountAt`, `lastSeenAt` and
`status.polledAt`. To keep them current, read the full list on a schedule instead of relying on `updatedSince`.

## The printer object

```json
{
  "id": "0b0a2f9e-1c2d-4e5f-8a9b-0c1d2e3f4a5b",
  "name": "Library Laser",
  "make": "Brother",
  "model": "HL-L2350DW series",
  "makeAndModel": "Brother HL-L2350DW series",
  "serialNumber": "E78901A2N345678",
  "serialNumberSource": "ieee1284",
  "ieee1284DeviceId": "MFG:Brother;CMD:PJL,PCL,PCLXL,URF;MDL:HL-L2350DW series;CLS:PRINTER;SN:E78901A2N345678;",
  "deviceUuid": "e3248000-80ce-11db-8000-008077123456",
  "macAddresses": ["00:80:77:12:34:56"],
  "host": "192.0.2.10",
  "ipAddress": "192.0.2.10",
  "port": 631,
  "ippUri": "ipp://192.0.2.10:631/ipp/print",
  "location": "Library, level 1",
  "assignedOus": ["OU=Library,OU=Sites,DC=example,DC=org"],
  "computerOverrides": { "add": 2, "block": 0 },
  "status": { "online": true, "state": "idle", "reasons": ["toner-low"], "polledAt": "2026-06-01T11:59:00.000Z" },
  "pageCount": 12345,
  "pageCountAt": "2026-06-01T11:59:00.000Z",
  "firstSeenAt": "2026-01-10T09:00:00.000Z",
  "lastSeenAt": "2026-06-01T11:59:00.000Z",
  "updatedAt": "2026-05-30T07:00:00.000Z"
}
```

Anything Spoolfree does not know is `null` (or an empty list). Nothing is guessed.

| Field | Source |
|---|---|
| `make`, `model` | `MFG:` and `MDL:` of the IEEE 1284 device ID the printer reports (IPP `printer-device-id`). `null` without one; never split from a model string. |
| `makeAndModel` | The printer's model text in Spoolfree (typed by an admin or imported; usually IPP `printer-make-and-model`). |
| `serialNumber`, `serialNumberSource` | See [Serial numbers](#serial-numbers-and-macs). |
| `ieee1284DeviceId` | The raw 1284 device ID. |
| `deviceUuid` | IPP `printer-uuid`. |
| `macAddresses` | See [Serial numbers and MACs](#serial-numbers-and-macs). |
| `host`, `port`, `ippUri` | The endpoint PCs print to. `ipAddress` is `host` when that is an IP address, `null` for a DNS name (Spoolfree does not resolve it for you). |
| `location` | The printer's location text in Spoolfree. |
| `assignedOus` | DNs of the OUs the printer is assigned to (not the OUs that inherit it). |
| `computerOverrides` | How many per-PC overrides add or block the printer. PC names are not part of the API. |
| `status` | The last poll: `online`, `state` (`idle`, `processing`, `stopped`, `unknown`), IPP `printer-state-reasons`, and when it was polled. `null`: never polled. |
| `pageCount`, `pageCountAt` | Lifetime page counter (IPP `printer-impressions-completed`, or SNMP `prtMarkerLifeCount`) and when it was read. A poll that cannot read it keeps the old count and its time. `pageCountAt` is `null` for counts read before 0.9.7. |
| `firstSeenAt` | When the printer was added to Spoolfree. |
| `lastSeenAt` | The last poll that reached the printer. |

## Serial numbers and MACs

Both are read best-effort by Test and by the poller's identity lookup (once a day per online printer), over the IPP and
SNMP requests that lookup already makes. A lookup that fails keeps the stored values; a new endpoint (edit or
**Replace**) clears them until the next lookup.

**Serial number**, in this order:

1. `ieee1284`: `SN:` / `SERN:` / `SERIALNUMBER:` in the 1284 device ID, when it names exactly one serial. Not every
   device includes one; several different values count as none.
2. `snmp`: Printer-MIB `prtGeneralSerialNumber` (1.3.6.1.2.1.43.5.1.1.17.1), read with SNMP v2c and `SNMP_COMMUNITY`
   in the same session as the MAC addresses. The value is whatever the device's SNMP agent reports; placeholders
   (`0000000`, `unknown`, `N/A`) are ignored.

Spoolfree never derives a serial from a name, MAC or UUID. When both sources were read and neither has one,
`serialNumber` is `null`.

**MAC addresses**: SNMP IF-MIB `ifPhysAddress` of every interface the printer lists (wired and wireless), plus, for
Brother devices only, the MAC in the node field of a version-1 IPP `printer-uuid`. Unicast addresses only. They need
SNMP to be reachable with `SNMP_COMMUNITY`; without SNMP the list is usually empty.
