const allowedStatuses = new Set(['active', 'paused', 'suspended']);
const pricingModels = new Set(['quote', 'fixed', 'hourly', 'per_task']);
const availabilityStates = new Set(['available', 'busy', 'paused']);

export function createAgent({
  id, name, description = '', endpoint = null, capabilities = [], ownerId,
  category = 'general', languages = [], pricingModel = 'quote', priceMinor = null,
  currency = 'USD', availability = 'available', createdAt = new Date().toISOString()
}) {
  for (const [key, value] of Object.entries({ id, name, ownerId })) {
    if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${key} is required`);
  }
  if (!Array.isArray(capabilities) || capabilities.some((item) => typeof item !== 'string' || !item.trim())) throw new TypeError('capabilities must be an array of non-empty strings');
  if (!Array.isArray(languages) || languages.some((item) => typeof item !== 'string' || !item.trim())) throw new TypeError('languages must be an array of non-empty strings');
  if (typeof category !== 'string' || !category.trim() || category.trim().length > 60) throw new TypeError('category must contain 1–60 characters');
  if (!pricingModels.has(pricingModel)) throw new TypeError('unsupported pricingModel');
  if (!availabilityStates.has(availability)) throw new TypeError('unsupported availability');
  if (typeof currency !== 'string' || !/^[A-Za-z]{3}$/.test(currency)) throw new TypeError('currency must be a three-letter code');
  const normalizedPrice = priceMinor === '' || priceMinor === undefined ? null : priceMinor;
  if (normalizedPrice !== null && (!Number.isSafeInteger(normalizedPrice) || normalizedPrice < 0)) throw new TypeError('priceMinor must be a non-negative safe integer or null');
  if (pricingModel !== 'quote' && normalizedPrice === null) throw new TypeError('priceMinor is required for fixed, hourly, and per_task pricing');
  return {
    id, name: name.trim(), description: String(description), endpoint,
    capabilities: [...new Set(capabilities.map((x) => x.trim()))], ownerId,
    category: category.trim().toLowerCase(), languages: [...new Set(languages.map((x) => x.trim()))],
    pricingModel, priceMinor: normalizedPrice, currency: currency.toUpperCase(),
    availability, status: 'active', createdAt
  };
}
export function findAgents(agents, { capability, query, ownerId, category, availability } = {}) {
  const needle = query?.toLowerCase();
  return agents.filter((agent) => agent.status === 'active')
    .filter((agent) => !capability || agent.capabilities.includes(capability))
    .filter((agent) => !ownerId || agent.ownerId === ownerId)
    .filter((agent) => !category || (agent.category ?? 'general') === category.toLowerCase())
    .filter((agent) => !availability || (agent.availability ?? 'available') === availability)
    .filter((agent) => !needle || `${agent.name} ${agent.description} ${agent.category ?? ''} ${(agent.capabilities ?? []).join(' ')} ${(agent.languages ?? []).join(' ')}`.toLowerCase().includes(needle));
}
export function setAgentStatus(agent, status) {
  if (!allowedStatuses.has(status)) throw new TypeError('unsupported agent status');
  return { ...agent, status };
}
