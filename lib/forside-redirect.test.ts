import { describe, expect, test } from 'bun:test';
import { forsideRedirectUrl } from './forside-redirect';

describe('forsideRedirectUrl', () => {
  test('bare default.aspx goes to the forside', () => {
    expect(forsideRedirectUrl('https://www.lectio.dk/lectio/94/default.aspx'))
      .toBe('https://www.lectio.dk/lectio/94/forside.aspx');
    expect(forsideRedirectUrl('https://www.lectio.dk/lectio/681/Default.aspx'))
      .toBe('https://www.lectio.dk/lectio/681/forside.aspx');
  });

  test('keeps a hash', () => {
    expect(forsideRedirectUrl('https://www.lectio.dk/lectio/94/default.aspx#top'))
      .toBe('https://www.lectio.dk/lectio/94/forside.aspx#top');
  });

  test('query-bearing default.aspx pages stay (Hovedmenu, Kontakt, Hjælp …)', () => {
    expect(forsideRedirectUrl('https://www.lectio.dk/lectio/94/default.aspx?menu=hovedmenu')).toBeNull();
    expect(forsideRedirectUrl('https://www.lectio.dk/lectio/94/default.aspx?menu=kontakt')).toBeNull();
    expect(forsideRedirectUrl('https://www.lectio.dk/lectio/94/default.aspx?prevurl=forside.aspx')).toBeNull();
    expect(forsideRedirectUrl('https://www.lectio.dk/lectio/94/default.aspx?')).toBeNull();
  });

  test('other pages are never touched', () => {
    expect(forsideRedirectUrl('https://www.lectio.dk/lectio/94/forside.aspx')).toBeNull();
    expect(forsideRedirectUrl('https://www.lectio.dk/lectio/94/help/mainhelp.aspx')).toBeNull();
    expect(forsideRedirectUrl('https://www.lectio.dk/lectio/94/sub/default.aspx')).toBeNull();
    expect(forsideRedirectUrl('not a url')).toBeNull();
  });
});
