const allowedStatuses = new Set(['active', 'paused', 'suspended']);
export function createAgent({ id, name, description = '', endpoint = null, capabilities = [], ownerId, createdAt = new Date().toISOString() }) {
  for ( (const [key, value] of Object.entries({ id, name, ownerId })) ) {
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
