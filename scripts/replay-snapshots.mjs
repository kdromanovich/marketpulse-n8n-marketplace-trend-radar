import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { replay } from './replay.mjs';

export const fixture = JSON.parse(readFileSync(new URL('../samples/synthetic-observations.json', import.meta.url)));

export async function scan(snapshot, staticData = {}) {
  const { runOne, runCode, analyze } = replay({ time: Date.parse(snapshot.at), staticData, variables: { MARKETPULSE_WB_DESTINATION_ID: "fixture" } });
  const queries = [...new Set(snapshot.responses.map(row => row.query))];
  const sources = [...new Set(snapshot.responses.map(row => row.source))];
  const policy = await runOne('Config · Build Runtime Policy', {
    trigger_type: 'schedule', requested_at: snapshot.at, request_payload: { queries, sources },
  });
  const { context } = await runOne('Config · Validate Scan Request', policy);
  // Use the export's actual request matrix. Canonical aliases share one fixture response.
  const byRequest = new Map();
  for (const row of snapshot.responses) {
    const query = row.query.normalize('NFC').trim().replace(/\s+/g, ' ');
    const key = JSON.stringify([row.source, query]);
    if (!byRequest.has(key)) byRequest.set(key, row);
  }
  const matrix = await runCode('Collect · Build Query–Marketplace Matrix', { context });
  const items = matrix.map(({ json: { request } }, index) => {
    const { source, query } = request;
    const row = byRequest.get(JSON.stringify([source, query])) ?? { error: 'No fixture for this request' };
    return { json: {
      context, request: { source, query, request_id: 'fixture-' + index },
      statusCode: row.statusCode, error: row.error, body: JSON.stringify({ products: row.products ?? [] }),
    } };
  });
  const collected = await runOne('Collect · Parse Live Marketplace Responses', items[0].json, items);
  return analyze(collected);
}

async function demo() {
  console.log('Synthetic parser replay | three snapshots | no network');
  const state = {};
  let latest;
  for (const snapshot of fixture.snapshots) {
    latest = await scan(snapshot, state);
    const { report } = latest.reportBundle;
    const q = report.data_quality;
    console.log(`${snapshot.at.slice(0, 10)} | ${q.received} parsed, ${q.rejected} rejected, ${q.duplicates_removed} duplicates, ${q.unique_products} unique`);
  }
  const product = latest.scored.scored_products.find(row => row.sku === 'S-64');
  const { report } = latest.reportBundle;
  assert.equal(product.baseline.rank, 2);
  assert.equal(product.features.review_velocity_per_day, 2);
  assert.equal(report.cross_market_gaps[0].price_spread_percent, 18);
  assert.equal(report.product_count, 3);
  console.log(`S-64 | same query, ${product.baseline_age_days} days | rank ${product.baseline.rank} to ${product.current_rank} | ${product.features.review_velocity_per_day} new reviews/day`);
  console.log('Weighted points |', JSON.stringify(product.weighted_points));
  console.log(`Risk penalty ${product.risk.risk_penalty} | score ${product.opportunity_score} | ${product.trend_stage}`);
  console.log('Confirmed same-item spread |', report.cross_market_gaps[0].price_spread_percent + '%');
  console.log('Source health |', report.source_health.map(s => s.source + ' ' + s.health).join(', '));
  console.log('S-128 missing fields |', report.top_opportunities.find(row => row.product_key === 'ozon:S-128').missing_fields.join(', '));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await demo();
