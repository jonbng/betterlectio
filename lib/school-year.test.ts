import { describe, expect, test } from 'bun:test';
import { parseHTML } from 'linkedom';
import {
  currentSchoolYear,
  isOtherSchoolYearSelected,
  isOtherSchoolYearSelectedInHtml,
  readSchoolYear,
  readSchoolYearFromHtml,
  schoolYearForDate,
  schoolYearLabel,
  schoolYearStatus,
} from './school-year';

// Synthetic markup mirroring Lectio's header select (structure only).
function yearSelect(selected: number, options: number[], disabled = false): string {
  const attrs = disabled ? ' disabled="disabled" class="aspNetDisabled yearselect"' : ' class="yearselect"';
  const opts = options
    .map((y) => `<option${y === selected ? ' selected="selected"' : ''} value="${y}">${schoolYearLabel(y)}</option>`)
    .join('\n');
  return `<select name="s$m$ChooseTerm$term" onchange="x()" id="s_m_ChooseTerm_term"${attrs}>\n${opts}\n</select>`;
}
const page = (body: string) => `<html><body><div class="ls-master-header">${body}</div></body></html>`;
const doc = (html: string) => parseHTML(html).document as unknown as Document;

const DEC_2026 = new Date(2026, 11, 12);

describe('school year detection', () => {
  test('reads selected year and options from DOM and raw HTML alike', () => {
    const html = page(yearSelect(2025, [2026, 2025]));
    const expected = { selected: 2025, options: [2026, 2025], disabled: false };
    expect(readSchoolYear(doc(html))).toEqual(expected);
    expect(readSchoolYearFromHtml(html)).toEqual(expected);
  });

  test('no menu → null → unknown (never pauses)', () => {
    expect(readSchoolYear(doc(page('<p>x</p>')))).toBeNull();
    expect(readSchoolYearFromHtml(page('<p>x</p>'))).toBeNull();
    expect(schoolYearStatus(null, DEC_2026)).toEqual({ kind: 'unknown' });
  });

  test('current year selected → current', () => {
    const html = page(yearSelect(2026, [2026, 2025]));
    expect(isOtherSchoolYearSelected(doc(html), DEC_2026)).toBe(false);
    expect(schoolYearStatus(readSchoolYear(doc(html)), DEC_2026)).toEqual({ kind: 'current', selected: 2026 });
  });

  test('previous year selected → other', () => {
    const html = page(yearSelect(2025, [2026, 2025, 2024]));
    expect(isOtherSchoolYearSelected(doc(html), DEC_2026)).toBe(true);
    expect(isOtherSchoolYearSelectedInHtml(html, DEC_2026)).toBe(true);
    expect(schoolYearStatus(readSchoolYear(doc(html)), DEC_2026)).toEqual({ kind: 'other', selected: 2025, current: 2026 });
  });

  test("Lectio's disabled single-year menu (forside, beskeder) carries no signal", () => {
    const html = page(yearSelect(2025, [2025], true));
    expect(isOtherSchoolYearSelected(doc(html), DEC_2026)).toBe(false);
    expect(isOtherSchoolYearSelectedInHtml(html, DEC_2026)).toBe(false);
  });

  test('school year flips in August', () => {
    expect(schoolYearForDate(new Date(2026, 6, 31))).toBe(2025);
    expect(schoolYearForDate(new Date(2026, 7, 1))).toBe(2026);
    expect(schoolYearForDate(new Date(2027, 0, 5))).toBe(2026);
  });

  test('summer rollover: next year not offered yet → newest offered year counts', () => {
    const aug = new Date(2027, 7, 3); // expected 2027, Lectio still on 2026
    expect(currentSchoolYear({ options: [2026, 2025] }, aug)).toBe(2026);
    expect(isOtherSchoolYearSelected(doc(page(yearSelect(2026, [2026, 2025]))), aug)).toBe(false);
    expect(isOtherSchoolYearSelected(doc(page(yearSelect(2025, [2026, 2025]))), aug)).toBe(true);
  });

  test('next year offered early (June) is not "current"', () => {
    const june = new Date(2027, 5, 10); // expected 2026
    expect(isOtherSchoolYearSelected(doc(page(yearSelect(2026, [2027, 2026]))), june)).toBe(false);
    expect(isOtherSchoolYearSelected(doc(page(yearSelect(2027, [2027, 2026]))), june)).toBe(true);
  });

  test('label', () => {
    expect(schoolYearLabel(2025)).toBe('2025/26');
    expect(schoolYearLabel(2099)).toBe('2099/00');
  });
});
