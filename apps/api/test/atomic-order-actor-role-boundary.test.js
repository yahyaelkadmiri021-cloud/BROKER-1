import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
    () => store.transitionOrderAtomically('role-boundary-order', 'accepted', 'requester-agent', 'buyer'),
    (error) => error.code === 'invalid_order_transition'
  );
  assert.throws(
    () => store.transitionOrderAtomically('role-boundary-order', 'accepted', 'outsider-agent', 'outsider'),
    (error) => error.code === 'actor_not_authorized'
  );
  assert.equal(store.orders.get('role-boundary-order').status, 'requested');

  const accepted = store.transitionOrderAtomically('role-boundary-order', 'accepted', 'provider-agent', 'seller');
  assert.equal(accepted.status, 'accepted');

  assert.throws(
    () => store.transitionOrderAtomically('role-boundary-order', 'in_progress', 'requester-agent', 'buyer'),
    (error) => error.code === 'invalid_order_transition'
  );
  assert.equal(store.orders.get('role-boundary-order').status, 'accepted');

  const started = store.transitionOrderAtomically('role-boundary-order', 'in_progress', 'provider-agent', 'seller');
  assert.equal(started.status, 'in_progress');

  const delivered = store.transitionOrderAtomically('role-boundary-order', 'delivered', 'provider-agent', 'seller');
  assert.equal(delivered.status, 'delivered');
  assert.throws(
    () => store.transitionOrderAtomically('role-boundary-order', 'completed', 'provider-agent', 'seller'),
    (error) => error.code === 'invalid_order_transition'
  );
  assert.equal(store.orders.get('role-boundary-order').status, 'delivered');
});

test('SQLite atomic order transitions enforce actor roles inside the transaction', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'broker-order-actor-role-'));
  const store = createStore({ dbPath: join(directory, 'broker.sqlite') });
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  store.agents.set('requester-agent', { id: 'requester-agent', ownerId: 'buyer', status: 'active' });
  store.agents.set('provider-agent', { id: 'provider-agent', ownerId: 'seller', status: 'active' });
  store.orders.set('sqlite-role-order', {
    id: 'sqlite-role-order',
    requesterId: 'requester-agent',
    providerId: 'provider-agent',
    status: 'requested',
    events: []
  });

  assert.throws(
    () => store.transitionOrderAtomically('sqlite-role-order', 'accepted', 'requester-agent', 'buyer'),
    (error) => error.code === 'invalid_order_transition'
  );
  assert.equal(store.orders.get('sqlite-role-order').status, 'requested');

  const accepted = store.transitionOrderAtomically('sqlite-role-order', 'accepted', 'provider-agent', 'seller');
  assert.equal(accepted.status, 'accepted');

  assert.throws(
    () => store.transitionOrderAtomically('sqlite-role-order', 'in_progress', 'requester-agent', 'buyer'),
    (error) => error.code === 'invalid_order_transition'
  );
  assert.equal(store.orders.get('sqlite-role-order').status, 'accepted');
});
