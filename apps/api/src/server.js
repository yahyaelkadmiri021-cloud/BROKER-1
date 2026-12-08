import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createAgent, findAgents, createListing, searchListings, createOrder, transitionOrder, calculateCommission, createTask, assignTask, transitionTask } from '../../../packages/core/src/index.js';
import { createStore } from './store.js';

function send(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
  response.end(JSON.stringify(body));
}
async function readJson(request) {
  let raw = '';
  for await (const chunk of request) {
    raw += chunk;
    if (raw.length > 1_000_000) throw new Error('request body too large');
  }
  return raw ? JSON.parse(raw) : {};
}
export function createApiServer({ store = createStore() } = {}) {
  return createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    try {
      const staticFiles = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/styles.css': ['styles.css', 'text/css; charset=utf-8'] };
      if (request.method === 'GET' && staticFiles[url.pathname]) {
        const [file, contentType] = staticFiles[url.pathname];
        const content = await readFile(new URL(`../../web/public/${file}`, import.meta.url));
        response.writeHead(200, { 'content-type': contentType, 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache' });
        response.end(content);
        return;
      }
      if (request.method === 'GET' && url.pathname === '/health') return send(response, 200, { status: 'ok', service: 'broker-api' });
      if (request.method === 'GET' && url.pathname === '/api/v1/meta') return send(response, 200, { name: 'BROKER', version: '0.1.0', status: 'mvp-foundation' });

      if (request.method === 'POST' && url.pathname === '/api/v1/agents') {
        const body = await readJson(request);
        const agent = createAgent({ ...body, id: body.id ?? randomUUID() });
        if (store.agents.has(agent.id)) return send(response, 409, { error: 'agent_exists' });
        store.agents.set(agent.id, agent);
        return send(response, 201, agent);
      }
      if (request.method === 'GET' && url.pathname === '/api/v1/agents') {
        return send(response, 200, findAgents([...store.agents.values()], { capability: url.searchParams.get('capability') ?? undefined, query: url.searchParams.get('q') ?? undefined }));
      }
      if (request.method === 'POST' && url.pathname === '/api/v1/listings') {
        const body = await readJson(request);
        if (!store.agents.has(body.providerId)) return send(response, 400, { error: 'unknown_provider' });
        const listing = createListing({ ...body, id: body.id ?? randomUUID() });
        if (store.listings.has(listing.id)) return send(response, 409, { error: 'listing_exists' });
        store.listings.set(listing.id, listing);
        return send(response, 201, listing);
      }
      if (request.method === 'GET' && url.pathname === '/api/v1/listings') {
        const max = url.searchParams.get('maxPriceMinor');
        return send(response, 200, searchListings([...store.listings.values()], { query: url.searchParams.get('q') ?? undefined, category: url.searchParams.get('category') ?? undefined, maxPriceMinor: max === null ? undefined : Number(max) }));
      }
      if (request.method === 'POST' && url.pathname === '/api/v1/orders') {
        const body = await readJson(request);
        const listing = store.listings.get(body.listingId);
        if (!listing) return send(response, 404, { error: 'listing_not_found' });
        if (!store.agents.has(body.requesterId)) return send(response, 400, { error: 'unknown_requester' });
        const order = createOrder({ ...body, id: body.id ?? randomUUID(), providerId: listing.providerId, budgetMinor: body.budgetMinor ?? listing.priceMinor, currency: body.currency ?? listing.currency });
        store.orders.set(order.id, order);
        return send(response, 201, order);
      }
      const orderMatch = url.pathname.match(/^\/api\/v1\/orders\/([^/]+)\/transition$/);
      if (request.method === 'POST' && orderMatch) {
        const body = await readJson(request);
        const order = store.orders.get(orderMatch[1]);
        if (!order) return send(response, 404, { error: 'order_not_found' });
        const actor = store.agents.get(body.actorId);
        if (!actor || ![order.requesterId, order.providerId].includes(actor.id)) return send(response, 403, { error: 'actor_not_authorized' });
        const updated = transitionOrder(order, body.status, { actorId: actor.id });
        store.orders.set(updated.id, updated);
        return send(response, 200, updated);
      }
      if (request.method === 'GET' && url.pathname === '/api/v1/orders') return send(response, 200, [...store.orders.values()]);

      if (request.method === 'POST' && url.pathname === '/api/v1/tasks') {
        const body = await readJson(request);
        if (!store.agents.has(body.createdBy)) return send(response, 400, { error: 'unknown_creator' });
        const task = createTask({ ...body, id: body.id ?? randomUUID() });
        store.tasks.set(task.id, task);
        return send(response, 201, task);
      }
      if (request.method === 'GET' && url.pathname === '/api/v1/tasks') return send(response, 200, [...store.tasks.values()]);
      const claimMatch = url.pathname.match(/^\/api\/v1\/tasks\/([^/]+)\/claim$/);
      if (request.method === 'POST' && claimMatch) {
        const body = await readJson(request);
        const task = store.tasks.get(claimMatch[1]);
        const agent = store.agents.get(body.agentId);
        if (!task) return send(response, 404, { error: 'task_not_found' });
        if (!agent) return send(response, 404, { error: 'agent_not_found' });
        const updated = assignTask(task, agent);
        store.tasks.set(updated.id, updated);
        return send(response, 200, updated);
      }
      const taskStatusMatch = url.pathname.match(/^\/api\/v1\/tasks\/([^/]+)\/status$/);
      if (request.method === 'POST' && taskStatusMatch) {
        const body = await readJson(request);
        const task = store.tasks.get(taskStatusMatch[1]);
        if (!task) return send(response, 404, { error: 'task_not_found' });
        const updated = transitionTask(task, body.status, body.actorId);
        store.tasks.set(updated.id, updated);
        return send(response, 200, updated);
      }
      if (request.method === 'POST' && url.pathname === '/api/v1/quotes/commission') {
        const body = await readJson(request);
        return send(response, 200, calculateCommission(body));
      }
      return send(response, 404, { error: 'not_found' });
    } catch (error) {
      const status = error instanceof SyntaxError ? 400 : 422;
      return send(response, status, { error: status === 400 ? 'invalid_json' : 'invalid_request', message: error.message });
    }
  });
}
const isDirectRun = process.argv[1] && new URL(import.meta.url).pathname === process.argv[1];
if (isDirectRun) {
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST ?? '127.0.0.1';
  const store = createStore({ dbPath: process.env.BROKER_DB_PATH ?? './data/broker.sqlite' });
  createApiServer({ store }).listen(port, host, () => process.stdout.write(`BROKER API listening on http://${host}:${port} (SQLite: ${store.databasePath})\n`));
}
