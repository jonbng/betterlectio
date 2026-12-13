import { describe, expect, test } from 'bun:test';
import { parseHTML } from 'linkedom';
import { DEADLINE_BRICK_EM, layoutDeadlines, readLessonSpans } from './deadline-layout';

// Synthetic SkemaNy day column in the live shape: Lectio positions lesson
// bricks with inline em `top`/`height`. Holds, rooms and ids are invented.
const COLUMN = `
<td data-date="2026-12-14"><div class=" s2skemabrikcontainer lec-context-menu-instance" style="position:relative;width:14.909em;height:53.455em; ">
<a href='/lectio/9/aktivitet/aktivitetforside2.aspx?absid=1' class='s2skemabrik s2bgbox s2normal s2brik' style='position:absolute; top:0.64em; left:0.55em;height:6.36em;width:13.82em;word-wrap:break-word;' data-tooltip='x'>
<div class='s2skemabrikInnerContainer'><div class="s2skemabrikcontent"><span data-lectioContextCard='HE1'>1x AB</span> • 12<span>Emnetitel</span></div></div></a>
<a href='/lectio/9/aktivitet/aktivitetforside2.aspx?absid=2' class='s2skemabrik s2bgbox s2normal s2brik' style='position:absolute; top:8.27em; left:0.55em;height:6.36em;width:13.82em;' data-tooltip='y'>
<div class='s2skemabrikInnerContainer'><div class="s2skemabrikcontent"><span>1x CD</span></div></div></a>
<a class='il-deadline-brick' style='top:3em'>old deadline</a>
</div></td>`;

function container() {
  const { document } = parseHTML(`<table><tr>${COLUMN}</tr></table>`);
  return document.querySelector('.s2skemabrikcontainer')!;
}

describe('readLessonSpans', () => {
  test('reads lesson brick spans from inline em styles, ignoring deadline bricks', () => {
    const spans = readLessonSpans(container());
    expect(spans).toHaveLength(2);
    expect(spans[0].top).toBeCloseTo(0.64);
    expect(spans[0].bottom).toBeCloseTo(7.0);
    expect(spans[1].top).toBeCloseTo(8.27);
  });
});

describe('layoutDeadlines (dbac44c2)', () => {
  const lessons = readLessonSpans(container());
  const H = 53.455;

  test('deadline during a lesson becomes a marker, centred on its time', () => {
    const [p] = layoutDeadlines([{ key: 'a', topEm: 3 }], lessons, H);
    expect(p.mode).toBe('marker');
    expect(p.topEm).toBeCloseTo(3 - DEADLINE_BRICK_EM / 2);
    expect(p.slot).toBe(0);
  });

  test('deadline in free space stays a full brick at its time', () => {
    const [p] = layoutDeadlines([{ key: 'a', topEm: 20 }], lessons, H);
    expect(p).toEqual({ key: 'a', topEm: 20, mode: 'full', slot: 0 });
  });

  test('a brick clamped to the column top over the first lesson is a marker', () => {
    // 0em .. 1.6em overlaps the first lesson (0.64em ..).
    const [p] = layoutDeadlines([{ key: 'a', topEm: 0 }], lessons, H);
    expect(p.mode).toBe('marker');
    expect(p.topEm).toBe(0);
  });

  test('a brick in the gap that would reach into the next lesson is a marker', () => {
    // Gap 7.0 .. 8.27 is shorter than a brick.
    const [p] = layoutDeadlines([{ key: 'a', topEm: 7.1 }], lessons, H);
    expect(p.mode).toBe('marker');
  });

  test('two deadlines at the same free time stack instead of covering each other', () => {
    const [a, b] = layoutDeadlines([{ key: 'a', topEm: 30 }, { key: 'b', topEm: 30 }], lessons, H);
    expect(a.mode).toBe('full');
    expect(b.mode).toBe('full');
    expect(b.topEm).toBeGreaterThanOrEqual(a.topEm + DEADLINE_BRICK_EM);
  });

  test('two markers at the same time sit side by side', () => {
    const [a, b] = layoutDeadlines([{ key: 'a', topEm: 3 }, { key: 'b', topEm: 3.2 }], lessons, H);
    expect([a.mode, b.mode]).toEqual(['marker', 'marker']);
    expect(new Set([a.slot, b.slot])).toEqual(new Set([0, 1]));
  });

  test('a stacked brick that would run into a lesson falls back to a marker', () => {
    // 16em is free and the nudged slot below it (17.75 .. 19.35) too; a third
    // brick (19.5 ..) would run into the lesson at 21em and is too far from its time.
    const withLesson = [...lessons, { top: 21, bottom: 25 }];
    const out = layoutDeadlines(
      [{ key: 'a', topEm: 16 }, { key: 'b', topEm: 16 }, { key: 'c', topEm: 16 }],
      withLesson,
      H,
    );
    expect(out.map((p) => p.mode)).toEqual(['full', 'full', 'marker']);
  });

  test('output order matches input order', () => {
    const out = layoutDeadlines([{ key: 'late', topEm: 40 }, { key: 'early', topEm: 20 }], lessons, H);
    expect(out.map((p) => p.key)).toEqual(['late', 'early']);
  });
});
