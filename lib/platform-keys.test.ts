import { afterEach, describe, expect, test } from 'bun:test';
import { altKeyLabel, formatShortcut, isMac, modKeyLabel } from './platform-keys';

const WINDOWS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';

const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

function stubNavigator(value: Record<string, unknown>) {
  Object.defineProperty(globalThis, 'navigator', { value, configurable: true, writable: true });
}

afterEach(() => {
  if (original) Object.defineProperty(globalThis, 'navigator', original);
  else delete (globalThis as { navigator?: unknown }).navigator;
});

describe('isMac', () => {
  test('prefers userAgentData.platform', () => {
    expect(isMac({ userAgentData: { platform: 'macOS' }, platform: 'Win32' })).toBe(true);
    expect(isMac({ userAgentData: { platform: 'Windows' }, platform: 'MacIntel' })).toBe(false);
  });

  test('falls back to navigator.platform, then the user agent', () => {
    expect(isMac({ platform: 'MacIntel' })).toBe(true);
    expect(isMac({ platform: 'Win32' })).toBe(false);
    expect(isMac({ platform: 'Linux x86_64' })).toBe(false);
    expect(isMac({ platform: 'iPad' })).toBe(true);
    expect(isMac({ platform: '', userAgent: MAC_UA })).toBe(true);
    expect(isMac({ platform: '', userAgent: WINDOWS_UA })).toBe(false);
  });

  test('an empty userAgentData platform does not hide navigator.platform', () => {
    expect(isMac({ userAgentData: { platform: '' }, platform: 'MacIntel' })).toBe(true);
  });

  test('no navigator means not Mac', () => {
    expect(isMac(null)).toBe(false);
  });
});

describe('labels with a stubbed global navigator', () => {
  test('Windows shows Ctrl / Alt and "Ctrl K"', () => {
    stubNavigator({ platform: 'Win32', userAgent: WINDOWS_UA, userAgentData: { platform: 'Windows' } });
    expect(modKeyLabel()).toBe('Ctrl');
    expect(altKeyLabel()).toBe('Alt');
    expect(formatShortcut(['mod', 'K'])).toBe('Ctrl K');
    expect(formatShortcut(['mod', 'shift', 'f'])).toBe('Ctrl Shift F');
    expect(formatShortcut(['mod', 'Enter'])).toBe('Ctrl Enter');
  });

  test('Mac shows ⌘ / ⌥ and "⌘K"', () => {
    stubNavigator({ platform: 'MacIntel', userAgent: MAC_UA });
    expect(modKeyLabel()).toBe('⌘');
    expect(altKeyLabel()).toBe('⌥');
    expect(formatShortcut(['mod', 'K'])).toBe('⌘K');
    expect(formatShortcut(['mod', 'k'])).toBe('⌘K');
    expect(formatShortcut(['alt', 'shift', 'P'])).toBe('⌥⇧P');
  });

  test('Linux is treated like Windows', () => {
    stubNavigator({ platform: 'Linux x86_64', userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' });
    expect(formatShortcut(['mod', 'K'])).toBe('Ctrl K');
  });
});
