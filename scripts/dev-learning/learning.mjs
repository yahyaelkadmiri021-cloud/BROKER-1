import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const CATEGORIES = Object.freeze([
  'tests', 'security', 'reliability', 'documentation', 'automation',
  'marketplace', 'infrastructure', 'performance', 'integrations'
]);
export const OUTCOMES = Object.freeze(['success', 'failure', 'blocked']);
export const SOURCES = Object.freeze(['ci', 'manual', 'review', 'agent']);
export const LESSON_CODES = Object.freeze([
  'tests_passed', 'tests_failed', 'ci_failed', 'task_completed',
  'task_blocked', 'flaky_test', 'unsafe_change_rejected',
  'cost_limit_reached', 'human_approval_required', 'review_changes_requested'
]);

const MAX_MEMORY_BYTES = 2 * 1024 * 1024;
const MAX_RECORDS = 10000;
const PROJECT_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const GENESIS = '0'.repeat(64);

function digest(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function assertEnum(value, allowed, field) {
  if (!allowed.includes(value)) throw new TypeError(`invalid_${field}`);
}

function validateInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('invalid_observation');
  const allowedKeys = ['project', 'category', 'outcome', 'source', 'lessonCode', 'testsPassed'];
  if (Object.keys(input).some(key => !allowedKeys.includes(key)) || allowedKeys.some(key => !Object.hasOwn(input, key))) {
    throw new TypeError('invalid_observation_fields');
  }
  if (typeof input.project !== 'string' || !PROJECT_ID.test(input.project)) throw new TypeError('invalid_project_id');
  assertEnum(input.category, CATEGORIES, 'category');
  assertEnum(input.outcome, OUTCOMES, 'outcome');
  assertEnum(input.source, SOURCES, 'source');
  assertEnum(input.lessonCode, LESSON_CODES, 'lesson_code');
  if (typeof input.testsPassed !== 'boolean') throw new TypeError('invalid_tests_passed');
  if (input.outcome === 'success' && input.testsPassed !== true) throw new TypeError('success_requires_passing_tests');
  if (input.outcome === 'failure' && input.testsPassed !== false) throw new TypeError('failure_requires_failed_tests');
}

function hashRecord(record) {
  const { hash, ...body } = record;
  return digest(`${body.previousHash}\n${JSON.stringify(body)}`);
}

export function verifyLearningMemory(text) {
  if (typeof text !== 'string') throw new TypeError('invalid_memory_text');
  if (Buffer.byteLength(text, 'utf8') > MAX_MEMORY_BYTES) throw new RangeError('learning_memory_too_large');
  const lines = text.split('\n').filter(Boolean);
  if (lines.length > MAX_RECORDS) throw new RangeError('learning_memory_record_limit');
  let previousHash = GENESIS;
  const records = [];
  for (const line of lines) {
    let record;
    try { record = JSON.parse(line); } catch { throw new Error('learning_memory_corrupt_json'); }
    if (!record || record.schemaVersion !== 1 || record.previousHash !== previousHash) {
      throw new Error('learning_memory_chain_broken');
    }
    const { hash, ...body } = record;
    if (typeof hash !== 'string' || hash !== hashRecord(record)) throw new Error('learning_memory_hash_mismatch');
    const input = {
      project: body.project, category: body.category, outcome: body.outcome,
      source: body.source, lessonCode: body.lessonCode, testsPassed: body.testsPassed
    };
    validateInput(input);
    if (typeof body.recordedAt !== 'string' || !Number.isFinite(Date.parse(body.recordedAt))) {
      throw new Error('learning_memory_invalid_timestamp');
    }
    records.push(record);
    previousHash = hash;
  }
  return { records, lastHash: previousHash };
}

export function createLearningStore({ rootDir = process.cwd(), now = () => new Date() } = {}) {
  const directory = path.resolve(rootDir, '.broker-dev');
  const memoryPath = path.join(directory, 'learning.jsonl');

  function read() {
    if (!fs.existsSync(memoryPath)) return { records: [], lastHash: GENESIS };
    return verifyLearningMemory(fs.readFileSync(memoryPath, 'utf8'));
  }

  function recordOutcome(input) {
    validateInput(input);
    const current = read();
    if (current.records.length >= MAX_RECORDS) throw new RangeError('learning_memory_record_limit');
    const timestamp = now();
    if (!(timestamp instanceof Date) || !Number.isFinite(timestamp.getTime())) throw new TypeError('invalid_clock');
    const body = {
      schemaVersion: 1,
      recordedAt: timestamp.toISOString(),
      project: input.project,
      category: input.category,
      outcome: input.outcome,
      source: input.source,
      lessonCode: input.lessonCode,
      testsPassed: input.testsPassed,
      previousHash: current.lastHash
    };
    const record = { ...body, hash: hashRecord(body) };
    const serialized = JSON.stringify(record) + '\n';
    const currentSize = fs.existsSync(memoryPath) ? fs.statSync(memoryPath).size : 0;
    if (currentSize + Buffer.byteLength(serialized, 'utf8') > MAX_MEMORY_BYTES) {
      throw new RangeError('learning_memory_too_large');
    }
    fs.mkdirSync(directory, { recursive: true });
    fs.appendFileSync(memoryPath, serialized, { encoding: 'utf8', flag: 'a' });
    return { recorded: true, recordCount: current.records.length + 1, hash: record.hash };
  }

  return Object.freeze({
    recordOutcome,
    readMemory: () => read(),
    memoryPath
  });
}

export function recommendPriorities(candidates, records, { project } = {}) {
  if (!Array.isArray(candidates) || !Array.isArray(records)) throw new TypeError('invalid_recommendation_input');
  if (project !== undefined && (typeof project !== 'string' || !PROJECT_ID.test(project))) throw new TypeError('invalid_project_id');
  const stats = new Map(CATEGORIES.map(category => [category, { success: 0, failure: 0, blocked: 0 }]));
  for (const record of records) {
    if ((project !== undefined && record.project !== project) || !stats.has(record.category) || !OUTCOMES.includes(record.outcome)) continue;
    stats.get(record.category)[record.outcome] += 1;
  }

  return candidates.map(candidate => {
    if (!candidate || !stats.has(candidate.category)) throw new TypeError('invalid_candidate_category');
    if (!Number.isInteger(candidate.basePriority) || candidate.basePriority < 0 || candidate.basePriority > 100) {
      throw new TypeError('invalid_base_priority');
    }
    const sample = stats.get(candidate.category);
    const completed = sample.success + sample.failure;
    const confidence = completed >= 3 ? 'usable' : 'low';
    const posteriorSuccessRate = (sample.success + 1) / (completed + 2);
    const adjustment = confidence === 'usable'
      ? Math.max(-10, Math.min(10, Math.round((posteriorSuccessRate - 0.5) * 20)))
      : 0;
    return {
      category: candidate.category,
      basePriority: candidate.basePriority,
      learnedAdjustment: adjustment,
      recommendedPriority: Math.max(0, Math.min(100, candidate.basePriority + adjustment)),
      evidence: { successes: sample.success, failures: sample.failure, blocked: sample.blocked },
      confidence
    };
  }).sort((a, b) => b.recommendedPriority - a.recommendedPriority || a.category.localeCompare(b.category));
}
