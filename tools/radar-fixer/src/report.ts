// PR body, commit message and GitHub job summary. The PR body is leak-checked
// before it is posted (cli.ts), like every outgoing request.
import { formatUsd } from './cost';
import type { FixerReport } from './fixer';
import type { FixInput } from './inputs';
import { getPage } from './pages';
import { MODEL } from './prompt';
import type { TestResult } from './tests';

function testLine(t: TestResult | null): string {
  if (!t) return 'not run';
  const icon = t.status === 'passed' ? 'passed' : t.status === 'not_run' ? 'not run' : t.status === 'timed_out' ? 'TIMED OUT' : 'FAILED';
  return `${icon}${t.summary ? ` (${t.summary})` : ''}${t.durationMs ? `, ${Math.round(t.durationMs / 1000)} s` : ''} — \`${t.label}\``;
}

export function commitMessage(report: FixerReport, date: string): string {
  return [
    `radar: draft fix for ${report.page} (${date})`,
    '',
    report.output?.summary ?? '',
    '',
    `AI-drafted by Radar D (${MODEL}) for ${report.platform}; needs human review before merge.`,
  ].join('\n');
}

export function prBody(opts: { report: FixerReport; input: FixInput; date: string; runUrl?: string }): string {
  const { report, input } = opts;
  const out = report.output!;
  const page = getPage(report.page);
  const testsFailing = report.tests && (report.tests.status === 'failed' || report.tests.status === 'timed_out');
  const lines: string[] = [];
  lines.push('> [!WARNING]');
  lines.push('> **AI-drafted parser fix (Radar D).** Not reviewed, not tested on real Lectio pages. Never merge without a human review; this bot never merges, signs or releases.');
  if (testsFailing) lines.push('>', '> **Tests are still failing after the final attempt.** Treat this as a starting point only.');
  lines.push('');
  lines.push(`**Page:** \`${report.page}\` — ${page.title} (\`${page.lectioPath}\`)  `);
  lines.push(`**Platform:** ${report.platform}  `);
  lines.push(`**Input:** ${input.source} — ${input.provenance.join('; ')}  `);
  if (input.findings) {
    lines.push(`**Lectio version:** ${input.findings.baseline_lectio_version ?? '?'} → ${input.findings.lectio_version ?? '?'}  `);
    if (input.findings.failures?.length) lines.push(`**Canary findings:** ${input.findings.failures.map((f) => `\`${f.code}\``).join(', ')}  `);
  }
  lines.push(`**Confidence (model's own):** ${out.confidence}`);
  lines.push('');
  lines.push('## Summary', '', out.summary, '');
  lines.push('## Rationale', '', out.rationale, '');
  if (out.risks.length) lines.push('## Risks to check', '', ...out.risks.map((r) => `- ${r}`), '');
  lines.push('## Diff', '', '```', report.applied?.stat ?? '(none)', '```', '');
  lines.push('## Tests', '');
  lines.push(`- Before the change: ${testLine(report.baselineTests)}`);
  lines.push(`- After the change: ${testLine(report.tests)}`);
  if (report.tests && report.tests.status !== 'not_run' && report.tests.status !== 'passed') {
    lines.push('', '<details><summary>Test output (last lines)</summary>', '', '```');
    lines.push(report.testOutputForPr ?? '(withheld by the leak check)');
    lines.push('```', '</details>');
  }
  if (input.source === 'canary') {
    lines.push('', '_The new layout came from a text-free canary skeleton, so the tests only prove the old layouts still parse. Before merging, capture an anonymized fixture of the new layout with `lectio-corpus/tools/build-corpus.ts`, add its golden, and re-run._');
  }
  lines.push('');
  lines.push('## Run', '');
  lines.push(`- Attempts: ${report.attempts.length} (max 2): ${report.attempts.map((a) => `#${a.n} ${a.result}`).join(', ')}`);
  lines.push(`- Model: ${[...new Set(report.attempts.map((a) => a.model).filter(Boolean))].join(', ') || MODEL}`);
  lines.push(`- Cost: ${formatUsd(report.costUsd)}`);
  if (opts.runUrl) lines.push(`- Workflow run: ${opts.runUrl}`);
  lines.push('');
  lines.push('## Reviewer checklist', '');
  lines.push('- [ ] Each changed selector/header reads the semantically same field as before (no silent remapping).');
  lines.push('- [ ] The old layout path is kept (fallback added, not replaced).');
  lines.push('- [ ] No unrelated changes, no new network/logging of page content.');
  lines.push('- [ ] Verified against an anonymized fixture of the new layout (or a manual check on Lectio).');
  lines.push('- [ ] Other platforms checked for the same break (see sibling `radar-draft` PRs).');
  lines.push('');
  lines.push('<sub>Privacy: only anonymized structure (canary skeletons or lectio-corpus fixtures), goldens and our own parser source were sent to the Anthropic API under commercial terms, after a closed-world leak check. No Lectio credentials, cookies, names or free text.</sub>');
  return lines.join('\n');
}

export function jobSummary(opts: { report: FixerReport | null; page: string; platform: string; prUrl?: string | null; error?: string | null; skipped?: string | null }): string {
  const { report } = opts;
  const lines = [`### Radar D — ${opts.page} / ${opts.platform}`, ''];
  if (opts.skipped) lines.push(`Skipped: ${opts.skipped}`);
  if (opts.error) lines.push(`**Error:** ${opts.error}`);
  if (report) {
    lines.push(`- Outcome: **${report.outcome}** — ${report.message}`);
    if (report.output) lines.push(`- Model answer: ${report.output.outcome}, confidence ${report.output.confidence}: ${report.output.summary}`);
    lines.push(`- Attempts: ${report.attempts.map((a) => `#${a.n} ${a.result}${a.detail ? ` (${a.detail.split('\n')[0].slice(0, 120)})` : ''}`).join('; ') || 'none'}`);
    lines.push(`- Tests: before ${testLine(report.baselineTests)}; after ${testLine(report.tests)}`);
    lines.push(`- Cost: ${formatUsd(report.costUsd)}; request size ${report.requestChars} characters`);
  }
  if (opts.prUrl) lines.push(`- Draft PR: ${opts.prUrl}`);
  return lines.join('\n') + '\n';
}
