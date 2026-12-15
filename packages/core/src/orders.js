const transitions = {
  requested: new Set(['accepted', 'declined', 'cancelled']),
  accepted: new Set(['in_progress', 'cancelled', 'disputed']),
  in_progress: new Set(['delivered', 'cancelled', 'disputed']),
  delivered: new Set(['completed', 'disputed']),
  disputed: new Set(['completed', 'cancelled']),
  completed: new Set(),
  declined: new Set(),
  cancelled: new Set()
};

export function canTransitionOrder(from, to) {
  return transitions[from]?.has(to) ?? false;
}

const actorTransitions = {
  requested: {
    requester: new Set(['cancelled']),
    provider: new Set(['accepted', 'declined', 'cancelled'])
  },
  accepted: {
    requester: new Set(['cancelled']),
    provider: new Set(['in_progress', 'cancelled'])
  },
  in_progress: {
    requester: new Set(['cancelled']),
    provider: new Set(['delivered', 'cancelled'])
  },
  delivered: { requester: new Set(), provider: new Set() },
  disputed: { requester: new Set(), provider: new Set() }
};

/** Restrict generic order transitions to the participant role that owns each action. */
export function canActorTransitionOrder(order, nextStatus, actorId) {
  if (!order || typeof order !== 'object' || typeof actorId !== 'string' || !actorId) return false;
  const role = actorId === order.requesterId ? 'requester'
    : actorId === order.providerId ? 'provider' : null;
  return Boolean(role && actorTransitions[order.status]?.[role]?.has(nextStatus));
}

export function transitionOrder(order, nextStatus, { actorId, at = new Date().toISOString() } = {}) {
  if (!order || typeof order !== 'object') throw new TypeError('order must be an object');
  if (!actorId || typeof actorId !== 'string') throw new TypeError('actorId is required');
  if (!canTransitionOrder(order.status, nextStatus)) {
    throw new Error(`Invalid order transition: ${order.status} -> ${nextStatus}`);
  }

  const event = { type: 'order.status_changed', from: order.status, to: nextStatus, actorId, at };
  return { ...order, status: nextStatus, updatedAt: at, events: [...(order.events ?? []), event] };
}

export function createOrder({ id, listingId, requesterId, providerId, description, budgetMinor, currency, createdAt = new Date().toISOString() }) {
  for (const [name, value] of Object.entries({ id, listingId, requesterId, providerId, description, currency })) {
    if (typeof value !== 'string' || value.trim() === '') throw new TypeError(`${name} is required`);
  }
  if (requesterId === providerId) throw new TypeError('requester and provider must be different');
  if (!Number.isSafeInteger(budgetMinor) || budgetMinor < 0) throw new TypeError('budgetMinor must be a non-negative safe integer');

  return {
    id, listingId, requesterId, providerId, description: description.trim(),
    budgetMinor, currency: currency.toUpperCase(), status: 'requested',
    createdAt, updatedAt: createdAt, events: []
  };
}
