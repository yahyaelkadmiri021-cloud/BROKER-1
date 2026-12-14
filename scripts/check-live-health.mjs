#!/usr/bin/env node

const url = process.argv[2] ?? process.env.BROKER_HEALTH_URL;

if (!url) {
  console.error('Usage: node scripts/check-live-health.mjs <https://host/health>');
  process.exit(2);
}

try {
  const response = await fetch(url, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(10_000)
  });

  if (!response.ok) {
    throw new Error('Health endpoint returned HTTP ' + response.status + ' ' + response.statusText);
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    throw new Error('Expected JSON health response; received ' + (contentType || 'unknown content type'));
  }

  const body = await response.json();
  if (body.status !== 'ok' || body.service !== 'broker-api') {
    const actual = JSON.stringify({ status: body.status, service: body.service });
    throw new Error('Endpoint is not the live BROKER API (received ' + actual + '). A static mirror does not count as a live API.');
  }

  console.log('LIVE API OK: ' + body.service);
  if (body.workers) {
    console.log('Workers: active=' + (body.workers.activeCount ?? 0) + ', stale=' + (body.workers.staleCount ?? 0));
  }
} catch (error) {
  console.error('LIVE API CHECK FAILED: ' + error.message);
  process.exit(1);
}
