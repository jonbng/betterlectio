import { describe, expect, test } from 'bun:test';
import { FEEDBACK_MAX_IMAGES, attachFeedbackImages, type FeedbackAttachDeps, type FeedbackImageUpload } from './feedback';

const image = (n: number, mimeType = 'image/jpeg'): FeedbackImageUpload => ({
  base64: `data-${n}`,
  mimeType,
  byteSize: 1000 + n,
  width: 100,
  height: 50,
});

function fakeDeps(failUploadFor: string[] = [], failRpcFor: string[] = []) {
  const uploads: Array<{ path: string; dataBase64: string; contentType: string }> = [];
  const rows: Array<Record<string, unknown>> = [];
  let id = 0;
  const deps: FeedbackAttachDeps = {
    newId: () => `id${++id}`,
    upload: (async (opts: { path: string; dataBase64: string; contentType: string }) => {
      uploads.push(opts);
      return failUploadFor.includes(opts.dataBase64) ? { ok: false, error: 'upload failed' } : { ok: true };
    }) as unknown as FeedbackAttachDeps['upload'],
    rpc: (async (fn: string, args: Record<string, unknown>) => {
      expect(fn).toBe('register_feedback_attachment');
      rows.push(args);
      const data = uploads.find((u) => u.path === args.p_storage_path)?.dataBase64 ?? '';
      return failRpcFor.includes(data) ? { ok: false, error: 'Too many attachments' } : { ok: true, data: `row-${rows.length}` };
    }) as unknown as FeedbackAttachDeps['rpc'],
  };
  return { deps, uploads, rows };
}

const target = { schoolId: 94, studentId: '111', feedbackId: 'f-1' };

describe('attachFeedbackImages', () => {
  test('three images become three attachment rows on the same ticket, in order', async () => {
    const { deps, uploads, rows } = fakeDeps();
    const result = await attachFeedbackImages(target, [image(1), image(2, 'image/png'), image(3, 'image/webp')], deps);
    expect(result).toEqual({ attachedCount: 3, failedCount: 0, firstError: undefined });
    expect(uploads.map((u) => u.path)).toEqual(['94/111/f-1/id1.jpg', '94/111/f-1/id2.png', '94/111/f-1/id3.webp']);
    expect(rows.map((r) => [r.p_feedback_id, r.p_kind, r.p_storage_path, r.p_mime_type, r.p_byte_size])).toEqual([
      ['f-1', 'screenshot', '94/111/f-1/id1.jpg', 'image/jpeg', 1001],
      ['f-1', 'screenshot', '94/111/f-1/id2.png', 'image/png', 1002],
      ['f-1', 'screenshot', '94/111/f-1/id3.webp', 'image/webp', 1003],
    ]);
  });

  test('never more than the limit', async () => {
    const { deps, rows } = fakeDeps();
    const result = await attachFeedbackImages(target, [image(1), image(2), image(3), image(4), image(5)], deps);
    expect(FEEDBACK_MAX_IMAGES).toBe(3);
    expect(result.attachedCount).toBe(3);
    expect(rows).toHaveLength(3);
  });

  test('one failed image keeps the others and reports the first error', async () => {
    const { deps, rows } = fakeDeps(['data-2'], ['data-3']);
    const result = await attachFeedbackImages(target, [image(1), image(2), image(3)], deps);
    expect(result).toEqual({ attachedCount: 1, failedCount: 2, firstError: 'upload failed' });
    // The image whose upload failed is never registered.
    expect(rows.map((r) => r.p_storage_path)).toEqual(['94/111/f-1/id1.jpg', '94/111/f-1/id3.jpg']);
  });

  test('image/jpg is normalised and empty images are skipped', async () => {
    const { deps, uploads } = fakeDeps();
    const result = await attachFeedbackImages(target, [{ ...image(1), mimeType: 'image/jpg' }, { ...image(2), base64: '' }], deps);
    expect(result.attachedCount).toBe(1);
    expect(uploads[0].contentType).toBe('image/jpeg');
  });
});
