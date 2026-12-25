import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const agentPath = fileURLToPath(new URL('./ollama-agent.mjs', import.meta.url));
const source = fs.readFileSync(agentPath, 'utf8');

test('autonomous publishing opens review-only PRs and never requests auto-merge', () => {
  assert.match(source, /\['pr',\s*'create'/);
  assert.match(source, /Human review is always required/);
  assert.doesNotMatch(source, /\['pr',\s*'merge'/);
  assert.doesNotMatch(source, /--auto/);
});
