import { describe, expect, test } from 'bun:test';
import {
  calibrateTimeScale,
  clearOverlays,
  minutesToEm,
  readGridDays,
  renderCompareLane,
  renderFreeBands,
  renderHiddenChip,
  renderSharedBands,
  renderWorkload,
} from './schedule-grid-overlays';
import { freeGaps } from './schedule-free-time';
import { docFrom, weekHtml } from './schedule-extras.fixture';

const html = weekHtml([
  { date: '2026-12-14', from: '08:10', to: '09:50', topEm: 0.636 },
  { date: '2026-12-14', from: '12:00', to: '13:30', topEm: 15 },
  { date: '2026-12-14', from: '14:00', to: '15:00', cls: 'bl-hold-hidden' },
  { date: '2026-12-14', from: '16:00', to: '17:00', href: '/lectio/999/privat_aftale.aspx?aftaleid=4' },
]);

describe('time scale', () => {
  test('reads module rows from the time column', () => {
    const scale = calibrateTimeScale(docFrom(html))!;
    expect(scale.startMinutes).toBe(490);
    expect(scale.startEm).toBeCloseTo(0.636);
    expect(scale.emPerMin).toBeCloseTo(7 / 110);
    expect(scale.endMinutes).toBe(700); // last module-bg bottom (14em) ≈ 11:40
    expect(minutesToEm(600, scale)).toBeCloseTo(7.636);
  });

  test('null without a usable time column', () => {
    expect(calibrateTimeScale(docFrom('<table class="s2skema"><tr><td></td></tr></table>'))).toBeNull();
  });
});

describe('grid model and overlays', () => {
  test('lessons per day: private appointments skipped, hidden flagged', () => {
    const days = readGridDays(docFrom(html));
    expect(days.map((d) => d.date)).toHaveLength(5);
    const mon = days[0];
    expect(mon.header?.textContent).toContain('2026-12-14');
    expect(mon.lessons.map((l) => [l.start, l.end, !!l.hidden])).toEqual([[490, 590, false], [720, 810, false], [840, 900, true]]);
    expect(freeGaps(mon.lessons)).toEqual([{ start: 590, end: 720 }]);
  });

  test('bands, lane, workload and chips render at em positions and clear again', () => {
    const doc = docFrom(html);
    const scale = calibrateTimeScale(doc)!;
    const [mon] = readGridDays(doc);
    const labels = { label: () => 'Mellemtime', title: () => 'title' };
    renderFreeBands(mon, [{ start: 590, end: 720 }, { start: 720, end: 740 }], scale, labels);
    const bands = mon.container.querySelectorAll<HTMLElement>('.bl-free-band');
    expect(bands).toHaveLength(2);
    expect(parseFloat(bands[0].style.top)).toBeCloseTo(minutesToEm(590, scale), 2);
    expect(parseFloat(bands[0].style.height)).toBeCloseTo(130 * scale.emPerMin, 2);
    expect(bands[1].classList.contains('bl-band-short')).toBe(true);
    expect(bands[0].getAttribute('style')).not.toContain('font-size');

    renderSharedBands(mon, [{ start: 590, end: 720 }], scale, labels);
    const lane = renderCompareLane(mon, [{ start: 490, end: 590, title: '1a Fy', meta: '08:10–09:50', tooltip: 't', cancelled: true }], scale, 'Lane');
    expect(lane.querySelector('.bl-compare-brick.bl-compare-cancelled')?.textContent).toContain('1a Fy');

    renderWorkload(mon, { hours: 4.5, fill: 0.8, label: '4,5 t', title: 'Elevtid' });
    expect(mon.header!.querySelector('.bl-workload.bl-workload-heavy .bl-workload-fill')?.getAttribute('style')).toContain('80%');
    renderWorkload(mon, { hours: 0, fill: 0, label: '', title: '' }); // nothing for an empty day

    let clicks = 0;
    renderHiddenChip(mon, '2 skjulte', 'Vis', () => { clicks++; });
    (mon.header!.querySelector('.bl-hidden-chip') as HTMLButtonElement).click();
    expect(clicks).toBe(1);

    expect(doc.querySelectorAll('.bl-workload')).toHaveLength(1);
    clearOverlays(doc);
    expect(doc.querySelectorAll('.bl-free-band, .bl-shared-band, .bl-compare-lane, .bl-workload, .bl-hidden-chip')).toHaveLength(0);
  });
});
