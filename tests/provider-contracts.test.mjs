import assert from 'node:assert/strict';
import { test } from 'node:test';
import { replay } from '../scripts/replay.mjs';
import { fixture, scan } from '../scripts/replay-snapshots.mjs';

async function pair(edit = () => {}) {
  const snapshot = structuredClone(fixture.snapshots.at(-1));
  snapshot.responses = snapshot.responses.slice(0, 2);
  const [left, right] = snapshot.responses;
  left.products = left.products.slice(0, 1);
  edit(left.products[0], right.products[0], snapshot.responses);
  const { reportBundle: { report }, scored } = await scan(snapshot);
  return { report, products: scored.scored_products };
}

test('currency and its provenance come from the same source across all adapters', async () => {
  for (const source of ['ozon', 'yandex_market']) {
    for (const value of ['USD', ['RUB'], true]) {
      const { report } = await pair((left, right, rows) => {
        rows[0].source = source;
        delete right.currency;
        right.offers = { priceCurrency: value };
      });
      assert.equal(report.cross_market_gaps.length, 0);
      assert.equal(report.product_count, 1);
    }
  }
  const mismatch = await pair(left => { left.offer = { priceCurrency: 'USD' }; });
  assert.equal(mismatch.report.product_count, 1);
  const alias = await pair(left => { left.offers = { currency: 'USD' }; });
  assert.equal(alias.report.cross_market_gaps.length, 0);
  const valid = await pair((_, right) => { delete right.currency; right.offers = { priceCurrency: 'rub' }; });
  assert.equal(valid.report.cross_market_gaps[0].price_spread_percent, 18);
});

test('a provider cannot self-declare demo provenance', async () => {
  for (const source of ['ozon', 'wildberries', 'yandex_market']) {
    const { products, report } = await pair((left, right, rows) => {
      if (source === 'yandex_market') rows[0].source = source;
      const row = source === 'wildberries' ? right : left;
      delete row.currency;
      row.provider = 'deterministic_demo';
    });
    const offer = products.find(row => row.marketplace === source);
    assert.equal(offer.currency_method, 'market_default');
    assert.equal(offer.sales_proxy_method, 'ordersCount');
    assert.equal(report.cross_market_gaps.length, 0);
  }
});

test('arrays, objects and booleans cannot stand in for codes, pack sizes or stock labels', async () => {
  for (const edit of [
    left => { left.gtin = [left.gtin]; },
    (_, right) => { right.gtin13 = [right.gtin13]; },
    (left, right) => { left.pack_size = true; right.pack_size = 1; },
    (left, right) => { left.packSize = [1]; right.packSize = 1; },
    left => { delete left.available; left.availability = ['InStock']; },
    (_, right) => { right.availability = {}; },
  ]) {
    assert.equal((await pair(edit)).report.cross_market_gaps.length, 0, String(edit));
  }
  const { runOne } = replay();
  for (const change of [{ gtin: ['4006381333931'] }, { pack_size: true }, { currency: ['RUB'] }]) {
    const { products } = await pair();
    products.forEach(p => { p.pack_size = 1; });
    Object.assign(products[0], change);
    const result = await runOne('Insight · Find Cross-Marketplace Price Gaps', { scored_products: products });
    assert.equal(result.cross_market_gaps.length, 0);
  }
});

test('reject fractional cents and values outside the accepted range before rounding', async () => {
  for (const source of ['ozon', 'yandex_market']) {
    for (const price of [149.9999, 1000.002, '1000,002', 150000.001, Infinity, ['1000']]) {
      const { report } = await pair((left, _, rows) => {
        left.price = price;
        rows[0].source = source;
      });
      assert.equal(report.product_count, 1, String(price));
      assert.equal(report.cross_market_gaps.length, 0);
    }
  }
  assert.equal((await pair((_, right) => { right.salePriceU = 118000.1; })).report.product_count, 1);
  for (const price of [150, 150.01, '1 000,00 ₽', 150000]) {
    assert.equal((await pair(left => { left.price = price; })).report.product_count, 2);
  }
});

