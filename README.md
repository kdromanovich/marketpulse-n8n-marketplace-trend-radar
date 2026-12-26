# MarketPulse

[![Workflow checks](https://github.com/kdromanovich/marketpulse-n8n-marketplace-trend-radar/actions/workflows/validate.yml/badge.svg)](https://github.com/kdromanovich/marketpulse-n8n-marketplace-trend-radar/actions/workflows/validate.yml)

[По-русски](README_RU.md) · [Demo output](docs/demo.txt) · [n8n export](workflows/marketpulse-marketplace-opportunity-radar.json) · [Architecture](docs/ARCHITECTURE.md) · [Contracts](docs/DATA_CONTRACTS.md) · [Setup](docs/SETUP.md)

**A 64 GB drive moves up one position. Did demand change, or did the search query change?**

MarketPulse ranks product offers, keeps a separate rank history for each query and explains the points behind each result. It compares prices only for matching items with confirmed stock and currency. The n8n workflow includes adapters for Wildberries, Ozon and Yandex Market formats.

## Replay three snapshots

Use Node.js 22+ with npm from the repository root. No dependencies, credentials or network requests are required.

```sh
npm run --silent demo
```

The first run scores 30 synthetic offers. The second passes [fictional HTTP responses](samples/synthetic-observations.json) through the collection parser and scoring nodes. Both use a simulated clock. **All included data is synthetic.** No live marketplace measurements are claimed.

| Observation in the second run | Processing decision |
| --- | --- |
| One SKU at rank 1 for “Flash storage” and rank 2 for “USB drives” | Keep both ranks and score the SKU once |
| Another snapshot arrives one day before evaluation | Select the same-query observation seven days back |
| 70 reviews become 84 | Compute two additional reviews per day |
| Matched offers at ₽1,000 and ₽1,180 | Report an 18% spread |
| Another item has no stock data | Preserve `null` and exclude it from price comparisons |
| HTTP 503 contains a convincing product row | Discard the body and report the source problem |

### Why S-64 scored 68.28

| Component | Weight | Points in the fixture |
| --- | ---: | ---: |
| Demand | 36% | 26.0676 |
| Momentum | 20% | 16.5400 |
| Estimated unit economics | 22% | 8.5800 |
| Low competition | 14% | 9.0888 |
| Field completeness | 8% | 8.0000 |

The sum is 68.2764. This fixture has zero risk penalty. The unrounded score clears the `rising` threshold of 68 and the item has a comparable baseline. [Read the assumptions](docs/DATA_CONTRACTS.md#scoring-and-interpretation) before changing the rules. Review counts and order fields are proxies. Purchase costs and rates are assumed. The score has no measured predictive accuracy for sales or profit.

## Inspect a complete run

[JSON report](samples/demo-report.json) · [CSV](samples/demo-opportunities.csv) · [Markdown digest](samples/demo-digest.md) · [API response](samples/demo-api-response.json) · [Health](samples/health-response.json)

```mermaid
flowchart LR
    A["Synthetic offers or adapter responses"] --> B["Validate and group by SKU"]
    B --> C["Query-specific history"]
    C --> D["Score and list missing fields"]
    D --> E["Compare like-for-like items"]
    E --> F["JSON, CSV and Markdown"]
    F --> G["Separate demo and live snapshots"]
```

The [adapter tests](tests/provider-contracts.test.mjs) exercise all three sources. Currency conflicts and fractional minor units fail validation before scoring. The run mode controls synthetic provenance. A failed JSON response is rejected even inside HTTP 200 text. Currency suffixes belong only on major-unit prices. Conflicting GTINs and out-of-stock labels rule out a price comparison. Repeated spaces are normalized before creating search requests. Delivery logs distinguish an attempted request from a provider acknowledgement. A conflicting flag such as `rejected=true`, an unknown boolean control, a nonempty error map or a non-2xx code vetoes confirmation.

## Verify or integrate

```sh
npm test
```

Tests also use Python 3.12. They cover comparable identities, stock, malformed prices, duplicate ordering, missing signals, source failures, history retention and isolation of demo state. The local runner executes exported JavaScript, selected conditions and explicit joins. It does not start n8n or validate current storefronts.

Import the inactive [workflow](workflows/marketpulse-marketplace-opportunity-radar.json) for the manual example. Manual, scheduled and API runs default to synthetic data. External delivery requires a nonempty live report and explicit configuration. Real use needs authorized data sources, verified regional responses and durable storage for concurrent workers. See [Setup](docs/SETUP.md).

For live delivery, use HTTPS endpoints with dotted ASCII DNS names. The [validation test](tests/data-quality.test.mjs) checks all required destinations before collection without assuming the n8n runner provides a global `URL`. Enforce outbound network restrictions separately.

[MIT license](LICENSE)
