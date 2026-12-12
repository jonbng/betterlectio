import { describe, expect, test } from 'bun:test';
import { parseHTML } from 'linkedom';
import { isLectioFiltered, isOpgaverElevDocument, mergeOpgaverLists } from './opgaver-deadlines-cache';

const doc = (body: string) => parseHTML(`<html><body>${body}</body></html>`).document as unknown as Document;

describe('isOpgaverElevDocument', () => {
  test('accepts the assignments page, even with no assignments', () => {
    expect(isOpgaverElevDocument(doc(`
      <form id="aspnetForm" action="OpgaverElev.aspx">
        <input type="checkbox" id="s_m_Content_Content_CurrentExerciseFilterCB" />
      </form>`))).toBe(true);
  });

  test('rejects the Lectio login page', () => {
    expect(isOpgaverElevDocument(doc(`
      <form id="aspnetForm" action="login.aspx?ReturnUrl=x">
        <input type="password" name="password" />
      </form>`))).toBe(false);
  });

  test('rejects unrelated/error pages', () => {
    expect(isOpgaverElevDocument(doc('<p>Der opstod en ukendt fejl</p>'))).toBe(false);
  });
});

describe('mergeOpgaverLists / partial saves', () => {
  const e = (id: string, status = 'venter') => ({
    url: `ElevAflevering.aspx?exerciseid=${id}`,
    title: `T${id}`,
    hold: 'h',
    status,
  });

  test('fresh rows win; rows only in the fuller previous list are kept', () => {
    const merged = mergeOpgaverLists([e('1', 'afleveret'), e('2')], [e('1', 'mangler'), e('9', 'afleveret')]);
    expect(merged.map((r) => `${r.url.split('=')[1]}:${r.status}`)).toEqual(['1:afleveret', '2:venter', '9:afleveret']);
  });

  test('no previous list → fresh list', () => {
    expect(mergeOpgaverLists([e('1')], null)).toHaveLength(1);
  });

  test('isLectioFiltered reads the checked attribute of either filter', () => {
    expect(isLectioFiltered(doc('<input type="checkbox" id="s_m_Content_Content_CurrentExerciseFilterCB" checked="checked" />'))).toBe(true);
    expect(isLectioFiltered(doc('<input type="checkbox" id="s_m_Content_Content_ShowThisTermOnlyCB" checked />'))).toBe(true);
    expect(isLectioFiltered(doc('<input type="checkbox" id="s_m_Content_Content_CurrentExerciseFilterCB" />'))).toBe(false);
  });
});
