import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../src/store.js';

test('atomic order transitions enforce the participant role at the persistence boundary', (t) => {
  const store = createStore();
  t.after(() => store.close?.());
  store.agents.set('requester-agent', { id: 'requester-agent', ownerId: 'buyer', status: 'active' });
  store.agents.set('provider-agent', { id: 'provider-agent', ownerId: 'seller', status: 'active' });
  store.agents.set('outsider-agent', { id: 'outsider-agent', ownerId: 'outsider', status: 'active' });
  store.orders.set('role-boundary-order', {
    id: 'role-boundary-order',
    requesterId: 'requester-agent',
    providerId: 'provider-agent',
    status: 'requested',
    events: []
  });

  assert.throws(
    () => store.transitionOrderAtomically('role-boundary-order', 'accepted', 'requester-agent'),
    (error) => error.code === 'invalid_order_transition'
  );
  assert.throws(
    () => store.transitionOrderAtomically('role-boundary-order', 'accepted', 'outsider-agent'),
    (error) => error.code === 'actor_not_authorized'
  );
  assert.equal(store.orders.get('role-boundary-order').status, 'requested');

  const accepted = store.transitionOrderAtomically('role-boundary-order', 'accepted', 'provider-agent');
  assert.equal(accepted.status, 'accepted');

  assert.throws(
    () => store.transitionOrderAtomically('role-boundary-order', 'in_progress', 'requester-agent'),
    (error) => error.code === 'invalid_order_transition'
  );
  assert.equal(store.orders.get('role-boundary-order').status, 'accepted');

  const started = store.transitionOrderAtomically('role-boundary-order', 'in_progress', 'provider-agent');
  assert.equal(started.status, 'in_progress');

  const delivered = store.transitionOrderAtomically('role-boundary-order', 'delivered', 'provider-agent');
  assert.equal(delivered.status, 'delivered');
  assert.throws(
    () => store.transitionOrderAtomically('role-boundary-order', 'completed', 'provider-agent'),
    (error) => error.code === 'invalid_order_transition'
  );
  assert.equal(store.orders.get('role-boundary-order').status, 'delivered');
});
