import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDevelopmentPrompt, validateDevelopmentInputs, validateUnifiedDiffProposal
} from '../src/self-development.js';

test('development prompt includes only supplied source and requires proposal-only unified diff', () => {
  const prompt = buildDevelopmentPrompt('Improve local retry handling', [
    { path: 'src/worker.js', content: 'export function work() {}' }
  ]);
  assert.match(prompt, /BROKER Local Self-Development Engineer/);
  assert.match(prompt, /unified git diff only/);
  assert.match(prompt, /Do not execute commands/);
  assert.match(prompt, /FILE: src\/worker.js/);
});

test('development inputs reject traversal, secret files, oversized context, and likely credentials', () => {
  assert.throws(() => validateDevelopmentInputs('fix', [{ path: '../outside.js', content: 'x' }]), /not allowed/);
  assert.throws(() => validateDevelopmentInputs('fix', [{ path: '.env', content: 'x' }]), /not allowed/);
  assert.throws(() => validateDevelopmentInputs('fix', [{ path: 'config.js', content: "api_key='abcdefghijklmnop'" }]), /secret detected/);
  assert.throws(() => validateDevelopmentInputs('fix', [{ path: 'a.bin', content: 'x' }]), /not allowed/);
});

test('unified diff validator accepts a bounded patch and rejects prose or empty diffs', () => {
  assert.equal(validateUnifiedDiffProposal('diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -1 +1 @@\n-old\n+new'), true);
  assert.equal(validateUnifiedDiffProposal('Here is what I would change'), false);
  assert.equal(validateUnifiedDiffProposal('diff --git a/a.js b/a.js'), false);
});
