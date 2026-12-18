import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../src/store.js';

function seedOrchestration(store) {
  store.tasks.set('cancel-boundary-run', {
    id: 'cancel-boundary-run',
    kind: 'orchestration',
    ownerId: 'owner-a',
    assignedTo: 'orchestration-agent',
    status: 'assigned',
    createdAt: '2026-12-18T10:00:00.000Z',
    updatedAt: '2026-12-18T10:00:00.000Z',
    events: [{ type: 'orchestration.queued', at: '2026-12-18T10:00:00.000Z' }],
    steps: []
  });
}

test('SQLite orchestration cancellation enforces owner scope and persists cancellation event atomically', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-orchestration-cancel-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const store = createStore({ dbPath });
  seedOrchestration(store);

  assert.throws(
    () => store.requestOrchestrationCancellation('cancel-boundary-run', 'owner-b'),
    (error) => error.code === 'orchestration_not_found'
  );
  assert.equal(store.tasks.get('cancel-boundary-run').status, 'assigned');

  const at = '2026-12-18T10:01:00.000Z';
  const outcome = store.requestOrchestrationCancellation('cancel-boundary-run', 'owner-a', at);
  assert.deepEqual(outcome, { accepted: true, status: 'cancelled', cancellationRequested: false });
  store.close();

  const reopened = createStore({ dbPath });
  t.after(() => reopened.close());
  const persisted = reopened.tasks.get('cancel-boundary-run');
  assert.equal(persisted.status, 'cancelled');
  assert.equal(persisted.cancelledAt, at);
  assert.deepEqual(persisted.events.at(-1), { type: 'orchestration.cancelled', at });

  assert.deepEqual(
    reopened.requestOrchestrationCancellation('cancel-boundary-run', 'owner-a', '2026-12-18T10:02:00.000Z'),
    { accepted: false, status: 'cancelled' }
  );
});


test('SQLite claim finalizes a cancellation after the worker lease expires instead of reassigning it', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-orchestration-cancel-lease-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const store = createStore({ dbPath });
  seedOrchestration(store);

  const claimedAt = Date.parse('2026-12-18T11:00:00.000Z');
  const claimed = store.claimNextTask('worker-a', 1000, claimedAt);
  assert.equal(claimed.id, 'cancel-boundary-run');
  store.tasks.set(claimed.id, { ...claimed, status: 'in_progress' });

  const requestedAt = '2026-12-18T11:00:00.500Z';
  assert.deepEqual(
    store.requestOrchestrationCancellation(claimed.id, 'owner-a', requestedAt),
    { accepted: true, status: 'in_progress', cancellationRequested: true }
  );

  assert.equal(store.claimNextTask('worker-b', 1000, claimedAt + 1001), null);
  const cancelled = store.tasks.get(claimed.id);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.cancelledAt, new Date(claimedAt + 1001).toISOString());
  assert.equal(cancelled.cancelRequestedAt, requestedAt);
  assert.deepEqual(cancelled.events.at(-1), {
    type: 'orchestration.cancelled',
    at: new Date(claimedAt + 1001).toISOString()
  });
  store.close();

  const reopened = createStore({ dbPath });
  t.after(() => reopened.close());
  assert.equal(reopened.tasks.get(claimed.id).status, 'cancelled');
  assert.equal(reopened.claimNextTask('worker-c', 1000, claimedAt + 2000), null);
});
