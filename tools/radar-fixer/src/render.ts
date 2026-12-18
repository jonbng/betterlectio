// Turn validated inputs into compact, model-friendly text.
//
// - Canary skeletons (already closed-world checked) become one indented line
//   per node: `table#s_m_Content_Content_GV.lf-grid [lec-role=x] h=opgjort ×6-20`.
//   That is a fraction of the JSON's tokens and contains only validated tokens.
// - Corpus fixtures (already anonymized) are minimized: head/scripts/styles/
//   comments dropped and runs of structurally identical siblings collapsed to
//   at most MAX_SAME, so a 230 KB page fits a prompt without losing layout.
import { parseHTML } from 'linkedom';

export interface SkeletonNodeLike {
  t: string;
  i?: string;
  c?: string[];
  a?: Record<string, string>;
  h?: string;
  k?: SkeletonNodeLike[];
  n?: string;
}

export interface RenderResult {
  text: string;
  truncated: boolean;
  lines: number;
}

export function renderSkeleton(root: SkeletonNodeLike, maxLines = 2500): RenderResult {
  const out: string[] = [];
  let truncated = false;
  const visit = (node: SkeletonNodeLike, depth: number) => {
    if (out.length >= maxLines) {
      truncated = true;
      return;
    }
    let line = ' '.repeat(depth) + node.t;
    if (node.i) line += `#${node.i}`;
    if (node.c?.length) line += '.' + node.c.join('.');
    if (node.a && Object.keys(node.a).length) {
      line += ' [' + Object.entries(node.a).map(([k, v]) => `${k}=${v}`).join(' ') + ']';
    }
    if (node.h) line += ` h=${JSON.stringify(node.h)}`;
    if (node.n) line += ` ×${node.n}`;
    out.push(line);
    for (const child of node.k ?? []) visit(child, depth + 1);
  };
  visit(root, 0);
  if (truncated) out.push(`… [truncated at ${maxLines} lines]`);
  return { text: out.join('\n'), truncated, lines: out.length };
}

const MAX_SAME = 3;
const COLLAPSIBLE = new Set(['TR', 'LI', 'OPTION', 'DIV', 'A', 'SPAN', 'TD', 'P', 'BR']);

function signature(el: Element): string {
  const kids = Array.from(el.children).map((c) => c.tagName).join(',');
  return `${el.tagName}|${el.getAttribute('class') ?? ''}|${kids}`;
}

/**
 * Minimize an ANONYMIZED corpus fixture for the prompt. Never call this on
 * raw Lectio HTML: it reduces size, it does not anonymize.
 */
export function minimizeFixtureHtml(html: string, maxChars = 60_000): RenderResult {
  const { document } = parseHTML(html);
  for (const sel of ['script', 'style', 'noscript', 'link', 'meta', 'svg', 'iframe']) {
    document.querySelectorAll(sel).forEach((el: Element) => el.remove());
  }
  // Comments
  const walker = document.createTreeWalker(document, 128 /* NodeFilter.SHOW_COMMENT */);
  const comments: Node[] = [];
  while (walker.nextNode()) comments.push(walker.currentNode);
  comments.forEach((c) => c.parentNode?.removeChild(c));
  // Hidden ASP.NET inputs carry nothing a parser needs.
  document.querySelectorAll('input[type="hidden"]').forEach((el: Element) => el.remove());

  let collapsed = 0;
  const collapse = (parent: Element) => {
    const children = Array.from(parent.children);
    let runSig = '';
    let run = 0;
    for (const child of children) {
      const sig = COLLAPSIBLE.has(child.tagName) ? signature(child) : '';
      if (sig && sig === runSig) {
        run++;
        if (run > MAX_SAME) {
          child.remove();
          collapsed++;
          continue;
        }
      } else {
        runSig = sig;
        run = 1;
      }
      collapse(child);
    }
  };
  const body = document.body ?? document.documentElement;
  collapse(body);

  // Normalize line endings first: Lectio serves CRLF and corpus fixtures keep
  // their bytes, so a CRLF page vs an LF page would otherwise differ on every
  // line and bury the real change under a truncated whole-page diff.
  let text = (body.outerHTML as string)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ');
  if (collapsed) text = `<!-- radar: ${collapsed} repeated sibling elements collapsed (max ${MAX_SAME} per run) -->\n` + text;
  let truncated = false;
  if (text.length > maxChars) {
    truncated = true;
    text = text.slice(0, maxChars) + `\n<!-- radar: truncated, ${text.length - maxChars} more characters not shown -->`;
  }
  return { text, truncated, lines: text.split('\n').length };
}

/** Small line diff (LCS) for two rendered structures, capped. */
export function lineDiff(before: string, after: string, maxLines = 400): RenderResult {
  const a = before.split('\n');
  const b = after.split('\n');
  // Guard O(n·m): fall back to a set diff for huge inputs.
  if (a.length * b.length > 4_000_000) {
    const sa = new Set(a);
    const sb = new Set(b);
    const lines = [
      ...a.filter((l) => !sb.has(l)).map((l) => `- ${l}`),
      ...b.filter((l) => !sa.has(l)).map((l) => `+ ${l}`),
    ];
    const truncated = lines.length > maxLines;
    return { text: lines.slice(0, maxLines).join('\n') + (truncated ? '\n… [diff truncated]' : ''), truncated, lines: lines.length };
  }
  const dp: Uint32Array[] = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const lines: string[] = [];
  let i = 0;
  let j = 0;
  let inHunk = false;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      if (inHunk) lines.push(`  ${a[i]}`); // one line of trailing context
      inHunk = false;
      i++;
      j++;
      continue;
    }
    if (!inHunk) {
      if (lines.length) lines.push('…');
      if (i > 0) lines.push(`  ${a[i - 1]}`); // one line of leading context
      inHunk = true;
    }
    if (j < b.length && (i >= a.length || dp[i][j + 1] >= dp[i + 1][j])) {
      lines.push(`+ ${b[j]}`);
      j++;
    } else {
      lines.push(`- ${a[i]}`);
      i++;
    }
  }
  const truncated = lines.length > maxLines;
  return {
    text: lines.length ? lines.slice(0, maxLines).join('\n') + (truncated ? '\n… [diff truncated]' : '') : '(no line differences)',
    truncated,
    lines: lines.length,
  };
}
