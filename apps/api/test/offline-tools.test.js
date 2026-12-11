import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../src/store.js';
import { listOfflineTools, runOfflineTool } from '../src/offline-tools.js';

test('offline tool registry advertises network-independent tools', () => {
  const tools = listOfflineTools();
  assert.ok(tools.length >= 5);
  assert.ok(tools.every((tool) => tool.mode === 'offline' && tool.networkRequired === false));
});

test('calculator and commission tools run without network access', () => {
  assert.deepEqual(runOfflineTool('calculator', { a: 9, b: 3, operation: 'multiply' }), {
    tool: 'calculator', result: 27
  });
  assert.deepEqual(runOfflineTool('commission.calculate', { amount: 100, ratePercent: 30 }), {
    tool: 'commission.calculate', amount: 100, ratePercent: 30, commission: 30, sellerReceives: 70
  });
});

test('local catalog search and inventory summary read SQLite-backed store records', () => {
  const store = createStore();
  store.listings.set('listing-1', { id: 'listing-1', title: 'Solar panel installation', category: 'energy', status: 'active' });
  assert.equal(runOfflineTool('catalog.search', { query: 'solar' }, store).count, 1);
  assert.equal(runOfflineTool('inventory.summary', {}, store).activeCount, 1);
});

test('quote tool creates a non-binding local draft only', () => {
  const result = runOfflineTool('quote.draft', { title: 'Website setup', amount: 120, currency: 'EUR', duration: '5 days' });
  assert.equal(result.status, 'draft_only');
  assert.equal(result.binding, false);
  assert.match(result.note, /No supplier was contacted/);
});

test('offline tools reject unsafe or unsupported input', () => {
  assert.throws(() => runOfflineTool('calculator', { a: 2, b: 0, operation: 'divide' }), /division by zero/);
  assert.throws(() => runOfflineTool('unknown', {}), /not found/);
});
