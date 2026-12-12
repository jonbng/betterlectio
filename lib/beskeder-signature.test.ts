import { describe, expect, test } from 'bun:test';
import { isStudentOnlyRecipientList } from './beskeder-thread-parser';

describe('isStudentOnlyRecipientList', () => {
  test('student-only direct messages get the signature', () => {
    expect(isStudentOnlyRecipientList(['S123'])).toBe(true);
    expect(isStudentOnlyRecipientList(['S123', 'S456'])).toBe(true);
  });

  test('any teacher, hold, group, class or unknown recipient disables it', () => {
    expect(isStudentOnlyRecipientList(['S123', 'T42'])).toBe(false);
    expect(isStudentOnlyRecipientList(['HE99'])).toBe(false);
    expect(isStudentOnlyRecipientList(['S123', 'H7'])).toBe(false);
    expect(isStudentOnlyRecipientList(['S123', 'G5'])).toBe(false);
    expect(isStudentOnlyRecipientList(['SC12'])).toBe(false);
    expect(isStudentOnlyRecipientList(['S123', null])).toBe(false);
    expect(isStudentOnlyRecipientList([])).toBe(false);
  });
});
