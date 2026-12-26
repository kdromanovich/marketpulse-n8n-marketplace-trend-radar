import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const {nodes} = JSON.parse(readFileSync(new URL('../workflows/marketpulse-marketplace-opportunity-radar.json', import.meta.url)));
const now = Date.parse('2026-12-10T08:00:00Z');
const at = days => new Date(now - days * 86400000).toISOString();
const context = {trigger_type: 'schedule', config: {demo_mode: false, sources: ['wildberries', 'ozon']}};
const a = {product_key: 'ozon:1', marketplace: 'ozon', query: 'USB stick', title: 'Flash 32GB', currency: 'RUB', in_stock: true, price: 1000, current_rank: 2, reviews_count: 40, sales_30d_proxy: 50, opportunity_score: 70};
const b = {...a, product_key: 'wildberries:2', marketplace: 'wildberries', title: 'Flash 128GB', price: 3000};
function run(name, input, store = {}, items = []) {
  const code = nodes.find(n => n.name === name).parameters.jsCode;
  class Clock extends Date { static now() { return now; } }
  const fn = new Function('$json', '$getWorkflowStaticData', 'Date', '$input', code);
  return fn({context, ...input}, () => store, Clock, {all: () => items})[0].json;
}
const gaps = (...scored_products) => run('Insight · Find Cross-Marketplace Price Gaps', {scored_products});
const stage = (store, days, price, product = a) => run('State · Stage Latest Radar Snapshot', {
  report: {kpis: {}, generated_at: at(days)}, scored_products: [{...product, price}]
}, store);
const features = (store, product = a) => run('Feature · Attach Seven-Day Baseline', {products: [product]}, store);

test('no 200% signal from mismatched 32GB and 128GB products under one query', () => {
  const result = gaps(a,b);
  assert.equal(result.cross_market_gaps.filter(g => g.price_gap_signal).length, 0);
  assert.equal(result.comparison_status.unidentified, 2);
});

test('7-day reference survives a more recent scan', () => {
  const store = {};
  stage(store, 7, 900);
  stage(store, 1, 1300);
  const [item] = features(store).products;
  assert.equal(item.baseline.price, 900);
  assert.equal(item.baseline_age_days, 7);
});

test('partial history stays explicit with neutral changes and no breakout', () => {
  const store = {};
  stage(store, 1, 900);
  const snapshot = features(store);
  const [item] = snapshot.products;
  assert.equal(item.baseline, null);
  assert.equal(item.baseline_age_days, null);
  assert.equal(snapshot.baseline_status.missing, 1);
  const values = run('Feature · Engineer Comparable Signals', snapshot);
  assert.equal(values.products[0].features.review_velocity_per_day, 0);
  const demand = run('Score · Demand and Momentum', values);
  assert.equal(demand.demand_by_key[a.product_key].momentum_score, 50);
  const scored = run('Score · Compose Explainable Opportunity Score', {
    ...demand, context: {config: {scoring: {opportunity_weights: {demand:1,momentum:0,economics:0,low_competition:0,data_quality:0}, breakout_threshold:1,rising_threshold:1,watch_threshold:1}, economics:{target_margin_percent:20}}},
    competition_by_key: {}, economics_by_key: {}, risk_by_key: {}
  });
  assert.equal(scored.scored_products[0].trend_stage, 'watch');
});

test('old flat state cannot establish search rank, stale rows excluded and replays bounded', () => {
  const store = {marketpulse_product_state: {[a.product_key]: {captured_at: at(7), price: 5}}};
  assert.equal(features(store).products[0].baseline, null);
  for(let days=20; days>=1; days--) stage(store, days, days*100);
  stage(store, 7.1, 999);
  stage(store, 7, 700);
  assert.equal(features(store).products[0].baseline.price, 700);
  assert.equal(features(store, {...a, query:'Other query'}).products[0].baseline, null);
  assert.equal(store.marketpulse_product_state[a.product_key].length, 9);
  const stale = {};
  stage(stale, 8, 800);
  assert.equal(features(stale).products[0].baseline, null);
});

test('compare lowest available price on each marketplace with GTIN checksum and currency', () => {
  const left = {...a, gtin: '4006381333931'};
  const right = {...b, title:a.title, gtin:'04006381333931', price:1180};
  const result = gaps(left, right, {...left, product_key:'ozon:3', price:1500, opportunity_score:99});
  const [gap] = result.cross_market_gaps;
  assert.equal(gap.price_spread_percent, 18);
  assert.equal(gap.price_gap_signal, true);
  assert.equal(gap.offers.length, 2);
  for(const alternative of [{currency:'USD'}, {gtin:'4006381333932'}, {in_stock:false}, {price:0}, {marketplace:'ozon'}]) {
    assert.equal(gaps(left,{...right,...alternative}).cross_market_gaps.length, 0);
  }
  assert.equal(gaps({...left,gtin:'4006381333932'},{...right,gtin:'4006381333932'}).cross_market_gaps.length, 0);
});

test('same model needs matching variant, brand and explicit pack size', () => {
  const meta = {brand:'Lens', model:'A1', variant:'32GB', pack_size:1};
  const compare = other => gaps({...a,...meta}, {...b,...meta, title:a.title,...other}).cross_market_gaps;
  assert.equal(compare({brand:' LENS '}).length,1);
  for(const other of [{brand:'other'},{model:'A2'},{variant:'128GB'},{pack_size:2},{pack_size:null},{variant:null}]) {
    assert.equal(compare(other).length,0);
  }
});

test('source adapters retain identity and respect zero inventory', () => {
  const inputs = [{json:{context,statusCode:200,request:{source:'wildberries',query:a.query},body:{products:[{name:a.title,id:1,gtin13:'4006381333931',priceU:100000,currency:'RUB',totalQuantity:0}]}}},
    {json:{context,statusCode:200,request:{source:'ozon',query:a.query},body:{products:[{title:a.title,sku:2,gtin:'4006381333931',price:800,currency:'RUB',available:true}]}}}];
  const raw = run('Collect · Parse Live Marketplace Responses', {}, {}, inputs).raw_products;
  assert.equal(raw[0].in_stock, false);
  assert.equal(raw[0].gtin, raw[1].gtin);
  assert.equal(gaps(...raw).cross_market_gaps.length,0);
  assert.equal(gaps({...raw[0],in_stock:true},raw[1]).cross_market_gaps[0].price_spread_percent,25);
});

test('history eviction keeps freshest keys and demo runs leave history unchanged', () => {
  const store = {marketpulse_product_state: Object.fromEntries(
    Array.from({length:2000}, (_, i) => ['ozon:old-' + i, {captured_at:at(i+1)}])
  )};
  stage(store,0,900);
  assert.equal(Object.keys(store.marketpulse_product_state).length,2000);
  assert.ok(!store.marketpulse_product_state['ozon:old-1999']);
  const before = structuredClone(store.marketpulse_product_state);
  run('State · Stage Latest Radar Snapshot', {
    context:{...context,config:{demo_mode:true}},
    report:{kpis:{}, generated_at:at(0)}, scored_products:[b]
  },store);
  assert.deepEqual(store.marketpulse_product_state,before);
});

test('identical GTIN with conflicting explicit bundle sizes does not trigger a spread', () => {
  const items = [{...a,pack_size:2},{...b,pack_size:1}].map(item => ({...item,gtin:'4006381333931'}));
  assert.equal(gaps(...items).cross_market_gaps.length,0);
});
