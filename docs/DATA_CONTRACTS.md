# Data contracts

## Scan request

`POST /webhook/marketpulse-scan` accepts a JSON object through Header Auth. The [sample request](../samples/scan-request.json) uses demo mode.

| Field | Rule |
| --- | --- |
| `demo_mode` | Boolean, defaults to true. Live API collection requires explicit false |
| `queries` | One to ten nonempty strings up to 120 characters. Trim, normalize to NFC and deduplicate |
| `sources` | Nonempty subset of `wildberries`, `ozon` and `yandex_market`. Unknown values fail validation |
| `max_results_per_query` | Integer from 5 to 50, default 20 per source and query |

Query keys use NFC, trimmed edges and a single internal space before deduplication. Omitted queries and sources use the configured defaults. The endpoint constructs source URLs internally. Callers cannot override delivery endpoints, cost assumptions or weights. The execution context holds a run ID, timestamp, trigger type, policy and optional request metadata.

## Source observations

The HTTP node returns text. The parser checks negative acknowledgements after decoding JSON and before collecting candidates. A failed response contributes zero products and a failed request. A successful empty response still lowers source health. The parser accepts a ruble suffix on major-unit prices only. A value such as `1 000 ₽` cannot become a review count, rating or minor-unit price.

Only successful HTTP 2xx items with an explicit status and no transport error enter parsing. Wildberries prices use integer minor units divided by 100. The other adapters read JSON or structured script data and accept numeric prices or localized decimal text such as `"1 000,00 ₽"`. A malformed price fails the quality gate. HTTP failures and empty pages remain in the request and health summaries.

| Field | Interpretation |
| --- | --- |
| `product_key` | Marketplace and SKU joined by a colon |
| `query`, `current_rank` | Position within this query's parsed candidates. Storefront layout can differ |
| `price`, `old_price` | RUB. Current price from 150 through 150,000 with at most two decimals before normalization. Wildberries minor-unit prices must be integers |
| `currency_method` | `reported`, `market_default` or `synthetic`. The same field determines code and provenance. Conflicting or malformed declared codes fail validation. Assumed currency cannot establish a spread. A provider name cannot mark a live row as synthetic |
| `rating`, `reviews_count`, `seller_count` | Nullable observations. Zero is a measured value |
| `sales_30d_proxy` | Legacy field name. A reported `salesCount` or `ordersCount` value, a synthetic count or null. The source period is unverified |
| `sales_proxy_method` | Source field name, `missing` or `demo_orders`. Reviews never populate this field |
| `in_stock` | True, false or null. Lack of evidence prevents price comparison and shortlist selection |
| `data_completeness` | Fraction present among SKU, title, price, rating, reviews, rank, seller count, sales proxy, stock and URL |
| `missing_fields` | Names of missing completeness inputs |

The [parser example](../samples/live-parser-fixture-output.json) contains synthetic HTTP responses. Its `collection_mode` identifies the adapter branch. The default 30-offer [report](../samples/demo-report.json) uses direct synthetic generation. The additional [three-snapshot input](../samples/synthetic-observations.json) uses a simulated clock.

## Deduplication and history

Select the most complete offer for each marketplace/SKU. Ties use query text, then rank and a stable comparison of commercial fields. The ranked set contains each SKU once. Its `query_observations` retain one sample per query, so a different winning query does not erase earlier ranks.

The baseline must match marketplace, SKU and query. Select the nearest observation to seven days ago within ±12 hours, preferring the newer one on an exact tie. A missing baseline yields neutral changes, momentum 50 and no `rising` or `breakout` label. Review growth requires both counts. Sales growth requires a positive baseline and a comparable proxy method. `review_comparable` and `sales_comparable` indicate whether a change was measured. A neutral feature can also mean evidence was unavailable.

## Scoring and interpretation

The model is `marketpulse_opportunity_v2`. Its components range from 0 to 100.

| Component | Weight | Inputs |
| --- | ---: | --- |
| Demand | 0.36 | Position 28%, rating 15%, review base 15%, sales proxy 24%, review velocity 18% |
| Momentum | 0.20 | Rank improvement 45%, sales proxy growth 40%, review velocity 15% |
| Unit economics | 0.22 | Score 50 at the target margin. Each margin percentage point changes it by 2.2 |
| Low competition | 0.14 | 100 minus a competition index from seller count, review base, sponsorship and discount |
| Quality | 0.08 | 100 times field completeness |

Unknown rating, review count, sales proxy and competition inputs receive a neutral component of 50. Missing observations remain null in the underlying product. `weighted_points` exposes each contribution. Subtract `risk_penalty`, clamp to 0–100 and round to two decimals. Stage comparisons use the unrounded score. Flags include low completeness, stock uncertainty, steep discounts and configured keyword rules.

