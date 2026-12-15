import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePatch } from './validate-patch.mjs';

const patch = (file, added = 'export const ready = true;') =>
  `diff --git a/${file} b/${file}
index 1111111..2222222 100644
--- a/${file}
+++ b/${file}
@@ -1 +1 @@
-const ready = false;
+${added}
`;

test('accepts a small source patch inside an allowed project directory', () => {
  const result = validatePatch(patch('apps/api/src/ready.js'));
  assert.equal(result.accepted, true);
  assert.equal(result.fileCount, 1);
  assert.equal(result.safety.applied, false);
});

test('rejects traversal, absolute, and protected configuration paths', () => {
  for (const file of ['../../outside.js', '/etc/passwd', 'apps/api/.env.production', 'apps/api/.env/secret', 'apps/api/.git/config', 'apps/api/.github/workflows/ci.yml', 'apps/api/.broker-dev/learning.jsonl', 'package.json', '.github/workflows/ci.yml']) {
    assert.equal(validatePatch(patch(file)).accepted, false, file);
  }
});

test('rejects unified-diff paths that disagree with the validated diff summary', () => {
  const safe = patch('apps/api/src/ready.js');
  const traversal = safe.replace('--- a/apps/api/src/ready.js', '--- a/../../outside.js');
  const redirected = safe.replace('+++ b/apps/api/src/ready.js', '+++ b/apps/api/src/other.js');
  assert.ok(validatePatch(traversal).reasons.includes('unified_diff_path_mismatch'));
  assert.ok(validatePatch(redirected).reasons.includes('unified_diff_path_mismatch'));
});

test('rejects credential-shaped values in added lines without returning them', () => {
  const secret = 'ghp_' + 'A'.repeat(32);
  const result = validatePatch(patch('apps/api/src/config.js', `const token = "${secret}";`));
  assert.equal(result.accepted, false);
  assert.ok(result.reasons.includes('credential_pattern_in_added_content'));
  assert.equal(JSON.stringify(result).includes(secret), false);
});

test('rejects binary, symlink and oversized patches', () => {
  const binary = patch('apps/api/src/a.js') + '\nGIT binary patch';
  assert.ok(validatePatch(binary).reasons.includes('binary_patch_not_allowed'));
  const symlink = patch('apps/api/src/a.js').replace('index 1111111..2222222 100644', 'new file mode 120000\nindex 1111111..2222222 120000');
  assert.ok(validatePatch(symlink).reasons.includes('symlink_mode_not_allowed'));
  assert.ok(validatePatch(patch('apps/api/src/a.js'), { maxBytes: 10 }).reasons.includes('patch_exceeds_byte_limit'));
});

test('rejects a patch with no recognized git file headers', () => {
  assert.ok(validatePatch('not a patch').reasons.includes('missing_git_diff_headers'));
});
