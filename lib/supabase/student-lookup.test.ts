import { describe, expect, test } from 'bun:test';
import {
  canUseSupabaseIdentity,
  getPreferredStudentDisplayName,
  getStudentNameAliases,
  isLectioNameWithheld,
} from './student-lookup';

// Synthetic people only.
const anna = { name: 'Annie B', lectio_first_name: 'Anna Marie', lectio_last_name: 'Berg' };

describe('isLectioNameWithheld', () => {
  test('placeholders and empty values are withheld', () => {
    for (const value of ['', '   ', null, undefined, 'Navnebeskyttet', 'navne beskyttet elev', 'Ukendt', 'Elev', '???', '1x']) {
      expect(isLectioNameWithheld(value)).toBe(value === '1x' ? false : true);
    }
  });

  test('real names are not withheld', () => {
    expect(isLectioNameWithheld('Anna Berg')).toBe(false);
    expect(isLectioNameWithheld('Berg, Anna (1x)')).toBe(false);
  });
});

describe('canUseSupabaseIdentity', () => {
  test('Lectio shows the real first name: Supabase identity allowed', () => {
    expect(canUseSupabaseIdentity(anna, 'Anna Berg')).toBe(true);
    expect(canUseSupabaseIdentity(anna, 'Berg, Anna 1x')).toBe(true);
  });

  test('Lectio withholds or shows someone else: never fill in', () => {
    expect(canUseSupabaseIdentity(anna, 'Navnebeskyttet')).toBe(false);
    expect(canUseSupabaseIdentity(anna, '')).toBe(false);
    expect(canUseSupabaseIdentity(anna, 'Elev 1x')).toBe(false);
    expect(canUseSupabaseIdentity(null, 'Anna Berg')).toBe(false);
  });

  test('unknown scraped name falls back to the placeholder check', () => {
    expect(canUseSupabaseIdentity({ lectio_first_name: null }, 'Anna Berg')).toBe(true);
    expect(canUseSupabaseIdentity({ lectio_first_name: null }, 'Navnebeskyttet')).toBe(false);
  });
});

describe('display name and aliases', () => {
  test('nickname shown when Lectio shows the student', () => {
    expect(getPreferredStudentDisplayName(anna, 'Anna Berg')).toBe('Annie B');
    expect(getStudentNameAliases(anna, 'Anna Berg')).toContain('Annie B');
  });

  test('name-protected student keeps the Lectio rendering, no aliases leak', () => {
    expect(getPreferredStudentDisplayName(anna, 'Navnebeskyttet')).toBe('Navnebeskyttet');
    expect(getStudentNameAliases(anna, 'Navnebeskyttet')).toEqual(['Navnebeskyttet']);
    expect(getStudentNameAliases(anna, '')).toEqual([]);
  });
});
