import { spawn } from 'node:child_process';

if (!process.env.BROKER_AUTH_SECRET || process.env.BROKER_AUTH_SECRET.length < 32) {
  process.stderr.write('Set BROKER_AUTH_SECRET to a random secret of at least 32 characters before offline startup.\\n');
  process.exit(1);
}

const offlineEnv = { ...process.env, HOST: process.env.HOST || '127.0.0.1', BROKER_AI_ALLOW_PAID: 'false', BROKER_AI_DEFAULT_PROVIDER: process.env.BROKER_OLLAMA_ENABLED === 'true' ? 'ollama' : 'mock', BROKER_AI_MAX_COST_USD_PER_RUN: '0' };
const children = [
  spawn(process.execPath, ['src/server.js'], { stdio: 'inherit', env: offlineEnv }),
  spawn(process.execPath, ['src/worker.js'], { stdio: 'inherit', env: offlineEnv })
];
let stopping = false;
function stop(signal = 'SIGTERM') {
  if (stopping) return;
  stopping = true;
  for (const child of children) if (!child.killed) child.kill(signal);
}
for (const child of children) {
  child.on('error', (error) => {
    process.stderr.write('BROKER offline process error: ' + error.message + '\\n');
    stop();
  });
  child.on('exit', (code) => {
    if (!stopping && code !== 0) {
      process.stderr.write('A BROKER offline process exited unexpectedly. Stopping the local stack.\\n');
      stop();
    }
  });
}
process.once('SIGINT', () => stop());
process.once('SIGTERM', () => stop());
process.stdout.write('BROKER offline mode: local API + SQLite worker. Ollama is selected when enabled; paid APIs are disabled.\\n');
