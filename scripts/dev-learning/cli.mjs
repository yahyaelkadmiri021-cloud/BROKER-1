import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CATEGORIES, createLearningStore, recommendPriorities } from './learning.mjs';

function usage() {
  return [
    'Usage:',
    '  node scripts/dev-learning/cli.mjs record <project> <category> <outcome> <lessonCode> <source> <testsPassed>',
    '  node scripts/dev-learning/cli.mjs recommend <project>',
    '',
    'Allowed categories: ' + CATEGORIES.join(', '),
    'Allowed outcomes: success, failure, blocked',
    'Allowed sources: ci, manual, review, agent',
    'testsPassed: true or false'
  ].join('\n');
}

export function runLearningCli(args, rootDir = process.cwd()) {
  const [command, ...values] = args;
  if (command === 'record' && values.length === 6) {
    const [project, category, outcome, lessonCode, source, testsValue] = values;
    if (testsValue !== 'true' && testsValue !== 'false') throw new TypeError('testsPassed_must_be_boolean');
    const store = createLearningStore({ rootDir });
    return store.recordOutcome({
      project, category, outcome, lessonCode, source, testsPassed: testsValue === 'true'
    });
  }
  if (command === 'recommend' && values.length === 1) {
    const store = createLearningStore({ rootDir });
    const memory = store.readMemory();
    return {
      project: values[0],
      recordCount: memory.records.filter(record => record.project === values[0]).length,
      recommendations: recommendPriorities(
        CATEGORIES.map(category => ({ category, basePriority: 50 })),
        memory.records,
        { project: values[0] }
      )
    };
  }
  throw new TypeError(usage());
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const result = runLearningCli(process.argv.slice(2));
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } catch (error) {
    process.stderr.write((error?.message || 'learning_command_failed') + '\n');
    process.exitCode = 1;
  }
}
