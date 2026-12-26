# Architecture

## System boundary

MarketPulse is one importable n8n workflow with manual, scheduled and authenticated API triggers. The manual trigger is a network-free demonstration. Scheduled and on-demand runs also default to synthetic data. Live adapters require explicit opt-in. Two read APIs expose the latest committed snapshot and its health, while a fourth protected webhook accepts failure events.

The 77-node export includes 37 Code nodes and 13 Merge nodes. The local tests exercise all Code nodes.

## Processing topology

```mermaid
flowchart TD
    subgraph Entry[Entry and policy]
        M["Manual demo"]
        S["Daily schedule"]
        A["Authenticated scan API"]
        C["Runtime policy + validation"]
        M --> C
        S --> C
        A --> C
    end

    subgraph Collection[Collection]
        R{"Demo mode"}
        D["Generate fictional offers"]
        Q["Build request matrix"]
        H["HTTP + request-context join"]
        R -->|Yes| D
        R -->|No| Q
        Q --> H
    end

    subgraph Intelligence[Intelligence]
        N["Normalize + quality gate"]
        F["Baseline + features"]
        E["Four scoring engines"]
        I["Rank + category + price gaps + selection"]
        N --> F --> E --> I
    end

    subgraph Output[Output and state]
        O["Executive radar"]
        X["JSON + CSV + Markdown"]
        P["Static snapshot"]
        V["Optional delivery"]
        O --> X --> P --> V
    end

    C --> R
    D --> N
    H --> N
    I --> O
```

## Phase responsibilities

| Phase | Responsibility | Important invariant |
|---|---|---|
| Context | Normalize manual, scheduled, and API triggers | Downstream nodes receive the same envelope |
| Config | Build an allow-listed policy and validate weights/integrations | Delivery fails closed when runtime values are incomplete |
| Collection | Generate fictional data or make bounded requests | A caller cannot inject an arbitrary collection URL |
| Join | Reattach request context to each HTTP response | Parser always knows source, query, request ID, and timing |
| Normalize | Adapt three source shapes into `marketpulse.product.v1` | Marketplace-specific parsing stays isolated |
| Quality | Clean, validate, and deduplicate | Invalid products are counted and excluded before scoring |
| Feature | Attach a seven-day baseline and comparable signals | No comparable history gives neutral changes and no rising or breakout label |
| Score | Compute demand, momentum, competition, economics, and risk | Every component and penalty remains inspectable |
| Insight | Rank products and build decision-oriented slices | Price gaps require matching identity, currency and available offers on distinct marketplaces |
| Export | Render the same report as JSON, CSV, and Markdown | Output formats share one executive report |
| State | Stage latest snapshot and bounded history | Manual executions do not persist static data |
| Delivery | Optionally post to three destinations | Disabled in demos and empty runs. Responses are consolidated without losing the report |
| Observe | Expose freshness and accept failure events | Health output omits execution URLs and internal references |

## Live collection sequence

```mermaid
sequenceDiagram
    participant Trigger
    participant Matrix as Request matrix
    participant HTTP as Marketplace HTTP
    participant Parser
    Trigger->>Matrix: Validated queries and sources
    Matrix->>HTTP: Encoded URL + request context
    HTTP-->>Parser: Response joined with original context
    Parser-->>Parser: Source-specific extraction and health summary
```

`Collect · Join Request Context + HTTP Response` is intentionally explicit. An HTTP node may emit a response-focused item, so relying on request fields to survive implicitly makes response attribution fragile. The positional join retains the original allow-listed request envelope and combines it with status, headers, body, or a continued error item.

## Scoring fan-out and join

Demand and momentum, competition, unit economics and risk run in four branches. Each returns one dictionary keyed by `marketplace:sku`. Position-based merges restore a single envelope. The ranker, category map, price comparisons and constrained shortlist all read that envelope. The [contract](DATA_CONTRACTS.md#scoring-and-interpretation) documents weights, missing signals and risk penalties.

## State model

| Workflow static data key | Purpose | Bound |
| --- | --- | --- |
| `marketpulse_latest` / `marketpulse_demo_latest` | Latest report and exports in each mode | One per mode |
| `marketpulse_runs` / `marketpulse_demo_runs` | Run summaries | 30 per mode |
| `marketpulse_product_state` | Live rank and commercial observations | 2,000 products, nine observed UTC days per key and ten queries per day |
| `marketpulse_errors` | Shared failure intake | 50 events |

A later-finishing older snapshot cannot replace a newer report in the same in-memory store. Rank history keeps the newest observation within a query and UTC day. Demo observations never enter live history. A static data object does not coordinate concurrent executions. Use a transactional database for larger catalogs or overlapping writers.

## Failure boundaries

- Validation rejects malformed modes, unknown sources, invalid limits and unavailable required configuration before collection.
- Only usable HTTP 2xx responses enter parsing. Empty or unsuccessful inputs affect source health. The request duration includes queue and batch processing time.
- A partial result exposes the coverage gap. An empty set has no average score and cannot trigger delivery.
- Delivery requires a nonempty live result, explicit enablement and configured HTTPS destinations. The delivery summary separates transport attempts, errors and [channel acknowledgements](DATA_CONTRACTS.md#delivery-acknowledgements). Downstream persistence still needs independent verification.
- Health output omits raw error text and execution references. Protect all intake endpoints and retain only necessary execution data.

## Offline reproduction

`scripts/replay.mjs` executes the checked-in JavaScript with in-memory static data, scripted responses, a fixed clock and repeatable run IDs. It simulates the joins explicitly and evaluates selected routing conditions. The 30-offer run exercises every Code node. `scripts/replay-snapshots.mjs` feeds three synthetic snapshots through the parser and the same scoring pipeline. The replay does not run the n8n scheduler, network nodes, credentials, callbacks or durable static storage.
