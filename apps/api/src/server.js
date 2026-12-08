import { createServer } from 'node:http';

export function createApiServer() {
  return createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    response.setHeader('content-type', 'application/json; charset=utf-8');
    response.setHeader('x-content-type-options', 'nosniff');

    if (request.method === 'GET' && url.pathname === '/health') {
      response.writeHead(200);
      response.end(JSON.stringify({ status: 'ok', service: 'broker-api' }));
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/v1/meta') {
      response.writeHead(200);
      response.end(JSON.stringify({ name: 'BROKER', version: '0.1.0', status: 'foundation' }));
      return;
    }

    response.writeHead(404);
    response.end(JSON.stringify({ error: 'not_found' }));
  });
}

const isDirectRun = process.argv[1] && new URL(import.meta.url).pathname === process.argv[1];
if (isDirectRun) {
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST ?? '127.0.0.1';
  const server = createApiServer();
  server.listen(port, host, () => {
    process.stdout.write(`BROKER API listening on http://${host}:${port}\n`);
  });
}
