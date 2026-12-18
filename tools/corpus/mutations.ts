// DOM mutations that simulate Lectio markup changes on real corpus pages.
//
// tools/corpus/contracts.test.ts applies them to a fresh copy of each
// fixture and checks that BetterLectio notices: either the parse is
// unchanged, or the page contract / was-non-empty guard fails with a stable
// reason. Every helper is deterministic and works on linkedom documents.

type Doc = Document;

/** Replace `token` in every element id that contains it (and in `for`/`name` refs). */
export function renameIdToken(doc: Doc, token: string, replacement: string): void {
  for (const el of Array.from(doc.querySelectorAll(`[id*="${token}"]`))) {
    el.setAttribute('id', (el.getAttribute('id') ?? '').split(token).join(replacement));
  }
}

/** Rename every non-empty header cell (`th`) inside `scope` tables, like a Lectio relabel. */
export function renameHeaders(doc: Doc, scope = 'table'): void {
  for (const table of Array.from(doc.querySelectorAll(scope))) {
    for (const th of Array.from(table.querySelectorAll('th'))) {
      const text = (th.textContent ?? '').trim();
      if (text) th.textContent = `${text} (ny)`;
    }
  }
}

/** Replace a class token on every element matching `selector` that has it. */
export function renameClass(doc: Doc, from: string, to: string, selector = `.${from}`): void {
  for (const el of Array.from(doc.querySelectorAll(selector))) {
    const classes = (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
    el.setAttribute('class', classes.map((c) => (c === from ? to : c)).join(' '));
  }
}

/** Rename an attribute on every element matching `selector`. */
export function renameAttribute(doc: Doc, selector: string, from: string, to: string): void {
  for (const el of Array.from(doc.querySelectorAll(selector))) {
    const value = el.getAttribute(from);
    if (value === null) continue;
    el.removeAttribute(from);
    el.setAttribute(to, value);
  }
}

/** Rewrite an attribute's value on every element matching `selector`. */
export function rewriteAttribute(doc: Doc, selector: string, attr: string, fn: (value: string) => string): void {
  for (const el of Array.from(doc.querySelectorAll(selector))) {
    const value = el.getAttribute(attr);
    if (value !== null) el.setAttribute(attr, fn(value));
  }
}

/** Data rows (rows with a `td`) of the tables matching `tableSelector`. */
export function dataRows(doc: Doc, tableSelector: string): Element[] {
  const rows: Element[] = [];
  for (const table of Array.from(doc.querySelectorAll(tableSelector))) {
    for (const row of Array.from(table.querySelectorAll('tr'))) {
      if (row.closest('table') === table && Array.from(row.children).some((c) => c.tagName === 'TD')) rows.push(row);
    }
  }
  return rows;
}

/** Remove the last own `td` of every data row in the matching tables (a dropped column). */
export function dropLastCell(doc: Doc, tableSelector: string, keep: (index: number) => boolean = () => false): void {
  dataRows(doc, tableSelector).forEach((row, index) => {
    if (keep(index)) return;
    const cells = Array.from(row.children).filter((c) => c.tagName === 'TD');
    cells[cells.length - 1]?.remove();
  });
}

/** Keep every third item (indices 0, 3, 6, …): "most rows changed" mutations. */
export const keepEveryThird = (index: number): boolean => index % 3 === 0;
