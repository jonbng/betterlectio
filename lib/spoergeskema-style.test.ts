import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The Spørgeskema restyle is CSS-only and must never change how Lectio's own
 * form behaves (answers are submitted by Lectio's postback, never by us).
 * Guard: every rule for the questionnaire / "Vent venligst" dialog is scoped
 * to html.il-spoergeskema-page and nothing in it hides or disables controls.
 */
const css = readFileSync(join(import.meta.dir, '..', 'styles', 'globals.css'), 'utf8');

function spoergeskemaBlock(): string {
  const start = css.indexOf('Spørgeskema (html.il-spoergeskema-page');
  expect(start).toBeGreaterThan(-1);
  const end = css.indexOf('@media (prefers-reduced-motion: reduce)', start);
  expect(end).toBeGreaterThan(start);
  // Drop the tail of the section's header comment.
  const block = css.slice(start, end);
  return block.slice(block.indexOf('*/') + 2);
}

function selectors(block: string): string[] {
  return [...block.matchAll(/([^{}]+)\{/g)]
    .map((m) => m[1].replace(/\/\*[\s\S]*?\*\//g, '').trim())
    .filter((sel) => sel.length > 0);
}

describe('Spørgeskema restyle', () => {
  test('every rule is scoped to the spørgeskema page class', () => {
    const sels = selectors(spoergeskemaBlock());
    expect(sels.length).toBeGreaterThan(10);
    for (const sel of sels) {
      for (const part of sel.split(/,(?![^(]*\))/)) {
        expect(part.trim().startsWith('html.il-spoergeskema-page')).toBe(true);
      }
    }
  });

  test('never hides or disables Lectio form controls', () => {
    const block = spoergeskemaBlock();
    expect(block).not.toMatch(/display:\s*none/);
    expect(block).not.toMatch(/visibility:\s*hidden/);
    expect(block).not.toMatch(/pointer-events:\s*none/);
    expect(block).not.toMatch(/(^|[\s;{])content:/);
  });

  test('restyles the answer form and the submit progress box', () => {
    const block = spoergeskemaBlock();
    for (const needle of [
      '.ls-questionnaire-question',
      '.ls-questionnaire-answer-option:has(input:checked)',
      '.ls-questionnaire-answer-text',
      '.ui-dialog',
      '.ui-progressbar',
    ]) {
      expect(block).toContain(needle);
    }
    expect(css).toContain('@keyframes il-spoergeskema-progress');
  });

  test('uses the native density scale like other un-rebuilt pages', () => {
    expect(css).toContain('.il-aktivitet-native-page, .il-spoergeskema-page) #il-original-content {');
  });
});
