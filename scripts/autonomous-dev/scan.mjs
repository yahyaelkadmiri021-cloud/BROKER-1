import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const IGNORED = new Set(['.git', 'node_modules', 'coverage', 'dist', 'build', '.next', 'data', 'vendor']);
const TEXT_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.json', '.yml', '.yaml', '.toml', '.md', '.txt', '.sh', '.sql', '.html', '.css']);
const SECRET_RULES = [
  { id: 'private_key_block', pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { id: 'aws_access_key', pattern: new RegExp('A' + 'KIA[0-9A-Z]{16}') },
  { id: 'github_token', pattern: new RegExp('(?:ghp|github_pat)_' + '[A-Za-z0-9_]{20,}') },
  { id: 'slack_bot_token', pattern: new RegExp('xoxb-' + '[A-Za-z0-9-]{20,}') },
  { id: 'openai_style_key', pattern: new RegExp('sk-' + '[A-Za-z0-9_-]{24,}') }
];

function inside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

function readPackage(file, relativePath, findings) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      path: relativePath,
      name: typeof value.name === 'string' ? value.name : null,
      scripts: Object.keys(value.scripts ?? {}).sort(),
      workspaces: Array.isArray(value.workspaces) ? value.workspaces : []
    };
  } catch {
    findings.push({ rule: 'invalid_package_json', path: relativePath });
    return null;
  }
}

/**
 * Read-only repository inventory and high-confidence secret-pattern scan.
 * It never follows symlinks, executes project code, writes files, or prints secret values.
 */
export function scanRepository(root = process.cwd(), options = {}) {
  const maxFiles = Number.isInteger(options.maxFiles) ? Math.max(1, Math.min(options.maxFiles, 20000)) : 5000;
  const maxFileBytes = Number.isInteger(options.maxFileBytes) ? Math.max(1024, Math.min(options.maxFileBytes, 1024 * 1024)) : 256 * 1024;
  const absoluteRoot = path.resolve(root);
  const rootStat = fs.statSync(absoluteRoot);
  if (!rootStat.isDirectory()) throw new Error('Repository root must be a directory');

  const files = [];
  const packages = [];
  const findings = [];
  const queue = [absoluteRoot];

  while (queue.length) {
    const current = queue.pop();
    const entries = fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!IGNORED.has(entry.name)) queue.push(path.join(current, entry.name));
        continue;
      }
      if (!entry.isFile()) continue;
      const fullPath = path.join(current, entry.name);
      if (!inside(absoluteRoot, fullPath)) continue;
      const relativePath = path.relative(absoluteRoot, fullPath).split(path.sep).join('/');
      const baseName = path.posix.basename(relativePath);
      if (baseName === '.env' || (baseName.startsWith('.env.') && baseName !== '.env.example')) {
        findings.push({ rule: 'environment_file_present', path: relativePath });
        continue;
      }
      files.push({ fullPath, relativePath });
      if (files.length > maxFiles) {
        throw new Error(`Repository scan exceeded the ${maxFiles} file safety limit`);
      }
    }
  }

  files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  for (const file of files) {
    if (path.posix.basename(file.relativePath) === 'package.json') {
      const pkg = readPackage(file.fullPath, file.relativePath, findings);
      if (pkg) packages.push(pkg);
    }
    if (!TEXT_EXTENSIONS.has(path.extname(file.relativePath).toLowerCase())) continue;
    let stat;
    try { stat = fs.statSync(file.fullPath); } catch { continue; }
    if (stat.size > maxFileBytes) {
      findings.push({ rule: 'file_skipped_size_limit', path: file.relativePath });
      continue;
    }
    let content;
    try { content = fs.readFileSync(file.fullPath, 'utf8'); } catch { continue; }
    if (content.includes('\u0000')) continue;
    for (const rule of SECRET_RULES) {
      if (rule.pattern.test(content)) findings.push({ rule: rule.id, path: file.relativePath });
    }
  }

  packages.sort((a, b) => a.path.localeCompare(b.path));
  findings.sort((a, b) => a.path.localeCompare(b.path) || a.rule.localeCompare(b.rule));
  return {
    schemaVersion: 1,
    mode: 'read-only',
    scannedAt: new Date().toISOString(),
    root: path.basename(absoluteRoot),
    fileCount: files.length,
    packageCount: packages.length,
    packages,
    findings,
    status: findings.length ? 'review_required' : 'scanned',
    limits: { maxFiles, maxFileBytes },
    safety: {
      executedProjectCode: false,
      followedSymlinks: false,
      wroteFiles: false,
      secretValuesIncluded: false
    }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const report = scanRepository(process.argv[2] ? path.resolve(process.argv[2]) : process.cwd());
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    if (report.status === 'review_required') process.exitCode = 2;
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : 'Repository scan failed') + '\n');
    process.exitCode = 1;
  }
}
