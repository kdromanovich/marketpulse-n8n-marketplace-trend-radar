import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixtureTime, replay } from '../scripts/replay.mjs';
import { fixture, scan } from '../scripts/replay-snapshots.mjs';

const variables = {
  MARKETPULSE_ENABLE_DELIVERY: 'true',
  MARKETPULSE_TELEGRAM_API_URL: 'https://telegram.example/ingest',
  MARKETPULSE_TELEGRAM_CHAT_ID: 'synthetic',
  MARKETPULSE_SLACK_WEBHOOK_URL: 'https://slack.example/ingest',
  MARKETPULSE_WAREHOUSE_WEBHOOK_URL: 'https://warehouse.example/ingest',
};
const good = { sku: 'A', title: 'Example product', price: 1490, currency: 'RUB' };
const at = new Date(fixtureTime).toISOString();
const snapshot = (products, extra = {}) => ({
  at, responses: [{ source: 'ozon', query: 'USB drives', statusCode: 200, products, ...extra }],
});

test('delivery endpoints validate without the URL global before collection', async () => {
  const { runOne } = replay({ variables });
  const policy = await runOne('Config · Build Runtime Policy', {
    trigger_type: 'api', demo_mode: false, request_payload: { sources: ['ozon'] },
  });
  const validate = () => runOne('Config · Validate Scan Request', policy);
  assert.equal(policy.context.config.integrations.enabled, true);
  await validate();
  for (const value of ['http://warehouse.example', 'https://user@warehouse.example',
    'https://warehouse..example/', 'https://warehouse.example:99999', 'https://127.0.0.1/']) {
    policy.context.config.integrations.warehouse_webhook_url = value;
    await assert.rejects(validate(), /warehouse_webhook_url/);
  }
});

test('manual and API demos cannot activate delivery or carry runtime endpoint values', async () => {
  const { runOne, analyze, condition } = replay({ variables });
  const api = await runOne('Context · API Scan Request', { body: {} });
  assert.equal(api.demo_mode, true);
  for (const input of [api, await runOne('Context · Manual Demo Request'), await runOne('Context · Scheduled Scan Request')]) {
    const policy = await runOne('Config · Build Runtime Policy', input);
    assert.equal(policy.context.config.integrations.enabled, false);
    assert(!JSON.stringify(policy).includes(variables.MARKETPULSE_TELEGRAM_API_URL));
    const validated = await runOne('Config · Validate Scan Request', policy);
    const { stagedSnapshot } = await analyze(await runOne('Collect · Generate Deterministic Demo Offers', validated));
    stagedSnapshot.context.config.integrations.enabled = true;
    assert.equal(condition('Route · External Delivery Enabled', stagedSnapshot), false);
  }
  const live = await runOne('Config · Build Runtime Policy', { trigger_type: 'schedule' });
  const report = { mode: 'live', product_count: 1 };
  assert.equal(condition('Route · External Delivery Enabled', { ...live, report }), true);
  report.product_count = 0;
  assert.equal(condition('Route · External Delivery Enabled', { ...live, report }), false);
});

test('invalid mode, query, source and non-integer bounds stop before collection', async () => {
  const { runOne } = replay();
  await assert.rejects(runOne('Context · API Scan Request', { body: { demo_mode: 'false' } }), /boolean/);
  const missingRegion = await runOne('Config · Build Runtime Policy', { trigger_type: 'api', demo_mode: false });
  await assert.rejects(runOne('Config · Validate Scan Request', missingRegion), /MARKETPULSE_WB_DESTINATION_ID/);
  for (const max_results_per_query of [null, 'n/a', -1, 4, 5.2, 51, Infinity]) {
    await assert.rejects(runOne('Config · Build Runtime Policy', { request_payload: { max_results_per_query } }), /integer/);
  }
  for (const request_payload of [{ queries: [{}] }, { queries: 'one' }, { sources: ['other'] }]) {
    await assert.rejects(runOne('Config · Build Runtime Policy', { request_payload }));
  }
});

test('HTTP failures, missing status and redirects contribute no products', async () => {
  for (const extra of [{ statusCode: 503 }, { statusCode: undefined }, { statusCode: 302 }, { error: { message: 'timeout' } }]) {
    const { reportBundle: { report }, api } = await scan(snapshot([good], extra));
    assert.equal(report.product_count, 0);
    assert.equal(report.kpis.average_score, null);
    assert.equal(report.status, 'no_data');
    assert.equal(report.source_health[0].health, 'down');
    assert.equal(api.api_envelope.success, false);
  }
});

