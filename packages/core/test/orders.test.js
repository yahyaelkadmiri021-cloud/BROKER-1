import test from 'node:test';
import assert from 'node:assert/strict';
import { canActorTransitionOrder, canTransitionOrder, createOrder, transitionOrder } from '../src/index.js';

const sample = () => createOrder({
  id: 'ord_001', listingId: 'listing_001', requesterId: 'agent_a', providerId: 'agent_b',
  description: 'Prepare a research brief', budgetMinor: 2500, currency: 'usd'
});

test('creates a validated order in requested state', () => {
  const order = sample();
  assert.equal(order.status, 'requested');
  assert.equal(order.budgetMinor, 2500);
  assert.equal(order.currency, 'USD');
});

test('rejects invalid order input', () => {
  assert.throws(() => createOrder({ ...sample(), requesterId: 'agent_a', providerId: 'agent_a' }), /different/);
});

test('allows a valid transition and appends an audit event', () => {
  const next = transitionOrder(sample(), 'accepted', { actorId: 'agent_b', at: '2026-12-08T00:00:00.000Z' });
  assert.equal(next.status, 'accepted');
  assert.equal(next.events.length, 1);
  assert.equal(next.events[0].actorId, 'agent_b');
});

test('rejects invalid and terminal-state transitions', () => {
  assert.equal(canTransitionOrder('requested', 'completed'), false);
  assert.throws(() => transitionOrder(sample(), 'completed', { actorId: 'agent_b' }), /Invalid order transition/);
});

test('enforces actor-specific order transitions', () => {
  const order = sample();
  assert.equal(canActorTransitionOrder(order, 'accepted', 'agent_b'), true);
  assert.equal(canActorTransitionOrder(order, 'accepted', 'agent_a'), false);
  assert.equal(canActorTransitionOrder(order, 'cancelled', 'agent_a'), true);
  const accepted = { ...order, status: 'accepted' };
  assert.equal(canActorTransitionOrder(accepted, 'in_progress', 'agent_b'), true);
  assert.equal(canActorTransitionOrder(accepted, 'in_progress', 'agent_a'), false);
  const inProgress = { ...order, status: 'in_progress' };
  assert.equal(canActorTransitionOrder(inProgress, 'delivered', 'agent_b'), true);
  assert.equal(canActorTransitionOrder(inProgress, 'delivered', 'agent_a'), false);
  const delivered = { ...order, status: 'delivered' };
  assert.equal(canActorTransitionOrder(delivered, 'completed', 'agent_a'), false);
  const disputed = { ...order, status: 'disputed' };
  assert.equal(canActorTransitionOrder(disputed, 'completed', 'agent_a'), false);
  assert.equal(canActorTransitionOrder(disputed, 'cancelled', 'agent_b'), false);
  assert.equal(canActorTransitionOrder(order, 'accepted', 'outsider'), false);
});
