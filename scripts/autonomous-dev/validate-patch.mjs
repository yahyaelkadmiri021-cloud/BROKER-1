import path from 'node:path';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';

const DEFAULT_LIMITS = Object.freeze({ maxBytes: 128 * 1024, maxFiles: 25, maxChangedLines: 3000 });
const ALLOWED_ROOTS = ['apps/', 'packages/', 'agents/', 'docs/', 'scripts/autonomous-dev/'];
const BLOCKED_NAMES = new Set(['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', '.gitmodules']);
const SECRET_PATTERNS = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /(?:ghp|github_pat)_[A-Za-z0-9_]{20,}/,
  /xoxb-[A-Za-z0-9-]{20,}/,
  /AKIA[0-9A-Z]{16}/,
  /sk-[A-Za-z0-9_-]{24,}/
];

function safePath(raw) {
  if (!raw || raw === '/dev/null' || raw.startsWith('/') || raw.includes('\\')) return false;
  const normalized = path.posix.normalize(raw);
  if (normalized !== raw || normalized === '..' || normalized.startsWith('../')) return false;
  if (!ALLOWED_ROOTS.some(root => normalized.startsWith(root))) return false;
  const segments = normalized.split('/');
  if (segments.some(segment => segment === '.git' || segment === '.github' || segment === '.broker-dev' || segment.startsWith('.env'))) return false;
  const name = path.posix.basename(normalized);
  if (BLOCKED_NAMES.has(name) || name.startsWith('.env')) return false;
  if (normalized.startsWith('.github/')) return false;
  return true;
}

/** Validate a unified diff before any separate patch-application stage. Never applies it. */
export function validatePatch(diff, limits = {}) {
  const cap = { ...DEFAULT_LIMITS, ...limits };
  const reasons = [];
  if (typeof diff !== 'string' || diff.length === 0) {
    return { accepted: false, reasons: ['empty_or_invalid_patch'], fileCount: 0, changedLines: 0 };
  }
  const byteLength = Buffer.byteLength(diff, 'utf8');
  if (byteLength > cap.maxBytes) reasons.push('patch_exceeds_byte_limit');

  const fileHeaders = [...diff.matchAll(/^diff --git a\/(.+) b\/(.+)$/gm)];
  const files = fileHeaders.map(match => ({ oldPath: match[1], newPath: match[2] }));
  if (files.length === 0) reasons.push('missing_git_diff_headers');
  if (files.length > cap.maxFiles) reasons.push('too_many_files');

  for (const file of files) {
    if ((file.oldPath !== '/dev/null' && !safePath(file.oldPath)) || (file.newPath !== '/dev/null' && !safePath(file.newPath))) reasons.push('path_outside_allowlist_or_protected');
  }

  // Validate the paths Git will actually patch, not only the diff --git summary.
  // Reject rename/mode-only or malformed blocks that do not contain one unambiguous
  // pair of unified-diff file headers.
  const blocks = diff.split(/^diff --git /m).slice(1);
  if (blocks.length !== files.length) reasons.push('malformed_git_diff_headers');
  for (let index = 0; index < Math.min(blocks.length, files.length); index += 1) {
    const oldLine = blocks[index].match(/^--- (.+)$/m)?.[1];
    const newLine = blocks[index].match(/^\+\+\+ (.+)$/m)?.[1];
    const expectedOld = `a/${files[index].oldPath}`;
    const expectedNew = `b/${files[index].newPath}`;
    if (!oldLine || !newLine ||
        (oldLine !== expectedOld && oldLine !== '/dev/null') ||
        (newLine !== expectedNew && newLine !== '/dev/null')) {
      reasons.push('unified_diff_path_mismatch');
    }
  }
  if (/^GIT binary patch$/m.test(diff) || /^Binary files /m.test(diff)) reasons.push('binary_patch_not_allowed');
  if (/^(?:old mode|new mode|new file mode|deleted file mode) 120000$/m.test(diff)) reasons.push('symlink_mode_not_allowed');
  if (/^(?:old mode|new mode|new file mode|deleted file mode) 160000$/m.test(diff)) reasons.push('submodule_mode_not_allowed');

  const changed = diff.split(/\r?\n/).filter(line => (line.startsWith('+') && !line.startsWith('+++')) || (line.startsWith('-') && !line.startsWith('---')));
  if (changed.length > cap.maxChangedLines) reasons.push('too_many_changed_lines');
  for (const line of changed) {
    if (!line.startsWith('+')) continue;
    const content = line.slice(1);
    if (SECRET_PATTERNS.some(pattern => pattern.test(content))) {
      reasons.push('credential_pattern_in_added_content');
      break;
    }
  }

  return {
    accepted: reasons.length === 0,
    reasons: [...new Set(reasons)],
    fileCount: files.length,
    changedLines: changed.length,
    byteLength,
    safety: { applied: false, commandsExecuted: false, secretsIncludedInReport: false, requiresIndependentReview: true }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const file = process.argv[2];
    if (!file) throw new Error('Usage: node validate-patch.mjs <patch.diff>');
    const result = validatePatch(fs.readFileSync(path.resolve(file), 'utf8'));
    process.stdout.write(JSON.stringify(result, null, 2) + '\\n');
    if (!result.accepted) process.exitCode = 2;
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : 'Patch validation failed') + '\\n');
    process.exitCode = 1;
  }
}
