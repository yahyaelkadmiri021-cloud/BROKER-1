import test from 'node:test';
import assert from 'node:assert/strict';
import { isAllowedPath, parseModelResponse } from './ollama-agent.mjs';

test('allows only explicitly approved source and test paths', () => {
  assert.equal(isAllowedPath('apps/api/src/auth.js'), true);
  assert.equal(isAllowedPath('packages/core/test/orders.test.js'), false);
  assert.equal(isAllowedPath('.github/workflows/ci.yml'), false);
  assert.equal(isAllowedPath('package.json'), false);
  assert.equal(isAllowedPath('apps/api/src/../../.env'), false);
  assert.equal(isAllowedPath('/tmp/file.js'), false);
});

test('accepts a bounded exact replacement for an allowlisted path', () => {
  const result = parseModelResponse({
    summary: 'Fix a validation edge case',
    path: 'apps/api/src/example.js',
    oldText: 'if (!value) return false;',
    newText: 'if (value == null) return false;'
  });
  assert.equal(result.path, 'apps/api/src/example.js');
  assert.equal(result.newText, 'if (value == null) return false;');
});

test('rejects protected paths, empty replacements, and oversized edits', () => {
  assert.throws(() => parseModelResponse({ summary: 'bad', path: '.github/workflows/ci.yml', oldText: 'x', newText: 'y' }));
  assert.throws(() => parseModelResponse({ summary: 'bad', path: 'apps/api/src/a.js', oldText: '', newText: 'y' }));
  assert.throws(() => parseModelResponse({ summary: 'bad', path: 'apps/api/src/a.js', oldText: 'x'.repeat(3001), newText: 'y' }));
});

test('rejects no-op replacements with identical text', () => {
  assert.throws(() => parseModelResponse({ summary: 'bad', path: 'apps/api/src/a.js', oldText: 'same', newText: 'same' }));
});
