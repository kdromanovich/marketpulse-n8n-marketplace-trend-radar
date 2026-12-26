import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workflowPath = path.join(projectRoot, 'workflows', 'marketpulse-marketplace-opportunity-radar.json');
export const workflow = JSON.parse(fs.readFileSync(workflowPath, 'utf8'));
// Leave the last parameter (URL) undefined, matching the n8n task runner.
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
// Fixed synthetic timestamps and suffixes make sample exports reproducible.
export const fixtureTime = Date.parse('2026-12-10T08:00:00Z');
export function replay({ time = fixtureTime, variables = {}, staticData = {} } = {}) {
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [time])); }
    static now() { return time; }
  }
  const math = Object.create(Math);
  math.random = () => 0.123456789;
  const executedCodeNodes = new Set();

  const codeByName = new Map(
    workflow.nodes
      .filter((node) => node.type === 'n8n-nodes-base.code')
      .map((node) => [node.name, node.parameters.jsCode]),
  );

  async function runCode(name, json = {}, inputItems, selectorData = {}) {
    const code = codeByName.get(name);
    assert.ok(code, `Code node not found: ${name}`);
    const items = inputItems || [{ json }];
    const selector = (nodeName) => {
      const selected = selectorData[nodeName] || [];
      return {
        all: () => selected,
        first: () => selected[0],
        last: () => selected[selected.length - 1],
      };
    };
    const fn = new AsyncFunction('$json', '$input', '$getWorkflowStaticData', '$', '$vars', '$env', 'Date', 'Math', 'URL', code);
    const result = await fn(
      json,
      { all: () => items, first: () => items[0], last: () => items[items.length - 1] },
      () => staticData,
      selector,
      variables,
      {},
      Clock,
      math,
    );
    assert.ok(Array.isArray(result), `${name} must return an item array`);
    executedCodeNodes.add(name);
    return result;
  }

  function condition(name, json) {
    const checks = workflow.nodes.find(node => node.name === name).parameters.conditions.conditions;
    assert.equal(checks.length, 1);
    assert.equal(checks[0].operator.operation, 'true');
    const value = new Function('$json', 'return (' + checks[0].leftValue.slice(3, -2) + ')')(json);
    assert.equal(typeof value, 'boolean');
    return value;
  }

  async function runOne(name, json = {}, inputItems, selectorData) {
    const output = await runCode(name, json, inputItems, selectorData);
    assert.ok(output[0]?.json, `${name} returned no JSON item`);
    return output[0].json;
  }

  function mergeJson(...items) {
    return Object.assign({}, ...items);
  }

  async function analyze(collection) {
    const wb = await runOne('Normalize · Wildberries Contract', collection);
    const ozon = await runOne('Normalize · Ozon Contract', collection);
    const yandex = await runOne('Normalize · Yandex Market Contract', collection);
    let data = await runOne('Normalize · Build Canonical Product Contract', mergeJson(wb, ozon, yandex));
    data = await runOne('Normalize · Clean Titles and Taxonomy', data);
    data = await runOne('Quality · Validate Commercial Fields', data);
    data = await runOne('Quality · Deduplicate Marketplace Offers', data);
    data = await runOne('Feature · Attach Seven-Day Baseline', data);
    data = await runOne('Feature · Engineer Comparable Signals', data);
    const engineered = structuredClone(data);

    const demand = await runOne('Score · Demand and Momentum', engineered);
    const competition = await runOne('Score · Competitive Pressure', engineered);
    const economics = await runOne('Score · Unit Economics', engineered);
    const risk = await runOne('Score · Risk and Compliance', engineered);
    data = await runOne('Score · Compose Explainable Opportunity Score', mergeJson(demand, competition, economics, risk));
    const scored = structuredClone(data);

    const ranking = await runOne('Insight · Rank Product Opportunities', scored);
    const categories = await runOne('Insight · Build Category Opportunity Map', scored);
    const priceGaps = await runOne('Insight · Find Cross-Marketplace Price Gaps', scored);
    const selection = await runOne('Insight · Build Diversified Product Set', scored);
    data = await runOne('Report · Build Executive Opportunity Radar', mergeJson(ranking, categories, priceGaps, selection));
    const reportBundle = structuredClone(data);

    const markdown = await runOne('Export · Render Markdown Digest', reportBundle);
    const csv = await runOne('Export · Render CSV Opportunities', reportBundle);
    const api = await runOne('Export · Build JSON API Envelope', reportBundle);
    data = await runOne('State · Stage Latest Radar Snapshot', mergeJson(markdown, csv, api));
    const stagedSnapshot = structuredClone(data);
    return { engineered, scored, reportBundle, markdown, csv, api, stagedSnapshot };
  }
  return { runOne, runCode, analyze, condition, codeByName, executedCodeNodes };
}
