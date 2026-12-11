const CONNECTOR_PROTOCOL = 'broker-supplier/1';

const OPERATIONS = Object.freeze({
  'catalog.search': 'searchCatalog',
  'availability.check': 'checkAvailability'
});

function requiredText(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TypeError(field + ' is required');
  }
  return value.trim();
}

export function createSupplierConnector({ id, name, capabilities = [], operations = {} }) {
  const connectorId = requiredText(id, 'id');
  const connectorName = requiredText(name, 'name');
  if (!Array.isArray(capabilities)) throw new TypeError('capabilities must be an array');

  const normalizedCapabilities = [...new Set(capabilities.map((capability) => {
    if (typeof capability !== 'string' || !Object.hasOwn(OPERATIONS, capability)) {
      throw new TypeError('unsupported supplier connector capability');
    }
    return capability;
  }))].sort();

  const handlers = {};
  for (const capability of normalizedCapabilities) {
    const method = OPERATIONS[capability];
    if (typeof operations[method] !== 'function') {
      throw new TypeError('missing supplier connector operation: ' + method);
    }
    handlers[capability] = operations[method];
  }

  return Object.freeze({
    id: connectorId,
    name: connectorName,
    protocol: CONNECTOR_PROTOCOL,
    capabilities: Object.freeze(normalizedCapabilities),
    operations: Object.freeze(handlers)
  });
}

export function getSupplierConnectorManifest(connector) {
  if (!connector || connector.protocol !== CONNECTOR_PROTOCOL ||
      typeof connector.id !== 'string' || typeof connector.name !== 'string' ||
      !Array.isArray(connector.capabilities)) {
    throw new TypeError('invalid supplier connector');
  }
  return {
    protocol: connector.protocol,
    connector: { id: connector.id, name: connector.name },
    capabilities: [...connector.capabilities]
  };
}

export async function invokeSupplierConnector(connector, capability, input, { signal } = {}) {
  if (!connector || connector.protocol !== CONNECTOR_PROTOCOL) {
    throw new TypeError('invalid supplier connector');
  }
  const operation = connector.operations?.[capability];
  if (!connector.capabilities?.includes(capability) || typeof operation !== 'function') {
    throw new TypeError('supplier connector capability is not available');
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('supplier connector input must be an object');
  }
  if (signal?.aborted) throw new DOMException('The operation was aborted', 'AbortError');
  return operation(input, { signal });
}
