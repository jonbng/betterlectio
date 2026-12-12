// Shared fixtures for radar-fixer tests. Everything here is synthetic.
import type { FixInput } from '../src/inputs';
import type { LeakContext } from '../src/leak-check';

export const CTX: LeakContext = { denylist: ['testperson hansen', 'example gymnasium'], secrets: ['sk-ant-test-secret-value-123456'] };

export function skeleton(extraHeader = 'opgjort') {
  return {
    v: 1,
    truncated: false,
    tables: [{ key: 's_m_Content_Content_SFTabStudentAbsenceDataTable', headers: ['hold', extraHeader, 'periode', '#num'], cols: 4 }],
    root: {
      t: '#root',
      k: [
        {
          t: 'div',
          i: 's_m_Content_Content_ctl#_pa',
          c: ['lf-island'],
          k: [
            {
              t: 'table',
              i: 's_m_Content_Content_SFTabStudentAbsenceDataTable',
              c: ['ls-table-layout#', 'lf-grid'],
              k: [
                { t: 'tr', k: [{ t: 'th', h: 'hold' }, { t: 'th', h: extraHeader, a: { colspan: '#' } }] },
                { t: 'tr', n: '6-20', k: [{ t: 'td' }, { t: 'td', a: { 'data-lectiocontextcard': '1' } }] },
              ],
            },
            { t: 'h2' },
          ],
        },
      ],
    },
  };
}

export function fixInput(over: Partial<FixInput> = {}): FixInput {
  return {
    page: 'fravaer',
    source: 'fixture',
    provenance: ['corpus fixture fixtures/fravaer-overview/old.html', 'corpus fixture fixtures/fravaer-overview/new.html'],
    oldStructure: { label: 'old', text: '<table class="lf-grid"><tr><th>Opgjort</th></tr></table>', truncated: false },
    newStructure: { label: 'new', text: '<table class="lf-grid"><tr><th>Opgjort</th><th>Procent</th></tr></table>', truncated: false },
    structureDiff: { label: 'diff', text: '+ <th>Procent</th>', truncated: false },
    findings: null,
    goldens: [{ fixture: 'fixtures/fravaer-overview/old.html', lectioVersion: '24.031', json: '{"holds":[]}' }],
    notes: ['synthetic test input'],
    ...over,
  };
}
