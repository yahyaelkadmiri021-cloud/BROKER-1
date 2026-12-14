import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';

test('agent marketplace API stores commercial profile fields and filters by category and availability', async (t) => {
  const server = createApiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;

  const created = await fetch(base + '/api/v1/agents', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      id: 'agent-marketplace-translator',
      name: 'Arabic-English Translator',
      ownerId: 'owner-marketplace',
      description: 'Human-reviewed translation and localization workflow.',
      category: 'translation',
      capabilities: ['translation', 'localization'],
      languages: ['Arabic', 'English'],
      pricingModel: 'per_task',
      priceMinor: 3500,
      currency: 'mad',
      availability: 'available'
    })
  });
  assert.equal(created.status, 201);
  const agent = await created.json();
  assert.equal(agent.currency, 'MAD');
  assert.equal(agent.priceMinor, 3500);
  assert.deepEqual(agent.languages, ['Arabic', 'English']);

  const filtered = await fetch(base + '/api/v1/agents?category=translation&availability=available');
  assert.equal(filtered.status, 200);
  const agents = await filtered.json();
  assert.equal(agents.length, 1);
  assert.equal(agents[0].id, 'agent-marketplace-translator');

  const empty = await fetch(base + '/api/v1/agents?category=translation&availability=busy');
  assert.deepEqual(await empty.json(), []);
});
