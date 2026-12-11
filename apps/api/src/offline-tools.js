const TOOL_IDS = Object.freeze([
  'calculator',
  'commission.calculate',
  'catalog.search',
  'inventory.summary',
  'quote.draft',
  'text.slug'
]);

function finiteNumber(value, field) {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new TypeError(field + ' must be a finite number');
  return number;
}

export function listOfflineTools() {
  return TOOL_IDS.map((id) => ({ id, mode: 'offline', networkRequired: false }));
}

export function runOfflineTool(toolId, input = {}, store) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('tool input must be an object');
  switch (toolId) {
    case 'calculator': {
      const a = finiteNumber(input.a, 'a');
      const b = finiteNumber(input.b, 'b');
      const operation = input.operation ?? 'add';
      const operations = {
        add: () => a + b,
        subtract: () => a - b,
        multiply: () => a * b,
        divide: () => { if (b === 0) throw new TypeError('division by zero'); return a / b; }
      };
      if (!operations[operation]) throw new TypeError('unsupported calculator operation');
      return { tool: toolId, result: operations[operation]() };
    }
    case 'commission.calculate': {
      const amount = finiteNumber(input.amount, 'amount');
      const rate = finiteNumber(input.ratePercent, 'ratePercent');
      if (amount < 0 || rate < 0 || rate > 100) throw new TypeError('amount or commission rate is out of range');
      return { tool: toolId, amount, ratePercent: rate, commission: amount * rate / 100, sellerReceives: amount * (1 - rate / 100) };
    }
    case 'catalog.search': {
      if (!store?.listings) throw new Error('local catalog store is unavailable');
      const query = String(input.query ?? '').trim().toLowerCase();
      if (!query || query.length > 160) throw new TypeError('query must contain 1 to 160 characters');
      const limit = Math.max(1, Math.min(50, Math.floor(Number(input.limit) || 10)));
      const matches = [...store.listings.values()].filter((item) => {
        const haystack = [item.title, item.name, item.description, item.category, item.tags?.join(' ')].filter(Boolean).join(' ').toLowerCase();
        return haystack.includes(query);
      }).slice(0, limit);
      return { tool: toolId, count: matches.length, items: matches };
    }
    case 'inventory.summary': {
      const listings = [...(store?.listings?.values?.() ?? [])];
      return {
        tool: toolId,
        listingCount: listings.length,
        activeCount: listings.filter((item) => item.status === 'active').length,
        categories: [...new Set(listings.map((item) => item.category).filter(Boolean))]
      };
    }
    case 'quote.draft': {
      const title = String(input.title ?? '').trim();
      const currency = String(input.currency ?? 'USD').trim().toUpperCase();
      const amount = finiteNumber(input.amount, 'amount');
      const duration = String(input.duration ?? '').trim();
      if (!title || title.length > 180 || !/^[A-Z]{3}$/.test(currency) || amount < 0) throw new TypeError('quote fields are invalid');
      return {
        tool: toolId,
        status: 'draft_only',
        binding: false,
        title,
        amount,
        currency,
        duration,
        exclusions: Array.isArray(input.exclusions) ? input.exclusions.map(String).slice(0, 20) : [],
        note: 'Draft only. No supplier was contacted and no order or payment was created.'
      };
    }
    case 'text.slug': {
      const value = String(input.text ?? '').trim();
      if (!value || value.length > 500) throw new TypeError('text must contain 1 to 500 characters');
      return { tool: toolId, result: value.normalize('NFKD').toLowerCase().replace(/[\\u0300-\\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') };
    }
    default: {
      const error = new Error('offline tool not found');
      error.code = 'offline_tool_not_found';
      throw error;
    }
  }
}
