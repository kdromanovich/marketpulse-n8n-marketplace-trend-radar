# Setup

## Offline checks

From the repository root with Node.js 22+, npm and Python 3.12, run

```sh
npm run --silent demo
npm test
```

The repository uses standard libraries only. The [expected output](demo.txt) contains 30 synthetic offers followed by a separate three-snapshot replay. To regenerate the checked-in examples, run `node scripts/run-demo-path.mjs --write-samples`. The sample clock and ID suffix are fixed in the runner. n8n executions use their own timestamps.

## Import in n8n

Import [the workflow](../workflows/marketpulse-marketplace-opportunity-radar.json), keep it inactive and open **Trigger · Run Demo**. Inspect the executive report and three export branches. The default 30 offers produce five breakout labels, ten rising labels, one high-risk item and twelve selected products. All values are synthetic.

The export targets the n8n version in [the manifest](../workflow-manifest.json). Confirm import, node versions, merge behavior and credentials in an isolated instance. The local tests are independent of n8n.

## Protect the webhooks

The webhook nodes use `headerAuth`. Create an n8n **Header Auth** credential using a dedicated header.

```text
Header name: X-MarketPulse-Key
Header value: <a long random secret>
```

Assign it to these four nodes.

- `Trigger · On-Demand Scan API`
- `Trigger · Latest Opportunities API`
- `Trigger · MarketPulse Health API`
- `Trigger · Failure Event Intake API`

You may use separate credentials for administrative endpoints. Never place the value in the workflow JSON, documentation, curl history, screenshots, or Git commits.

## Persist a demo snapshot

After checking that `MARKETPULSE_SCHEDULE_LIVE` and `MARKETPULSE_ENABLE_DELIVERY` are unset, activate only in an isolated instance. Manual tests use temporary state. Submit the [demo request](../samples/scan-request.json) to `POST /webhook/marketpulse-scan` with JSON content type and the configured auth header. Use an HTTP client with protected credential storage.

Check `GET /webhook/marketpulse-opportunities?mode=demo` and `GET /webhook/marketpulse-health?mode=demo` with the same authentication. Removing `?mode=demo` selects live state. Until a live snapshot exists, the live opportunities endpoint returns `success: false`.

## Optional collection

Scheduled runs default to a synthetic scan at 08:00 in Europe/Moscow. Live operation has two independent switches.

- Set `MARKETPULSE_SCHEDULE_LIVE=true` for the scheduled path.
- Send the literal JSON boolean `"demo_mode": false` for an authenticated API request.

Before using either, verify data access permission, regional response shapes, request volume, fee assumptions and retention. Use approved feeds where necessary. The storefront adapters may stop working when HTML or API formats change. The workflow accepts only its three named sources. Wildberries live scans require `MARKETPULSE_WB_DESTINATION_ID`. Keep this regional value outside the export.

## Optional delivery

Leave delivery disabled for local work. A live nonempty report can reach external integrations only when `MARKETPULSE_ENABLE_DELIVERY` is explicitly enabled and all four values are configured.

```text
MARKETPULSE_TELEGRAM_API_URL
MARKETPULSE_TELEGRAM_CHAT_ID
MARKETPULSE_SLACK_WEBHOOK_URL
MARKETPULSE_WAREHOUSE_WEBHOOK_URL
```

Runtime configuration reads permitted environment values before n8n Variables. Availability depends on the installation. Endpoints may contain credentials and appear in execution data. Use credential-backed nodes and restricted execution logs before any sensitive deployment. Keep all secrets out of the JSON export, screenshots and commits. The demo mode ignores these values.

A separate protected `POST /webhook/marketpulse-failure-intake` can record a compact error summary. It requires an upstream failure reporter. The workflow does not install a global error handler.
