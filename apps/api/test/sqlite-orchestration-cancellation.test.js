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
