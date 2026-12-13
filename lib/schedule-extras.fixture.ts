// Synthetic SkemaNy week for schedule-extras tests (no real student data).
import { parseHTML } from 'linkedom';

const attr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/\n/g, '&#10;');

export interface FakeBrick {
  date: string; // YYYY-MM-DD
  from: string; // HH:MM
  to: string;
  holds?: Array<[string, string]>; // [contextcard id, code]
  cls?: string;
  href?: string;
  topEm?: number;
}

function dm(date: string) {
  const [y, m, d] = date.split('-').map(Number);
  return `${d}/${m}-${y}`;
}

export function brickHtml(b: FakeBrick, ownerParam = 'elevid=10000000001'): string {
  const holds = b.holds ?? [['HE1001', '1a Ma']];
  const tooltip = `${dm(b.date)} ${b.from} til ${b.to}\nHold: ${holds.map((h) => h[1]).join(', ')}\nLokale: 101`;
  const href = b.href ?? `/lectio/999/aktivitet/aktivitetforside2.aspx?absid=${Math.abs(hash(b.date + b.from))}&amp;${ownerParam}`;
  return `<a href="${href}" class="s2skemabrik s2bgbox s2brik ${b.cls ?? ''}" style="position:absolute; top:${b.topEm ?? 1}em; left:0.55em;height:5em;width:9.09em;" data-tooltip="${attr(tooltip)}">
    <div class="s2skemabrikInnerContainer"><div class="s2skemabrikcontent">${holds.map(([id, code]) => `<span data-lectioContextCard="${id}">${code}</span>`).join(' ')} • 101</div></div></a>`;
}

function hash(s: string): number {
  let h = 7;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0;
  return h || 1;
}

export const WEEK = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'];

export function weekHtml(bricks: FakeBrick[], opts: { ownerParam?: string; head?: string; dates?: string[] } = {}): string {
  const dates = opts.dates ?? WEEK;
  const owner = opts.ownerParam ?? 'elevid=10000000001';
  return `<html><head></head><body>${opts.head ?? ''}
  <a href="/lectio/999/SkemaNy.aspx?${owner}&amp;week=512026">Næste</a>
  <table class="s2skema"><tbody>
    <tr class="s2dayHeader"><td></td>${dates.map((d) => `<td>Dag (${d})</td>`).join('')}</tr>
    <tr><td></td>${dates.map(() => '<td class="s2infoHeader"></td>').join('')}</tr>
    <tr>
      <td><div class="s2skemabrikcontainer">
        <div class="s2module-info" style="top:0.636em;">1. modul<br>08:10 - 09:50</div>
        <div class="s2module-info" style="top:7.636em;">2. modul<br>10:00 - 11:40</div>
        <div class="s2module-bg" style="top:7.636em;height:6.364em;"></div>
      </div></td>
      ${dates.map((d) => `<td data-date="${d}"><div class="s2skemabrikcontainer" style="position:relative;height:42em;">${bricks.filter((b) => b.date === d).map((b) => brickHtml(b, owner)).join('')}</div></td>`).join('')}
    </tr>
  </tbody></table></body></html>`;
}

export function docFrom(html: string): Document {
  return parseHTML(html).document as unknown as Document;
}
