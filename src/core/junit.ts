import { oneLine } from './sanitize.js';
import type { RunItem, RunResult } from './runner.js';

/** Text for an XML attribute or element. Control characters, which XML can't hold, are already escaped by `oneLine`. */
const xml = (text: string) =>
  (oneLine(text) as string & { toWellFormed(): string })
    .toWellFormed()
    .replace(/[\ufffe\uffff]/g, '\ufffd')
    .replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
    .replace(/\t/g, ' ');

const seconds = (ms: number) => (ms / 1000).toFixed(3);

/** Requests that weren't sent, e.g. after a failure with `bail`. */
export type NotRun = RunItem & { row?: number };

/**
 * The results of a run as a JUnit XML report, which most CI systems can show.
 * Each request is a test, and each collection (or data row) a suite. Holds
 * the masked messages only, never requests or responses.
 */
export function toJUnit(results: RunResult[], notRun: NotRun[] = []): string {
  const suites = new Map<string, { tests: string[]; failures: number; skipped: number; time: number }>();
  const add = ({ collection, request, row }: NotRun, time: number, inner: string) => {
    const name = collection.name + (row === undefined ? '' : ` [row ${row}]`);
    let suite = suites.get(name);
    if (!suite) suites.set(name, (suite = { tests: [], failures: 0, skipped: 0, time: 0 }));
    const className = [collection.name, ...(request.folder?.split('/') ?? [])].map((p) => p.replaceAll('.', ' ')).join('.');
    suite.tests.push(`    <testcase name="${xml(request.name)}" classname="${xml(className)}" time="${seconds(time)}"${inner ? `>${inner}</testcase>` : '/>'}`);
    suite.time += time;
    return suite;
  };

  for (const result of results) {
    const problems = [
      ...(result.error ? [result.error] : []),
      ...result.checks.filter((c) => !c.ok).map((c) => `${c.check}: ${c.message ?? 'failed'}`),
    ];
    const text = problems.map(xml).join('\n');
    const suite = add(result, result.duration, result.ok ? '' : `<failure message="${xml(problems.join('; '))}">${text}</failure>`);
    if (!result.ok) suite.failures++;
  }
  for (const item of notRun) add(item, 0, '<skipped/>').skipped++;

  const all = [...suites.values()];
  const sum = (key: 'failures' | 'skipped' | 'time') => all.reduce((n, s) => n + s[key], 0);
  const counts = (tests: number, failures: number, skipped: number, time: number) =>
    `tests="${tests}" failures="${failures}" errors="0" skipped="${skipped}" time="${seconds(time)}"`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites ${counts(results.length + notRun.length, sum('failures'), sum('skipped'), sum('time'))}>`,
    ...[...suites].flatMap(([name, s]) => [
      `  <testsuite name="${xml(name)}" ${counts(s.tests.length, s.failures, s.skipped, s.time)}>`,
      ...s.tests,
      '  </testsuite>',
    ]),
    '</testsuites>',
    '',
  ].join('\n');
}
