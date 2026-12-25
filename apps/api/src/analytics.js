// Read-only marketplace summary derived from persisted records. Aggregates
// counts and distributions only; identifiers, emails, prompts, and payload
// contents are never copied into the summary response.

function countBy(items, key) {
  return items.reduce((acc, item) => {
    const bucket = item && typeof item === 'object' && item[key] != null ? String(item[key]) : 'unknown';
    acc[bucket] = (acc[bucket] ?? 0) + 1;
    return acc;
  }, {});
}

function collection(store, name) {
  const value = store?.[name];
  if (!value || typeof value.values !== 'function') return [];
  return [...value.values()];
}

export function buildMarketplaceSummary(store, { now = new Date().toISOString() } = {}) {
  const agents = collection(store, 'agents');
  const listings = collection(store, 'listings');
  const orders = collection(store, 'orders');
  const reviews = collection(store, 'reviews').filter((item) => item.status === 'published');
  const tasks = collection(store, 'tasks');
  const ledgerTransactions = collection(store, 'ledgerTransactions');
  const auditEvents = collection(store, 'audit');

  const suppliers = agents.filter((agent) => agent.supplierProfile?.status === 'published');
  const verifiedAgents = agents.filter((agent) => agent.verificationStatus === 'verified');

  const scores = reviews.map((review) => review.score).filter((score) => Number.isFinite(score));
  const averageScore = scores.length
    ? Number((scores.reduce((total, score) => total + score, 0) / scores.length).toFixed(3))
    : null;

  let debitTotalMinor = 0;
  let creditTotalMinor = 0;
  for (const transaction of ledgerTransactions) {
    for (const posting of transaction.postings ?? []) {
      if (posting.side === 'debit') debitTotalMinor += posting.amountMinor;
      if (posting.side === 'credit') creditTotalMinor += posting.amountMinor;
    }
  }

  return {
    generatedAt: now,
    scope: 'read_only_aggregate_counts',
    agents: {
      total: agents.length,
      suppliers: suppliers.length,
      verifiedAgents: verifiedAgents.length,
      byAvailability: countBy(agents, 'availability')
    },
    listings: {
      total: listings.length,
      byAvailability: countBy(listings, 'availability'),
      byCategory: countBy(listings, 'category')
    },
    orders: {
      total: orders.length,
      byStatus: countBy(orders, 'status')
    },
    reviews: {
      published: reviews.length,
      averageScore
    },
    tasks: {
      total: tasks.length,
      byStatus: countBy(tasks, 'status')
    },
    ledger: {
      transactions: ledgerTransactions.length,
      balanced: debitTotalMinor === creditTotalMinor,
      debitTotalMinor,
      creditTotalMinor
    },
    auditEvents: auditEvents.length,
    workers: typeof store.getWorkerHealth === 'function' ? store.getWorkerHealth() : null
  };
}
