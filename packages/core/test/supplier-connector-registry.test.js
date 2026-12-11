import test from 'node:test';
import assert from 'node:assert/strict';
import { createSupplierConnector } from '../src/supplier-connector.js';
import { createSupplierConnectorRegistry } from '../src/supplier-connector-registry.js';

function connector(id, name = id) {
  return createSupplierConnector({
    id, name, capabilities: ['catalog.search'],
    operations: { searchCatalog: async () => ({ items: [] }) }
  });
}

test('registry lists safe manifests in stable order and returns registered connectors', () => {
  const alpha = connector('alpha', 'Alpha Supplier');
  const beta = connector('beta', 'Beta Supplier');
  const registry = createSupplierConnectorRegistry({ connectors: [beta, alpha] });

  assert.equal(registry.size, 2);
  assert.equal(registry.get('alpha'), alpha);
  assert.deepEqual(registry.list(), [
    {
      protocol: 'broker-supplier/1',
      connector: { id: 'alpha', name: 'Alpha Supplier' },
      capabilities: ['catalog.search']
    },
    {
      protocol: 'broker-supplier/1',
      connector: { id: 'beta', name: 'Beta Supplier' },
      capabilities: ['catalog.search']
    }
  ]);
  assert.equal(JSON.stringify(registry.list()).includes('operations'), false);
});

test('registry rejects duplicate IDs without replacing the original connector', () => {
  const original = connector('duplicate', 'Original');
  const registry = createSupplierConnectorRegistry({ connectors: [original] });
  assert.throws(() => registry.register(connector('duplicate', 'Replacement')), {
    code: 'supplier_connector_already_registered'
  });
  assert.equal(registry.get('duplicate'), original);
  assert.equal(registry.size, 1);
});

test('registry supports removal and reports missing IDs without side effects', () => {
  const registry = createSupplierConnectorRegistry({ connectors: [connector('remove-me')] });
  assert.equal(registry.unregister('remove-me'), true);
  assert.equal(registry.unregister('remove-me'), false);
  assert.equal(registry.get('remove-me'), null);
  assert.equal(registry.size, 0);
});

test('registry validates constructor input and connector contracts', () => {
  assert.throws(() => createSupplierConnectorRegistry({ connectors: {} }), /connectors must be an array/);
  assert.throws(() => createSupplierConnectorRegistry({ connectors: [{ id: 'bad' }] }), /invalid supplier connector/);
});
