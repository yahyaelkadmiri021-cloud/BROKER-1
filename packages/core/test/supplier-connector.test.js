import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSupplierConnector,
  getSupplierConnectorManifest,
  invokeSupplierConnector
} from '../src/supplier-connector.js';

test('creates a versioned read-only supplier connector with declared operations only', () => {
  const connector = createSupplierConnector({
    id: 'supplier-demo',
    name: 'Supplier Demo',
    capabilities: ['availability.check', 'catalog.search', 'catalog.search'],
    operations: {
      searchCatalog: async () => [],
      checkAvailability: async () => ({ status: 'request_confirmation' })
    }
  });

  assert.equal(connector.protocol, 'broker-supplier/1');
  assert.deepEqual(connector.capabilities, ['availability.check', 'catalog.search']);
  assert.equal(Object.isFrozen(connector), true);
  assert.equal(Object.isFrozen(connector.operations), true);
  assert.deepEqual(getSupplierConnectorManifest(connector), {
    protocol: 'broker-supplier/1',
    connector: { id: 'supplier-demo', name: 'Supplier Demo' },
    capabilities: ['availability.check', 'catalog.search']
  });
});

test('rejects unknown capabilities and capabilities without a handler', () => {
  assert.throws(() => createSupplierConnector({
    id: 'supplier-demo', name: 'Supplier Demo', capabilities: ['orders.submit']
  }), /unsupported supplier connector capability/);

  assert.throws(() => createSupplierConnector({
    id: 'supplier-demo', name: 'Supplier Demo', capabilities: ['catalog.search']
  }), /missing supplier connector operation/);
});

test('invokes only declared operations and passes the abort signal separately', async () => {
  const controller = new AbortController();
  let received;
  const connector = createSupplierConnector({
    id: 'supplier-demo',
    name: 'Supplier Demo',
    capabilities: ['catalog.search'],
    operations: {
      searchCatalog: async (input, options) => {
        received = { input, signal: options.signal };
        return { items: [] };
      }
    }
  });

  assert.deepEqual(await invokeSupplierConnector(connector, 'catalog.search', { query: 'coffee' }, { signal: controller.signal }), { items: [] });
  assert.deepEqual(received, { input: { query: 'coffee' }, signal: controller.signal });
  await assert.rejects(
    invokeSupplierConnector(connector, 'availability.check', {}, {}),
    /capability is not available/
  );
  await assert.rejects(
    invokeSupplierConnector(connector, 'catalog.search', [], {}),
    /input must be an object/
  );
});

test('does not invoke an operation when its abort signal is already cancelled', async () => {
  const controller = new AbortController();
  controller.abort();
  let called = false;
  const connector = createSupplierConnector({
    id: 'supplier-demo',
    name: 'Supplier Demo',
    capabilities: ['catalog.search'],
    operations: { searchCatalog: async () => { called = true; return []; } }
  });

  await assert.rejects(
    invokeSupplierConnector(connector, 'catalog.search', {}, { signal: controller.signal }),
    { name: 'AbortError' }
  );
  assert.equal(called, false);
});
