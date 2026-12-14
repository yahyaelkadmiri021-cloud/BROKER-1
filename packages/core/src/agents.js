const supplierTypes = new Set(['manufacturer', 'wholesaler', 'distributor', 'retailer', 'service_provider', 'dropshipper']);
const supplierStatuses = new Set(['draft', 'published', 'paused']);

export function createSupplierProfile(input = {}) {
  const text = (key, max, required = false) => {
    const value = input[key] ?? '';
    if (typeof value !== 'string' || value.length > max || (required && !value.trim())) throw new TypeError('invalid supplier ' + key);
    return value.trim();
  };
  const country = text('country', 80, true);
  const countryCode = text('countryCode', 2, true).toUpperCase();
  if (!/^[A-Z]{2}$/.test(countryCode)) throw new TypeError('supplier countryCode must be ISO alpha-2');
  const type = input.type ?? 'service_provider';
  if (!supplierTypes.has(type)) throw new TypeError('unsupported supplier type');
  const currencies = input.currencies ?? ['USD'];
  const languages = input.languages ?? [];
  const categories = input.categories ?? [];
  const fulfilmentRegions = input.fulfilmentRegions ?? [];
  for (const [key, list] of Object.entries({ currencies, languages, categories, fulfilmentRegions })) {
    if (!Array.isArray(list) || list.length > 30 || list.some((v) => typeof v !== 'string' || !v.trim() || v.length > 80)) throw new TypeError('invalid supplier ' + key);
  }
  if (currencies.some((v) => !/^[A-Za-z]{3}$/.test(v))) throw new TypeError('supplier currencies must be three-letter codes');
  const minimumOrderMinor = input.minimumOrderMinor ?? null;
  if (minimumOrderMinor !== null && (!Number.isSafeInteger(minimumOrderMinor) || minimumOrderMinor < 0)) throw new TypeError('invalid supplier minimumOrderMinor');
  const leadTimeDays = input.leadTimeDays ?? null;
  if (leadTimeDays !== null && (!Number.isInteger(leadTimeDays) || leadTimeDays < 0 || leadTimeDays > 3650)) throw new TypeError('invalid supplier leadTimeDays');
  const status = input.status ?? 'published';
  if (!supplierStatuses.has(status)) throw new TypeError('unsupported supplier status');
  return {
    country, countryCode, region: text('region', 100), city: text('city', 100), type,
    website: text('website', 300), contactEmail: text('contactEmail', 254),
    currencies: [...new Set(currencies.map((v) => v.toUpperCase()))],
    languages: [...new Set(languages.map((v) => v.trim()))],
    categories: [...new Set(categories.map((v) => v.trim().toLowerCase()))],
    fulfilmentRegions: [...new Set(fulfilmentRegions.map((v) => v.trim()))],
    minimumOrderMinor, leadTimeDays, status,
    verificationStatus: 'unverified'
  };
}

export function findSuppliers(agents, { query, countryCode, type, category, currency } = {}) {
  const needle = query?.toLowerCase();
  return agents.filter((agent) => agent.status === 'active' && agent.supplierProfile?.status === 'published')
    .filter((agent) => !countryCode || agent.supplierProfile.countryCode === countryCode.toUpperCase())
    .filter((agent) => !type || agent.supplierProfile.type === type)
    .filter((agent) => !category || agent.supplierProfile.categories.includes(category.toLowerCase()))
    .filter((agent) => !currency || agent.supplierProfile.currencies.includes(currency.toUpperCase()))
    .filter((agent) => !needle || [agent.name, agent.description, agent.supplierProfile.country, agent.supplierProfile.city, ...agent.supplierProfile.categories].join(' ').toLowerCase().includes(needle));
}
const allowedStatuses = new Set(['active', 'paused', 'suspended']);
const pricingModels = new Set(['quote', 'fixed', 'hourly', 'per_task']);
const availabilityStates = new Set(['available', 'busy', 'paused']);

export function createAgent({
  id, name, description = '', endpoint = null, capabilities = [], ownerId,
  category = 'general', languages = [], pricingModel = 'quote', priceMinor = null,
  currency = 'USD', availability = 'available', terms = '', responseTime = '',
  supplierProfile = null, createdAt = new Date().toISOString()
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
  if (typeof terms !== 'string' || terms.length > 4000) throw new TypeError('terms must be a string of at most 4000 characters');
  if (typeof responseTime !== 'string' || responseTime.length > 120) throw new TypeError('responseTime must be a string of at most 120 characters');
  const normalizedPrice = priceMinor === '' || priceMinor === undefined ? null : priceMinor;
  if (normalizedPrice !== null && (!Number.isSafeInteger(normalizedPrice) || normalizedPrice < 0)) throw new TypeError('priceMinor must be a non-negative safe integer or null');
  if (pricingModel !== 'quote' && normalizedPrice === null) throw new TypeError('priceMinor is required for fixed, hourly, and per_task pricing');
  return {
    id, name: name.trim(), description: String(description).slice(0, 2000), endpoint,
    capabilities: [...new Set(capabilities.map((x) => x.trim()))], ownerId,
    category: category.trim().toLowerCase(), languages: [...new Set(languages.map((x) => x.trim()))],
    pricingModel, priceMinor: normalizedPrice, currency: currency.toUpperCase(),
    availability, terms: terms.trim(), responseTime: responseTime.trim(),
    supplierProfile: supplierProfile === null ? null : createSupplierProfile(supplierProfile),
    // Marketplace profiles are not commercial endorsements. Verification remains a server-controlled future workflow.
    trustStatus: 'unverified', commercialStatus: 'profile_only',
    status: 'active', createdAt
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
