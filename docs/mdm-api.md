# MDM API

Server side of the company phones carried by fixed messengers. The Android app
that applies the policy is in `mdm-android/`.

## Who uses what

| Messenger type | MDM phone | Delivery app |
|---|---|---|
| `FIJO_SIN_ENTREGAS` | Yes | No |
| `FIJO_CON_ENTREGAS` | Yes | Yes, allowed automatically |
| `POR_ENTREGAS` | No | Yes, on a personal phone |

## Phone endpoints

Serve over HTTPS only. When Celego is published, expose only `/api/mdm/*` and
`/api/mobile/*` to the internet, never the panel.

### `POST /api/mdm/enroll`

Uses the one-time code from **Flota > Telefonos gestionados** (valid 24 hours).

```json
{
  "code": "<32 hex characters>",
  "modelName": "samsung SM-A155M",
  "osVersion": "14",
  "appVersion": "0.1",
  "installedApps": [{ "package": "com.whatsapp", "label": "WhatsApp" }]
}
```

Answers `{ "token": "..." }`. `403`: wrong, used or expired code.

### `POST /api/mdm/sync`

Header `Authorization: Bearer <token>`. One request reports the state, sends the
buffered positions and brings back the policy. During work hours the phone calls
it every `tracking.intervalSeconds`, so a change in the panel takes about a minute.

```json
{
  "policyActive": true,
  "kioskActive": false,
  "locationOn": true,
  "mobileDataOn": true,
  "screenLockOn": true,
  "battery": 81,
  "blockedApps": [],
  "commandDone": null,
  "released": false,
  "positions": [
    { "latitude": 18.48, "longitude": -69.93, "accuracy": 12, "speed": 3.1,
      "heading": 90, "battery": 81, "capturedAt": 1798552800000 }
  ]
}
```

- At most 500 positions and 512 KB per request. `capturedAt` is epoch milliseconds.
- After a `200` the phone deletes the batch. Resending it is safe: points are
  unique per phone and time.
- Points outside work hours, older than 90 days, or captured before the phone was
  assigned to its messenger are dropped without an error.
- Send `installedApps` only when it changed.

Answer:

```json
{
  "release": false,
  "command": null,
  "messengerName": "Pedro",
  "kiosk": true,
  "restrictApps": true,
  "allowedApps": ["com.celego.mensajeros"],
  "allowDebugging": false,
  "allowAccounts": false,
  "tracking": {
    "enabled": true, "intervalSeconds": 60, "timeZone": "America/Santo_Domingo",
    "startMinutes": 480, "endMinutes": 1080, "days": [1, 2, 3, 4, 5, 6]
  }
}
```

- `command`: `LOCK` runs first and is confirmed with `commandDone: "LOCK"`. `WIPE`
  is confirmed **before** erasing, because nothing is left to confirm afterwards. That
  does not prove the phone was erased, so the order stays until an admin marks the
  phone as released: if it reports again, it gets `WIPE` again.
- `release`: remove every restriction, then send `released: true`.
- After a confirmed release the answer is `{ "released": true }` and the
  token stops working (`401`).
- Offline, the phone keeps its last policy.

## Panel endpoints (ADMIN)

`GET | POST | PATCH /api/admin/mdm-devices` and `PATCH /api/admin/mdm-devices/config`.
Every change is written to the audit log.

`GET /api/admin/mdm-positions?messengerId=<id>&day=YYYY-MM-DD` returns the points
of one day in Santo Domingo time, oldest first, and the deliveries made that day.
The panel turns them into stops (5 minutes within 80 m), trips and silences.

The map loads its images from OpenStreetMap, so that service sees which area is
being viewed. Messenger names and positions are never sent to it.
