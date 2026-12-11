import { getSupplierConnectorManifest } from './supplier-connector.js';

export function createSupplierConnectorRegistry({ connectors = [] } = {}) {
  if (!Array.isArray(connectors)) throw new TypeError('connectors must be an array');
  const entries = new Map();

  function validateConnector(connector) {
    const manifest = getSupplierConnectorManifest(connector);
    if (!connector.operations || typeof connector.operations !== 'object') {
      throw new TypeError('supplier connector operations are required');
    }
    for (const capability of manifest.capabilities) {
      if (typeof connector.operations[capability] !== 'function') {
        throw new TypeError('supplier connector operation is invalid');
      }
    }
    return manifest;
  }

  function register(connector) {
    const manifest = validateConnector(connector);
    if (entries.has(manifest.connector.id)) {
      const error = new Error('supplier connector already registered');
      error.code = 'supplier_connector_already_registered';
      throw error;
    }
    entries.set(manifest.connector.id, connector);
    return getSupplierConnectorManifest(connector);
  }

  function unregister(id) {
    if (typeof id !== 'string' || !id.trim()) throw new TypeError('id is required');
    return entries.delete(id);
  }

  function get(id) {
    if (typeof id !== 'string' || !id.trim()) throw new TypeError('id is required');
    return entries.get(id) ?? null;
  }

  function list() {
    return [...entries.values()]
      .map((connector) => getSupplierConnectorManifest(connector))
      .sort((left, right) => left.connector.id.localeCompare(right.connector.id));
  }

  for (const connector of connectors) register(connector);

  return Object.freeze({ register, unregister, get, list, get size() { return entries.size; } });
}
