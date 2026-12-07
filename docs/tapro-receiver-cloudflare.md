# TAPro Signal receiver on Cloudflare (prepared, not deployed)

Status: **prepared and tested locally only**. No Worker, KV namespace, secret or DNS record has been created, and nothing has been pushed or deployed. Deployment needs Sol's review and Bass's approval.

## Why a Worker

- GitHub Pages serves static files and cannot accept `POST`.
- The Cloudflare account already hosts the XAUUSD chart-analysis Worker, so a new Worker + KV is the smallest free, HTTPS path.
- Apps Script can call `https://<worker>.workers.dev/api/tapro-webhook` over HTTPS without a tunnel.
- The browser can read `GET /api/tapro-events` with CORS restricted to `https://basssg.github.io`.

## Existing resources checked read-only

Checked through the Cloudflare API on 2026-12-07:

| Resource | Found | Decision |
|---|---|---|
| Workers | `xauusd-replay-analysis` (chart analysis), plus unrelated projects | Do **not** modify; create a separate Worker |
| KV | `CHART2PLAN_SCALPING_PUSH`, `niti-laundry-webhook-idempotency` | Belong to other projects; do not reuse |
| D1 | `xau-chatgptchat-db` | Not needed for this receiver |
| R2 | Not enabled on the account | Not needed |
| Pages | None | GitHub Pages remains the site host |

A new KV namespace is required because no existing namespace is safe to share.

## Resources that need approval

1. Worker `xauusd-tapro-receiver` (free plan).
2. KV namespace `TAPRO_SIGNAL_EVENTS`, bound as `TAPRO_EVENTS`.
3. Worker secret `TAPRO_WEBHOOK_TOKEN` (random, at least 32 bytes; set with Wrangler, never in git or chat).
4. Optional var `TAPRO_ALLOWED_ORIGIN` (default `https://basssg.github.io`; add `http://127.0.0.1:5199` only for a local test).

The planned URL is `https://xauusd-tapro-receiver.bass1135.workers.dev`. It is **not live** until the deploy step runs and the health check passes.

## Deploy steps (after approval)

```powershell
Copy-Item wrangler.toml.example wrangler.toml
npx wrangler@latest kv namespace create TAPRO_SIGNAL_EVENTS
# Put the returned id into wrangler.toml.

npx wrangler@latest secret put TAPRO_WEBHOOK_TOKEN
# Paste a new random token when prompted; do not put it in a command line.

npx wrangler@latest deploy
```

`wrangler.toml.example`:

```toml
name = "xauusd-tapro-receiver"
main = "worker/tapro-receiver.ts"
compatibility_date = "2026-12-07"

kv_namespaces = [
  { binding = "TAPRO_EVENTS", id = "<KV_NAMESPACE_ID>" }
]
```

## Endpoints

- `POST /api/tapro-webhook` - accepts one `tapro.signal.v1` event.
- `GET /api/tapro-webhook` - health: `{ok, service, schema, storage, auth}`; never returns the token.
- `GET /api/tapro-events?since=<unix-seconds>&limit=<1-500>` - stored events, chronological.

The Worker intentionally has **no SSE route**. The frontend polls every 30 s and labels the source `TAPro Events`; `TAPro Live` is shown only when the local Node receiver's SSE connection is actually open.

## Auth and CORS

- Every `POST` needs `x-tapro-token` (or `Authorization: Bearer ...`).
- If `TAPRO_WEBHOOK_TOKEN` is missing or blank, every `POST` returns `503`; the Worker never accepts unauthenticated writes.
- Wrong or missing token returns `401`.
- `GET` responses expose `Access-Control-Allow-Origin` only for an allowed origin. The default is `https://basssg.github.io`.
- Apps Script sends no browser `Origin`; CORS does not block its server-to-server POST.

## Storage behavior

- Event key: reversed event time + SHA-256 of `eventId`, so KV list returns the newest first.
- State key: SHA-256 of `Run ID + Username`, holding the last kind for monotonic checks.
- TTL: 30 days; at most 500 events are read per request, which stays under the KV operations-per-invocation ceiling.
- Retry with the same `eventId` returns `duplicate: true`.
- A stale `WAIT` after `LIVE` is rejected as a duplicate.
- KV has no atomic compare-and-swap. Two transitions for the same order arriving at the exact same moment could race; the frontend merge is monotonic and the CSV reconciliation corrects the final state. D1 would be the next step only if strict atomicity is required.

## Free-tier expectation

One browser polling every 30 s uses about 2,880 requests/day. Typical TAPro volume is a few events per order. This is well below the Workers free 100,000 requests/day and KV free 100,000 reads/day; KV writes stay far below 1,000/day. Recheck the current Cloudflare limits before enabling.

## Verification after deploy

```powershell
curl.exe https://xauusd-tapro-receiver.bass1135.workers.dev/api/tapro-webhook
curl.exe "https://xauusd-tapro-receiver.bass1135.workers.dev/api/tapro-events?limit=5"
```

A synthetic POST should be made only with Bass's approval and a test event, never a real order. A valid token must be supplied through an environment variable or an untracked local file.

## Frontend wiring

1. Deploy the Worker and confirm the health check.
2. Build the site with `VITE_TAPRO_RECEIVER_URL=https://xauusd-tapro-receiver.bass1135.workers.dev` (or set it as a repository variable used by the Pages workflow).
3. Without that variable the site stays CSV-only and makes no `/api/tapro-*` requests.

## Rollback

Removing `VITE_TAPRO_RECEIVER_URL` from the build restores CSV-only behavior immediately. The Worker can stay deployed but unused; deleting the Worker or KV needs a separate approval.

## Local evidence

- `tests/tapro-worker.test.mjs`: fail-closed auth, validation, retry, stale transition, ordering and CORS (3 tests).
- `tests/tapro-receiver-config.test.mjs`: static build has no receiver, absolute URL handling, dev same-origin, label rules (4 tests).
- `npm test`: 389/389.
- `npm run build`: TypeScript and Vite pass (chunk-size warning only).
- Static `dist` served at `/XAUUSDreplay/` in a browser: TAPro Signal appears in Indy, enables, reads the CSV, shows `TAPro CSV`, and makes **no** `/api/tapro-*` request.
