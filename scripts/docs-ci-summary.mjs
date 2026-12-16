import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const mode = process.argv[2];
if (!['site', 'samples'].includes(mode)) throw new Error('Choose site or samples');
const cell = (value) =>
  String(value ?? '')
    .replaceAll('|', '\\|')
    .replace(/[\r\n]/g, ' ');
const file = resolve(
  mode === 'samples'
    ? 'packages/sdk/.stack-build/docs-sample-results.json'
    : 'apps/web/.stack-build/docs-lighthouse/scores.json',
);
let summary = `## Documentation ${mode}\n\n`;
if (!existsSync(file)) {
  summary += 'No results file was produced. Inspect the failed validation step in the job log.\n';
} else {
  const report = JSON.parse(readFileSync(file, 'utf8'));
  if (mode === 'samples') {
    summary += `${Number(report.passed)}/${Number(report.executions)} executions passed; ${Number(report.uniqueExecutableSamples)} unique samples.\n\n`;
    summary += '| Sample | Mode | Result | Transport cause |\n| --- | --- | --- | --- |\n';
    for (const result of report.results)
      summary += `| ${cell(result.id)} | ${cell(result.mode)} | ${result.passed ? 'PASS' : 'FAIL'} | ${cell(result.errorCode)} |\n`;
  } else {
    summary += '| Page | Performance | Accessibility |\n| --- | --- | --- |\n';
    for (const result of report)
      summary += `| ${cell(result.page)} | ${Number(result.performance)} | ${Number(result.accessibility)} |\n`;
  }
}
summary +=
  '\nDiagnostic artifact uploads are best effort; validation failures still fail the job.\n';
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
else console.log(summary);