test('unknown signals are distinct from zero and cannot qualify a price comparison', async () => {
  const zero = { ...good, sku: 'B', reviewsCount: 0, rating: 0, ordersCount: 0, available: false };
  const { scored, reportBundle: { report } } = await scan(snapshot([good, zero]));
  const [unknown, measured] = scored.scored_products;
  assert.equal(unknown.in_stock, null);
  assert.equal(unknown.rating, null);
  assert.equal(unknown.reviews_count, null);
  assert.equal(unknown.demand.components.review_base, 50);
  assert(unknown.risk.flags.includes('stock_unknown'));
  assert.equal(measured.in_stock, false);
  assert.equal(measured.reviews_count, 0);
  assert.equal(measured.demand.components.review_base, 0);
  assert(measured.risk.flags.includes('out_of_stock'));
  assert(unknown.data_completeness < measured.data_completeness);
  assert.equal(report.comparison_status.unavailable, 2);
  assert.equal(report.selected_products.length, 0);
});

test('per-query rank history survives SKU deduplication and a more recent snapshot', async () => {
  const state = {};
  const [first, middle, latest] = fixture.snapshots;
  await scan(first, state);
  assert.equal(state.marketpulse_product_state['ozon:S-64'].length, 2);
  await scan(middle, state);
  const result = await scan(latest, state);
  const report = result.reportBundle.report;
  const product = result.scored.scored_products.find(row => row.sku === 'S-64');
  assert.equal(product.baseline.query, 'USB drives');
  assert.equal(product.baseline.rank, 2);
  assert.equal(product.baseline_age_days, 7);
  assert.equal(product.features.review_velocity_per_day, 2);
  assert.equal(product.features.sales_growth_ratio, 0.3);
  assert.equal(report.status, 'partial');
  assert.equal(report.data_quality.rejected, 1);
  assert.equal(report.data_quality.duplicates_removed, 1);
  for (const row of report.top_opportunities) {
    const weighted = Object.values(row.weighted_points).reduce((a, b) => a + b);
    assert.equal(Number(Math.max(0, weighted - row.risk_penalty).toFixed(2)), row.opportunity_score);
  }
  await scan(middle, state);
  assert.equal(state.marketpulse_latest.generated_at, at);
});

test('permuting query responses cannot change the chosen offer or retained observations', async () => {
  const first = fixture.snapshots[0];
  const reversed = { ...first, responses: [...first.responses].reverse() };
  const a = await scan(first);
  const b = await scan(reversed);
  assert.deepEqual(a.engineered.products, b.engineered.products);
  assert.deepEqual(a.reportBundle.report.top_opportunities, b.reportBundle.report.top_opportunities);
});

test('a changed or missing sales proxy does not manufacture growth', async () => {
  const state = {};
  const prior = snapshot([{ ...good, ordersCount: 12 }]);
  prior.at = fixture.snapshots[0].at;
  await scan(prior, state);
  const { engineered } = await scan(snapshot([{ ...good, salesCount: 100, reviewsCount: 100 }]), state);
  const { features } = engineered.products[0];
  assert.equal(features.sales_comparable, false);
  assert.equal(features.sales_growth_ratio, 0);
  assert.equal(features.review_comparable, false);
  assert.equal(features.review_velocity_per_day, 0);
});

test('API demo cannot replace the live snapshot or disguise a degraded source', async () => {
  const state = {};
  await scan(snapshot([]), state);
  const before = structuredClone(state);
  const { runOne, analyze } = replay({ staticData: state });
  const policy = await runOne('Config · Build Runtime Policy', { trigger_type: 'api', demo_mode: true });
  const validated = await runOne('Config · Validate Scan Request', policy);
  await analyze(await runOne('Collect · Generate Deterministic Demo Offers', validated));
  assert.deepEqual(state.marketpulse_latest, before.marketpulse_latest);
  assert.deepEqual(state.marketpulse_product_state, before.marketpulse_product_state);
  assert.equal((await runOne('State · Read Latest Radar Snapshot')).report.mode, 'live');
  assert.equal((await runOne('Observe · Build Health Status')).overall_status, 'degraded');
  const demo = { query: { mode: 'demo' } };
  assert.equal((await runOne('State · Read Latest Radar Snapshot', demo)).report.mode, 'demo');
  assert.equal((await runOne('Observe · Build Health Status', demo)).overall_status, 'healthy');
});

test('spreadsheet exports neutralize formula-like text while retaining numeric prices', async () => {
  const { csv } = await scan(snapshot([{ ...good, title: '=SYNTHETIC("text")' }]));
  assert(csv.csv_export.includes("'=SYNTHETIC"));
  assert(csv.csv_export.includes(',1490,'));
});