test('query whitespace is normalized before the request matrix and observation history', async () => {
  const { runOne, runCode } = replay();
  const request_payload = { queries: [' USB drives ', 'USB  drives', 'USB\u00a0drives'], sources: ['ozon'] };
  const config = await runOne('Config · Build Runtime Policy', { trigger_type: 'schedule', request_payload });
  const validated = await runOne('Config · Validate Scan Request', config);
  assert.deepEqual(validated.context.config.queries, ['USB drives']);
  const matrix = await runCode('Collect · Build Query–Marketplace Matrix', validated);
  assert.equal(matrix.length, 1);
  assert.equal(matrix[0].json.request.query, 'USB drives');
  const snapshot = structuredClone(fixture.snapshots.at(-1));
  snapshot.responses = [snapshot.responses[0]];
  snapshot.responses.push({ ...snapshot.responses[0], query: 'USB  drives' });
  const { reportBundle: { report } } = await scan(snapshot);
  assert.equal(report.request_log.length, 1);
  assert.equal(report.data_quality.received, 4);
});

const providers = ['Deliver · Send Telegram Digest', 'Deliver · Send Slack Summary', 'Deliver · Upsert Warehouse Snapshot'];
async function delivery(responses, branches = {}) {
  const { runOne } = replay();
  const report = { report_id: 'report-1' };
  const result = await runOne('Deliver · Consolidate Delivery Status', {}, responses.map(json => ({ json })), {
    'State · Stage Latest Radar Snapshot': [{ json: { report } }], ...branches,
  });
  assert.deepEqual(result.report, report);
  return result.delivery_status;
}

test('timeouts are attempts, bare HTTP success is unconfirmed, and each receipt has its own contract', async () => {
  const timeouts = await delivery(Array(3).fill({ error: 'timeout' }));
  const empty = await delivery(Array(3).fill({ statusCode: 200 }));
  for (const provider of ['telegram', 'slack', 'warehouse']) {
    assert.equal(timeouts[provider + '_attempted'], true);
    assert.equal(timeouts[provider + '_status'], 'failed');
    assert.equal(empty[provider + '_status'], 'unconfirmed');
  }
  const success = [
    { telegram_delivery: { statusCode: 200, body: { ok: true, result: { message_id: 4 } } } },
    { statusCode: 200, slack_delivery: 'ok' },
    { statusCode: 202, body: { success: true, report_id: 'report-1' } },
  ];
  const accepted = await delivery(success);
  for (const name of ['telegram', 'slack', 'warehouse']) assert.equal(accepted[name + '_status'], 'accepted');
  const mixed = await delivery(success, {
    [providers[0]]: [{ json: { ...success[0], success: false } }],
    [providers[1]]: [{ json: { errorMessage: 'timeout' } }],
    [providers[2]]: [{ json: { statusCode: 202, body: { success: true, report_id: 'old' } } }],
  });
  assert.equal(mixed.telegram_status, 'failed');
  assert.equal(mixed.slack_status, 'failed');
  assert.equal(mixed.warehouse_status, 'unconfirmed');
  const denied = structuredClone(success);
  denied[0].telegram_delivery.body.result.accepted = false;
  denied[2].body.data = { status: 'pending' };
  const negative = await delivery(denied);
  assert.equal(negative.telegram_status, 'failed');
  assert.equal(negative.warehouse_status, 'failed');
});

test('HTTP 200 cannot mask provider failures in the actual text response mode', async () => {
  const { runOne } = replay();
  for (const source of ['ozon', 'yandex_market', 'wildberries']) {
    const products = [{ id: 7, sku: 'S-1', price: 200, salePriceU: 20000, title: 'Demo product 123', currency: 'RUB' }];
    const context = { config: { sources: [source], queries: ['USB drives'], demo_mode: false } };
    const request = { source, query: 'USB drives' };
    const parse = body => runOne('Collect · Parse Live Marketplace Responses', { context, request, statusCode: 200, body });
    for (const payload of [{ success: false, error: 'provider failed', products }, { data: { accepted: false, products } }]) {
      for (const body of [payload, JSON.stringify(payload)]) {
        const result = await parse(body);
        assert.equal(result.request_log[0].successful, false);
        assert.equal(result.source_health[0].health, 'down');
        assert.deepEqual(result.raw_products, []);
      }
    }
    const success = await parse(JSON.stringify({ success: true, products }));
    assert.equal(success.request_log[0].successful, true);
    assert.equal(success.raw_products.length, 1);
  }
});

