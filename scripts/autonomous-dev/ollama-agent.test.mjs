import test from 'node:test';
import assert from 'node:assert/strict';
import { isAllowedPath, parseModelResponse } from './ollama-agent.mjs';

test('allows only explicitly approved source and test paths', () => {
  assert.equal(isAllowedPath('apps/api/src/auth.js'), true);
  assert.equal(isAllowedPath('packages/core/test/orders.test.js'), true);
  assert.equal(isAllowedPath('.github/workflows/ci.yml'), false);
  assert.equal(isAllowedPath('package.json'), false);
  assert.equal(isAllowedPath('apps/api/src/../../.env'), false);
  assert.equal(isAllowedPath('/tmp/file.js'), false);
});

test('accepts a small patch only for an allowlisted existing path', () => {
  const patch = [
    'diff --git a/apps/api/src/example.js b/apps/api/src/example.js',
    'index 1111111..2222222 100644',
    '--- a/apps/api/src/example.js',
    '+++ b/apps/api/src/example.js',
    '@@ -1 +1 @@',
    '-const value = 1;',
    '+const value = 2;'
  ].join('\n');
  assert.equal(parseModelResponse({ summary: 'Fix example', patch }).paths[0], 'apps/api/src/example.js');
});

test('rejects protected paths and file deletion', () => {
  const protectedPatch = 'diff --git a/package.json b/package.json\n--- a/package.json\n+++ b/package.json\n@@ -1 +1 @@\n-a\n+b';
  assert.throws(() => parseModelResponse({ summary: 'bad', patch: protectedPatch }));
  const deletion = 'diff --git a/apps/api/src/a.js b/apps/api/src/a.js\ndeleted file mode 100644\n--- a/apps/api/src/a.js\n+++ /dev/null\n';
  assert.throws(() => parseModelResponse({ summary: 'bad', patch: deletion }));
});

test('returns a no-op when the model proposes no patch', () => {
  assert.deepEqual(parseModelResponse({ summary: 'No safe fix', patch: '' }).paths, []);
});