A non-high-risk product with confirmed stock, completeness ≥ 0.75 and a valid baseline can reach `rising` at 68 or `breakout` at 80 with momentum ≥ 65. Other labels are `crowded`, `watch` or `avoid`. The shortlist requires the same stock, completeness and risk checks and an eligible stage, capped at 12 products, three per category and five per marketplace.

The default purchase cost assumption is 38% of price. Synthetic offers can override it. The model also subtracts assumed commission, logistics, advertising, return loss and taxes. The report publishes the rates in `model.economics_assumptions`. Treat suggested test budgets and margins as hypothetical inputs. The fixture does not establish commercial performance.

## Cross-market prices

Compare confirmed in-stock offers for the same currency, using a checksum-valid GTIN-8, GTIN-12, GTIN-13 or GTIN-14 and consistent pack size, or a complete brand/model/variant/pack identity when no GTIN is supplied. Invalid GTINs are excluded. GTIN and pack size accept digit strings or positive safe integers. Invalid arrays, objects and booleans cannot be coerced into a match. All GTIN aliases must agree after zero-padding to 14 digits. Pack-size aliases must agree numerically. Availability labels must be strings. A sold-out or discontinued label, explicit `available=false` or zero quantity overrides any positive signal. Unrecognized labels and invalid types make availability unknown. Preserve leading zeros. A missing pack size matches only another missing size under the same GTIN. Similar titles or a shared query cannot establish identity.

Use the cheapest eligible offer per marketplace. Report `(max − min) / min × 100` across at least two markets. `price_gap_signal` activates at 18% using integer minor units. Availability, fees and fulfillment restrictions still need verification.

## Delivery acknowledgements

If `status` is present, the adapter accepts `ok`, `success`, `succeeded`, `accepted` or `completed`, plus the action-specific values below. Case and outer whitespace are ignored. Other statuses fail confirmation. A status alone never authorizes an action. Any supplied `statusCode` or `status_code` must be an integer from 200 to 299. An error message or nonempty `errors` array or object vetoes confirmation.

To confirm a reply, every supplied decision field must agree. Only boolean `true` is valid for `ok`, `success`, `accepted` and `approved`. Only boolean `false` is valid for `rejected` and `failed`. Strings such as `"false"` cannot substitute for booleans. The same rule applies to supported `data`, `result` and object-valued `body` envelopes, up to eight objects in total. Unrecognized boolean fields in a receipt require an adapter. Keep unrelated metadata inside a separate metadata object. Flags alone do not replace the evidence required below. Catalog rows may also use the observation flags `available`, `sponsored`, `isAdvert`, `isAdv` and `isPromoted`. These fields are not delivery receipts. The local replay sends the parser a JSON string, matching the HTTP node’s text mode.

Delivery responses may also report `sent` or `stored`. Search payloads and product candidates use only the common statuses. A failed candidate invalidates the response, including a Wildberries product row with an error indicator. When a listing and its `offer` or `offers` object repeat fields, compare their evidence. A negative `available` flag or zero quantity anywhere prevents a spread. Model and variant aliases must agree after text normalization.

The three HTTP branches return `*_attempted` and `*_status` per channel. A transport error counts as an attempt with `failed`. A bare 2xx result is `unconfirmed`. A missing result is `missing`. An `accepted` result requires 2xx plus the channel receipt.

- Telegram requires `ok=true` and a positive integer `result.message_id`.
- Slack must return the text `ok`.
- The warehouse adapter must return `success=true` and the original `report_id`.

Acceptance alone does not prove eventual persistence or human receipt. Skipped delivery has its own mode and reason.

## Outputs

The [fresh scan response](../samples/demo-api-response.json) carries ranked opportunities, categories, matched spreads, shortlist, coverage, weights, assumptions and delivery metadata. `complete` means all sources produced rows for their requested searches. `partial` flags source gaps. `no_data` means there are no accepted products. Score and margin aggregates are null for an empty set and the fresh API response reports `success: false`.

The [CSV](../samples/demo-opportunities.csv) exports up to 15 offers. Missing values are empty. Text beginning with a spreadsheet formula indicator receives an apostrophe prefix. The [digest](../samples/demo-digest.md) summarizes up to ten opportunities.

- `GET /webhook/marketpulse-opportunities` retrieves the current live snapshot. Add `?mode=demo` for the separate synthetic result. Missing snapshots return `success: false`.
- `GET /webhook/marketpulse-health` supports the same selector. The [sample](../samples/health-response.json) shows the synthetic mode. Health is unknown before a snapshot, stale after 30 hours and degraded for missing or incomplete source results. The bounded error feed is shared across modes.
- `POST /webhook/marketpulse-failure-intake` records clipped workflow, execution, node and error names. The health response omits execution references, URLs and raw error messages.
