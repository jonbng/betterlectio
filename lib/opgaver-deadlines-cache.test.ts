import { describe, expect, test } from 'bun:test';
import { parseHTML } from 'linkedom';
import { isOpgaverElevDocument } from './opgaver-deadlines-cache';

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
