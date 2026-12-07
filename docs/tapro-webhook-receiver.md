# TAPro Signal webhook receiver

## Source of truth

- Google Sheet: `1jG-yyEs6PrRH1TK8VjQ4setEscwXC0cwAUCVghh3DZk`
- Tab/gid: `TAProSignalLog` / `42397460`
- CSV: `https://docs.google.com/spreadsheets/d/1jG-yyEs6PrRH1TK8VjQ4setEscwXC0cwAUCVghh3DZk/export?format=csv&gid=42397460`
- Key: `Run ID` + `Username`

The CSV is the snapshot and the initial state. The receiver handles new state changes.

## Receiver endpoints (local dev/preview)

- `POST http://127.0.0.1:5199/api/tapro-webhook`
- `GET  http://127.0.0.1:5199/api/tapro-webhook` (health)
- `GET  http://127.0.0.1:5199/api/tapro-events?since=<unix-seconds>&limit=<1-500>`
- `GET  http://127.0.0.1:5199/api/tapro-events/stream` (SSE)

Run with `npm run dev` (receiver mounted on the same origin) or `npm run preview`. The public GitHub Pages build is static and cannot receive POST; deploy `server/tapro-webhook.ts` to an HTTPS Node host or use the Cloudflare Worker in `worker/tapro-receiver.ts` before giving the URL to Apps Script. Do not use a tunnel: the URL must be a stable HTTPS origin, and a tunnel exposes the local machine. The prepared Cloudflare plan and approval gates are in [tapro-receiver-cloudflare.md](tapro-receiver-cloudflare.md).

POST requires `TAPRO_WEBHOOK_TOKEN` and `x-tapro-token: <token>` (or `Authorization: Bearer <token>`). If the token is not configured, every POST returns `503`; the receiver never accepts unauthenticated writes. Never put the token in a query string or commit it. The Cloudflare Worker behaves the same way.

## Frontend configuration

- **GitHub Pages (default):** `VITE_TAPRO_RECEIVER_URL` is unset. The app reads only the public CSV and makes no `/api/*` request. The legend shows `TAPro CSV`.
- **Local dev:** the receiver is same-origin and enabled automatically.
- **Production receiver:** build with `VITE_TAPRO_RECEIVER_URL=https://<receiver-host>`; the app bootstraps `/api/tapro-events`, polls it every 30 s and tries `/api/tapro-events/stream`. The legend shows `TAPro Events` for polling and `TAPro Live` only after the SSE connection opens.
- A configured URL alone never produces `Live`: the static CSV source is always the fallback.

## POST JSON schema: `tapro.signal.v1`

```json
{
  "schema": "tapro.signal.v1",
  "eventId": "RUN-...|model|LIVE|2026-12-07T10:45:00+07:00",
  "kind": "LIVE",
  "at": "2026-12-07T10:45:00+07:00",
  "source": "tapro-apps-script",
  "order": {
    "runId": "RUN-...",
    "username": "model-name",
    "symbol": "XAU/USD",
    "tradeType": "daytrade",
    "model": "openai/gpt-6.1-sol-pro",
    "entry": 3761.3,
    "sl": 3752.9,
    "tp1": 3776.82,
    "tpMost": null,
    "plannedRR": 1.85,
    "realizedR": null,
    "entryStatus": "Triggered",
    "exitStatus": "WAITING",
    "outcome": "OPEN",
    "phase": "",
    "createdAt": "2026-12-07 10:41:44",
    "entryTriggeredAt": "2026-12-07 10:45:00",
    "exitTriggeredAt": null,
    "updatedAt": "2026-12-07 10:45:00"
  }
}
```

`kind` is one of `WAIT`, `LIVE`, `TP`, `SL` and must match the order:

| Order state | kind | event time |
|---|---|---|
| `Entry Status = Active` or `Phase = WAITING` | `WAIT` | `CreatedAt` |
| `Entry Status = Triggered` and still open | `LIVE` | `Entry TriggeredAt` |
| `Outcome = WIN` or `Exit Status = TP1` | `TP` | `Exit TriggeredAt` |
| `Outcome = LOSS` or `Exit Status = SL` | `SL` | `Exit TriggeredAt` |

`at` and `order.createdAt` / `entryTriggeredAt` / `exitTriggeredAt` / `updatedAt` use the source wall-clock time in Asia/Bangkok (`YYYY-MM-DD HH:mm:ss`). `at` may instead be ISO with an explicit offset. Do not use the current time as a substitute.

## Responses

Accepted:

```json
{"ok":true,"accepted":true,"duplicate":false,"eventId":"...","stored":12}
```

Duplicate / stale transition:

```json
{"ok":true,"accepted":true,"duplicate":true,"eventId":"...","stored":12}
```

Invalid:

```json
{"ok":false,"error":"kind ไม่ตรงกับสถานะ order (คาด LIVE)"}
```

The receiver deduplicates by `eventId`, by `runId|username|kind|at`, and by monotonic order state (`WAIT` < `LIVE` < `TP`/`SL`). It rejects a repeated status or a stale transition. The sender must send only when the order state actually changes.

## Field mapping

| Receiver field | CSV column |
|---|---|
| `runId` | `Run ID` |
| `username` | `Username` |
| `model` | `Model` |
| `symbol` | `Symbol` |
| `tradeType` | `Trade Type` |
| `entry` | `Entry` |
| `sl` | `SL` |
| `tp1` | `TP1` |
| `tpMost` | `TPMost` |
| `plannedRR` | `Planned RR` |
| `realizedR` | `Realized R` |
| `entryStatus` | `Entry Status` |
| `exitStatus` | `Exit Status` |
| `outcome` | `Outcome` |
| `phase` | `Phase` or `Plan State` |
| `createdAt` | `CreatedAt` |
| `entryTriggeredAt` | `Entry TriggeredAt` |
| `exitTriggeredAt` | `Exit TriggeredAt` |
| `updatedAt` | `UpdatedAt` |

## Sender rules for TAPro Apps Script

1. Read the row after the existing write hook in `Code` / `OrderLifecycle`.
2. Compute the new kind. Send only if it differs from the last kind for `Run ID + Username`.
3. Use `CreatedAt` for WAIT, `Entry TriggeredAt` for LIVE, `Exit TriggeredAt` for TP/SL. Never use `new Date()` as the event time.
4. If the first snapshot already contains a closed order, render it as closed history; do not send it as a retroactive LIVE.
5. Keep the sheet write as the source of truth; the webhook is an accelerator, not a replacement.
6. On network failure, retry the same `eventId`; the receiver returns `duplicate:true` instead of storing it twice.
7. Do not send secrets in the URL. Put the token in `x-tapro-token` or `Authorization`.

## Chart behavior

- CSV snapshot is fetched on load and every 60 s.
- When a receiver is configured, events are bootstrapped from `GET /api/tapro-events`, polled every 30 s and pushed over SSE (`/api/tapro-events/stream`) when the host supports it.
- Without a receiver URL, no `/api/tapro-events` request is made and the CSV remains the only source.
- Event orders merge by `Run ID + Username`; an older event never overwrites a newer CSV `UpdatedAt`.
- Replay filters WAIT/LIVE/TP/SL by the chart cutoff; future events are not drawn. Closed orders appear as TP/SL labels only after `Exit TriggeredAt` has passed the cutoff.
