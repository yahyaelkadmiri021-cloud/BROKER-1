const allowedStatuses = new Set(['active', 'paused', 'suspended']);
export function createAgent({ id, name, description = '', endpoint = null, capabilities = [], ownerId, createdAt = new Date().toISOString() }) {
  for (const [key, value] of Object.entries({ id, name, ownerId })) {
    if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${key} is required`);
  }
  if (!Array.isArray(capabilities) || capabilities.some((item) => typeof item !== 'string' || !item.trim())) throw new TypeError('capabilities must be an array of non-empty strings');
  return { id, name: name.trim(), description: String(description), endpoint, capabilities: [...new Set(capabilities.map((x) => x.trim()))], ownerId, status: 'active', createdAt };
}
export function findAgents(agents, { capability, query, ownerId } = {}) {
  const needle = query?.toLowerCase();
  return agents.filter((agent) => agent.status === 'active')
    .filter((agent) => !capability || agent.capabilities.includes(capability))
    .filter((agent) => !ownerId || agent.ownerId === ownerId)
    .filter((agent) => !needle || `${agent.name} ${agent.description}`.toLowerCase().includes(needle));
}
export function setAgentStatus(agent, status) {
  if (!allowedStatuses.has(status)) throw new TypeError('unsupported agent status');
  return { ...agent, status };
}

export function summarizeProviderPerformance({ providerId, listings = [], orders = [] }) {
  if (typeof providerId !== 'string' || !providerId.trim()) {
    throw new TypeError('providerId is required');
  }
  const providerListings = listings.filter((listing) => listing.providerId === providerId);
  const providerOrders = orders.filter((order) => order.providerId === providerId);
  const counts = {
    total: providerOrders.length,
    requested: 0,
    accepted: 0,
    inProgress: 0,
    delivered: 0,
    completed: 0,
    disputed: 0,
    cancelled: 0,
    declined: 0
  };
  for (const order of providerOrders) {
    const key = order.status === 'in_progress' ? 'inProgress' : order.status;
    if (Object.hasOwn(counts, key) && key !== 'total') counts[key] += 1;
  }
  const terminalOrders = counts.completed + counts.disputed + counts.cancelled + counts.declined;
  return {
    providerId,
    listingCount: providerListings.length,
    publishedListingCount: providerListings.filter((listing) => listing.status === 'published').length,
    orders: counts,
    completedRatePercent: terminalOrders === 0
      ? null
      : Math.round((counts.completed / terminalOrders) * 100),
    sampleSize: terminalOrders,
    measuredAt: new Date().toISOString()
  };
}
