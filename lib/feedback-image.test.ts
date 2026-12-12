import { describe, expect, test } from 'bun:test';
import { FEEDBACK_IMAGE_MAX_BYTES, fitWithin, needsReencode } from './feedback-image';

describe('needsReencode', () => {
  test('small bucket-compatible images pass through', () => {
    expect(needsReencode('image/png', 200_000)).toBe(false);
    expect(needsReencode('image/jpg', 200_000)).toBe(false);
    expect(needsReencode('image/webp', FEEDBACK_IMAGE_MAX_BYTES)).toBe(false);
  });
  test('large or unsupported images are re-encoded', () => {
    expect(needsReencode('image/png', FEEDBACK_IMAGE_MAX_BYTES + 1)).toBe(true);
    expect(needsReencode('image/heic', 100)).toBe(true);
    expect(needsReencode('image/gif', 100)).toBe(true);
    expect(needsReencode('', 100)).toBe(true);
  });
});

describe('fitWithin', () => {
  test('keeps aspect ratio and only shrinks', () => {
    expect(fitWithin(4000, 3000, 2000)).toEqual({ width: 2000, height: 1500 });
    expect(fitWithin(800, 600, 2000)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(1000, 4000, 2000)).toEqual({ width: 500, height: 2000 });
  });
});
