import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../src/store.js';

function seedDisputedOrder(store) {
  store.agents.set('requester-agent', { id: 'requester-agent', ownerId: 'requester-user' });
  store.agents.set('provider-agent', { id: 'provider-agent', ownerId: 'provider-user' });
  store.orders.set('disputed-order', {
    id: 'disputed-order', requesterId: 'requester-agent', providerId: 'provider-agent',
    status: 'disputed', updatedAt: '2026-12-18T10:00:00.000Z',
    dispute: { id: 'dispute-1', status: 'open', responses: [] },
    events: [{ type: 'order.disputed', at: '2026-12-18T10:00:00.000Z' }]
  });
}

function response(id, authorId, participantRole) {
  return { id, authorId, participantRole, message: 'Evidence attached', submittedAt: '2026-12-18T10:01:00.000Z' };
}

test('in-memory dispute response enforces participant identity and records its event with the response', () => {
  const store = createStore();
  seedDisputedOrder(store);
  assert.throws(() => store.appendDisputeResponseAtomically(
    'disputed-order', response('outsider-response', 'outsider-user', 'requester'), 'outsider-user'
  ), (error) => error.code === 'actor_not_authorized');
  assert.throws(() => store.appendDisputeResponseAtomically(
    'disputed-order', response('spoofed-author', 'provider-user', 'provider'), 'requester-user'
  ), (error) => error.code === 'actor_not_authorized');
  assert.throws(() => store.appendDisputeResponseAtomically(
    'disputed-order', response('spoofed-role', 'requester-user', 'provider'), 'requester-user'
  ), (error) => error.code === 'actor_not_authorized');

  const accepted = response('requester-response', 'requester-user', 'requester');
  store.appendDisputeResponseAtomically('disputed-order', accepted, 'requester-user', accepted.submittedAt);
  const order = store.orders.get('disputed-order');
  assert.deepEqual(order.dispute.responses, [accepted]);
  assert.deepEqual(order.events.at(-1), {
    type: 'order.dispute_response_added', responseId: 'requester-response',
    actorId: 'requester-user', participantRole: 'requester', at: accepted.submittedAt
  });
});

test('SQLite dispute response and order event persist together and reject forged participants', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-dispute-response-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const store = createStore({ dbPath });
  seedDisputedOrder(store);
  assert.throws(() => store.appendDisputeResponseAtomically(
    'disputed-order', response('forged-response', 'outsider-user', 'provider'), 'outsider-user'
  ), (error) => error.code === 'actor_not_authorized');
  const accepted = response('provider-response', 'provider-user', 'provider');
  store.appendDisputeResponseAtomically('disputed-order', accepted, 'provider-user', accepted.submittedAt);
  store.close();

  const reopened = createStore({ dbPath });
  t.after(() => reopened.close());
  const persisted = reopened.orders.get('disputed-order');
  assert.deepEqual(persisted.dispute.responses, [accepted]);
  assert.equal(persisted.events.at(-1).type, 'order.dispute_response_added');
  assert.equal(persisted.events.at(-1).responseId, 'provider-response');
  assert.equal(persisted.events.at(-1).actorId, 'provider-user');
});

test('two SQLite connections append dispute responses without losing either response or event', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-dispute-response-race-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  const second = createStore({ dbPath });
  seedDisputedOrder(first);
  t.after(() => { first.close(); second.close(); });
  first.appendDisputeResponseAtomically(
    'disputed-order', response('requester-response', 'requester-user', 'requester'), 'requester-user', '2026-12-18T10:01:00.000Z'
  );
  second.appendDisputeResponseAtomically(
    'disputed-order', response('provider-response', 'provider-user', 'provider'), 'provider-user', '2026-12-18T10:01:00.000Z'
  );

  const verify = createStore({ dbPath });
  t.after(() => verify.close());
  const persisted = verify.orders.get('disputed-order');
  assert.deepEqual(persisted.dispute.responses.map((item) => item.id).sort(),
    ['provider-response', 'requester-response']);
  assert.deepEqual(persisted.events.filter((event) => event.type === 'order.dispute_response_added')
    .map((event) => event.responseId).sort(), ['provider-response', 'requester-response']);
});
