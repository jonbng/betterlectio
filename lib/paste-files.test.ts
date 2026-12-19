import { describe, expect, test } from 'bun:test';
import { pastedFilesToAttach, type ClipboardLike } from './paste-files';

function clip(files: File[], data: Record<string, string>): ClipboardLike {
  return { files, getData: (type: string) => data[type] ?? '' };
}
const png = () => new File([new Uint8Array([137, 80, 78, 71])], 'image.png', { type: 'image/png' });

describe('pastedFilesToAttach', () => {
  test('a screenshot (file, no text) is a file paste', () => {
    const file = png();
    expect(pastedFilesToAttach(clip([file], {}))).toEqual([file]);
  });

  test('a paste with a file AND plain text pastes the text (Excel/OneNote picture is ignored)', () => {
    expect(pastedFilesToAttach(clip([png()], { 'text/plain': 'Afleveres fredag\nside 12-14' }))).toBeNull();
  });

  test('a paste with a file AND html text pastes the html', () => {
    const html = '<html><head><style>p{}</style></head><body><!--StartFragment--><p>Noter fra timen</p><!--EndFragment--></body></html>';
    expect(pastedFilesToAttach(clip([png()], { 'text/html': html }))).toBeNull();
  });

  test('an image copied from a web page (html with only <img>) is still a file paste', () => {
    const file = png();
    expect(pastedFilesToAttach(clip([file], { 'text/html': '<meta charset="utf-8"><img src="https://example.org/a.png">' }))).toEqual([file]);
  });

  test('whitespace-only text does not count as text', () => {
    const file = png();
    expect(pastedFilesToAttach(clip([file], { 'text/plain': ' \n ', 'text/html': '<p>&nbsp;</p>' }))).toEqual([file]);
  });

  test('no files: plain paste', () => {
    expect(pastedFilesToAttach(clip([], { 'text/plain': 'hej' }))).toBeNull();
    expect(pastedFilesToAttach(null)).toBeNull();
  });
});