test('identity aliases must agree and an out-of-stock signal overrides positive stock', async () => {
  for (const edit of [
    left => { left.gtin13 = '5901234123457'; },
    (_, right) => { right.ean = '5901234123457'; },
    (left, right) => { left.packSize = 1; left.pack_size = 2; right.pack_size = 1; },
    left => { left.offers = { availability: 'https://schema.org/OutOfStock' }; left.availability = 'https://schema.org/InStock'; },
    (_, right) => { right.quantity = 0; },
  ]) assert.equal((await pair(edit)).report.cross_market_gaps.length, 0, String(edit));
  const valid = await pair(left => { left.gtin14 = '0' + left.gtin; });
  assert.equal(valid.report.cross_market_gaps[0].price_spread_percent, 18);
});

test('currency suffixes are reserved for major-unit prices, never counters, ratings or minor units', async () => {
  const { products } = await pair((left, right) => {
    left.price = '1 000 ₽';
    left.reviewsCount = '1 000 ₽';
    left.ordersCount = '130 руб.';
    left.rating = '4.8 RUB';
    right.feedbacks = '1 000';
  });
  const offer = products.find(p => p.marketplace === 'ozon');
  assert.equal(offer.price, 1000);
  assert.equal(offer.reviews_count, null);
  assert.equal(offer.sales_30d_proxy, null);
  assert.equal(offer.rating, null);
  assert.equal(products.find(p => p.marketplace === 'wildberries').reviews_count, 1000);
  assert.equal((await pair((left, right) => { right.salePriceU = '118000 ₽'; })).report.product_count, 1);
});


test('failed Wildberries rows and contradictory offer stock cannot establish a spread', async () => {
  const failed = await pair((_, right) => { right.success = false; right.error = 'provider failure'; });
  assert.equal(failed.report.product_count, 1);
  assert.equal(failed.report.cross_market_gaps.length, 0);
  for (const detail of [{ available: false }, { quantity: 0 }, { totalQuantity: 0 }, { available: ['true'] }]) {
    for (const key of ['offers', 'offer']) {
      const result = await pair(left => { left[key] = detail; });
      assert.equal(result.report.cross_market_gaps.length, 0);
    }
  }
});

test('model fallback requires unambiguous variant, model and pack aliases', async () => {
  const byModel = aliases => pair((left, right) => {
    delete left.gtin;
    delete right.gtin13;
    const identity = { brand: 'Demo brand', model: 'Pro', variant: '64G', packSize: 1 };
    Object.assign(left, identity, aliases);
    Object.assign(right, identity);
  });
  for (const extra of [{ variantName: '128G' }, { modelName: 'Plus' }, { offers: { packSize: 2 } }]) {
    assert.equal((await byModel(extra)).report.cross_market_gaps.length, 0);
  }
  const match = await byModel({ variantName: ' 64g ', modelName: 'PRO' });
  assert.equal(match.report.cross_market_gaps[0].match_method, 'model_variant_pack');
});


test('a rejected text response contributes no products or successful requests', async () => {
  const { runOne } = replay();
  const source = 'ozon';
  const request = { source, query: 'test' };
  const context = { config: { sources: [source], queries: [request.query] } };
  const products = [{ sku: 'S-1', price: 200, title: 'Demo product 123', currency: 'RUB', available: true }];
  const parse = extra => runOne('Collect · Parse Live Marketplace Responses', {
    context, request, statusCode: 200, body: JSON.stringify({ products, ...extra }),
  });
  for (const veto of [
    { rejected: true }, { accepted: true, data: { rejected: true } }, { result: { data: { failed: true } } },
    { approved: false }, { rejected: 'false' }, { unsupportedDecision: false },
  ]) {
    const result = await parse(veto);
    assert.equal(result.request_log[0].successful, false);
    assert.equal(result.raw_products.length, 0);
    assert.equal(result.source_health[0].successful_requests, 0);
  }
  const good = await parse({ accepted: true, rejected: false });
  assert.equal(good.raw_products.length, 1);
  assert.equal(good.request_log[0].successful, true);
});

test('delivery rejection overrides apparent channel evidence without affecting another channel', async () => {
  const seen = await delivery([
    { statusCode: 200, body: { ok: true, result: { message_id: 5, rejected: true } } },
    { statusCode: 200, body: 'ok' },
    { statusCode: 200, body: { success: true, report_id: 'report-1', data: { rejected: true } } },
  ]);
  assert.equal(seen.telegram_status, 'failed');
  assert.equal(seen.warehouse_status, 'failed');
  assert.equal(seen.slack_status, 'accepted');
});
