import { describe, expect, test } from 'bun:test';
import { DOMParser as LinkedomDOMParser } from 'linkedom';

// sanitizeHtml and the embed scanner use the page's DOMParser.
Object.defineProperty(globalThis, 'DOMParser', {
  configurable: true,
  writable: true,
  value: LinkedomDOMParser,
});

const {
  MAX_EMBEDS_PER_BLOCK,
  MAX_VIEWER_BYTES,
  classifyEmbedUrl,
  declaredLength,
  extractEmbedsFromHtml,
  extractEmbedsFromText,
  fileExtension,
  isTooLargeForViewer,
  mimeTypeForExtension,
  parseYouTubeId,
  retypeBlob,
  splitTextLinks,
  viewerKindForExtension,
  visibleEmbeds,
} = await import('./inline-embeds');

const ORIGIN = 'https://www.lectio.dk';

describe('YouTube links', () => {
  test('recognises the usual URL shapes', () => {
    const id = 'dQw4w9WgXcQ';
    for (const url of [
      `https://www.youtube.com/watch?v=${id}`,
      `https://youtube.com/watch?v=${id}&list=PL123&index=2`,
      `https://m.youtube.com/watch?v=${id}`,
      `https://youtu.be/${id}`,
      `https://youtu.be/${id}?si=abc`,
      `https://www.youtube.com/shorts/${id}`,
      `https://www.youtube.com/embed/${id}`,
      `https://www.youtube.com/live/${id}`,
      `https://www.youtube-nocookie.com/embed/${id}`,
      `http://www.youtube.com/watch?v=${id}`,
    ]) {
      expect(parseYouTubeId(url)).toBe(id);
    }
  });

  test('rejects channels, playlists, search, bad ids and look-alike hosts', () => {
    for (const url of [
      'https://www.youtube.com/@somechannel',
      'https://www.youtube.com/playlist?list=PL123',
      'https://www.youtube.com/results?search_query=x',
      'https://www.youtube.com/watch?v=short',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ"><script>',
      'https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ',
      'https://notyoutube.com/watch?v=dQw4w9WgXcQ',
      'javascript:alert(1)//youtu.be/dQw4w9WgXcQ',
    ]) {
      expect(parseYouTubeId(url)).toBeNull();
    }
  });

  test('builds a canonical watch link and a thumbnail, keeping the start time', () => {
    const embed = classifyEmbedUrl('https://youtu.be/dQw4w9WgXcQ?t=1m30s', 'Fotosyntese forklaret', ORIGIN);
    expect(embed).toEqual({
      kind: 'youtube',
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90s',
      videoId: 'dQw4w9WgXcQ',
      title: 'Fotosyntese forklaret',
      thumbnailUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
    });
  });

  test('a bare URL as link text is not used as the title', () => {
    const embed = classifyEmbedUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', ORIGIN);
    expect(embed?.title).toBe('');
  });
});

describe('image and file links', () => {
  test('direct image links on other hosts render inline', () => {
    for (const ext of ['png', 'jpg', 'jpeg', 'gif', 'webp', 'PNG']) {
      const embed = classifyEmbedUrl(`https://upload.example.org/a/b/diagram.${ext}?w=800`, 'Diagram', ORIGIN);
      expect(embed?.kind).toBe('image');
      expect(embed?.title).toBe('Diagram');
    }
    expect(classifyEmbedUrl('https://upload.example.org/doc.svg', '', ORIGIN)).toBeNull();
    expect(classifyEmbedUrl('https://upload.example.org/page.html', '', ORIGIN)).toBeNull();
    expect(classifyEmbedUrl('https://upload.example.org/diagram.png', '', ORIGIN)?.title).toBe('diagram.png');
  });

  test('Lectio attachments become viewer files typed from the file name', () => {
    const pdf = classifyEmbedUrl('/lectio/94//lc/84446472228/res/84446472229/Opg%2040-43%20pH.pdf', 'Opg 40-43 pH.pdf', ORIGIN);
    expect(pdf).toMatchObject({ kind: 'lectio-file', viewer: 'pdf', ext: 'pdf', fileName: 'Opg 40-43 pH.pdf' });
    expect(pdf?.url).toBe('https://www.lectio.dk/lectio/94//lc/84446472228/res/84446472229/Opg%2040-43%20pH.pdf');

    const png = classifyEmbedUrl('https://www.lectio.dk/lectio/94//lc/1/res/2/Opg%20B.png', '', ORIGIN);
    expect(png).toMatchObject({ kind: 'lectio-file', viewer: 'image', ext: 'png' });

    // dokumenthent has no file name in the URL: the link text supplies it.
    const doc = classifyEmbedUrl('/lectio/94/dokumenthent.aspx?documentid=77', 'Noter.pdf', ORIGIN);
    expect(doc).toMatchObject({ kind: 'lectio-file', viewer: 'pdf', fileName: 'Noter.pdf' });
  });

  test('other Lectio pages and unknown file types stay plain links', () => {
    expect(classifyEmbedUrl('/lectio/94/aktivitet/aktivitetforside2.aspx?absid=1', 'Lektion', ORIGIN)).toBeNull();
    expect(classifyEmbedUrl('/lectio/94//lc/1/res/2/opgave.docx', 'opgave.docx', ORIGIN)).toBeNull();
    expect(classifyEmbedUrl('/lectio/94/billeder/logo.png', '', ORIGIN)).toBeNull();
  });

  test('unsafe schemes never produce an embed', () => {
    for (const href of [
      'javascript:alert(1)',
      ' java\tscript:alert(1)//x.png',
      'data:image/png;base64,AAAA',
      'vbscript:msgbox(1)',
      'file:///etc/passwd.png',
    ]) {
      expect(classifyEmbedUrl(href, '', ORIGIN)).toBeNull();
    }
  });
});

describe('extractEmbedsFromHtml', () => {
  test('finds previews in document order, deduped, after sanitizing', () => {
    const html = `
      <p>Se videoen <a href="https://youtu.be/dQw4w9WgXcQ">her</a> og igen
      <a href="https://www.youtube.com/watch?v=dQw4w9WgXcQ">her</a>.</p>
      <p><a href="https://upload.example.org/kort.webp" onclick="steal()">Kort</a></p>
      <p><a href="javascript:alert(1)">x.png</a></p>
      <svg><a href="https://youtu.be/aaaaaaaaaaa">svg</a></svg>
      <p><a href="https://example.org/artikel">Artikel</a></p>`;
    const embeds = extractEmbedsFromHtml(html, ORIGIN);
    expect(embeds.map((e) => e.kind)).toEqual(['youtube', 'image']);
    expect(embeds[0].title).toBe('her');
    expect(embeds[1].url).toBe('https://upload.example.org/kort.webp');
  });

  test('caps the number of previews per block', () => {
    const html = Array.from({ length: 12 }, (_, i) => `<a href="https://img.example.org/${i}.png">${i}</a>`).join(' ');
    expect(extractEmbedsFromHtml(html, ORIGIN)).toHaveLength(MAX_EMBEDS_PER_BLOCK);
  });

  test('returns nothing for text without links', () => {
    expect(extractEmbedsFromHtml('<p>Læs side 12-19</p>', ORIGIN)).toEqual([]);
    expect(extractEmbedsFromHtml('', ORIGIN)).toEqual([]);
  });

  test('visibleEmbeds drops Lectio files (they open from their own link)', () => {
    const embeds = extractEmbedsFromHtml(
      '<a href="/lectio/94//lc/1/res/2/a.pdf">a.pdf</a><a href="https://youtu.be/dQw4w9WgXcQ">v</a>',
      ORIGIN,
    );
    expect(embeds.map((e) => e.kind)).toEqual(['lectio-file', 'youtube']);
    expect(visibleEmbeds(embeds).map((e) => e.kind)).toEqual(['youtube']);
  });
});

describe('plain-text notes', () => {
  test('splits URLs into link segments and keeps trailing punctuation as text', () => {
    expect(splitTextLinks('Se https://youtu.be/dQw4w9WgXcQ. Og (https://example.org/a_(b)) tak!')).toEqual([
      { text: 'Se ' },
      { text: 'https://youtu.be/dQw4w9WgXcQ', href: 'https://youtu.be/dQw4w9WgXcQ' },
      { text: '. Og (' },
      { text: 'https://example.org/a_(b)', href: 'https://example.org/a_(b)' },
      { text: ') tak!' },
    ]);
  });

  test('plain text stays one segment', () => {
    expect(splitTextLinks('PB censor')).toEqual([{ text: 'PB censor' }]);
    expect(splitTextLinks('')).toEqual([]);
  });

  test('finds previews in a note', () => {
    const embeds = extractEmbedsFromText('Husk at se https://youtu.be/dQw4w9WgXcQ og https://img.example.org/a.jpg', ORIGIN);
    expect(embeds.map((e) => e.kind)).toEqual(['youtube', 'image']);
  });
});

describe('file viewer helpers', () => {
  test('extension and viewer kind', () => {
    expect(fileExtension('/lectio/94//lc/1/res/2/Opg%2040.PDF')).toBe('pdf');
    expect(fileExtension('Noter.final.jpeg')).toBe('jpeg');
    expect(fileExtension('/no/extension')).toBe('');
    expect(fileExtension('/x/y.png?download=1#top')).toBe('png');
    expect(viewerKindForExtension('pdf')).toBe('pdf');
    expect(viewerKindForExtension('.JPG')).toBe('image');
    expect(viewerKindForExtension('docx')).toBeNull();
    expect(viewerKindForExtension('svg')).toBeNull();
  });

  test('retypes octet-stream blobs from the extension', async () => {
    const raw = new Blob(['%PDF-1.4'], { type: 'application/octet-stream' });
    const typed = retypeBlob(raw, 'pdf');
    expect(typed.type).toBe('application/pdf');
    expect(await typed.text()).toBe('%PDF-1.4');
    expect(retypeBlob(raw, 'docx')).toBe(raw);
    expect(mimeTypeForExtension('JPG')).toBe('image/jpeg');
    expect(mimeTypeForExtension('exe')).toBe('application/octet-stream');
  });

  test('size cap at 20 MB', () => {
    expect(MAX_VIEWER_BYTES).toBe(20 * 1024 * 1024);
    expect(isTooLargeForViewer(MAX_VIEWER_BYTES)).toBe(false);
    expect(isTooLargeForViewer(MAX_VIEWER_BYTES + 1)).toBe(true);
    expect(isTooLargeForViewer(null)).toBe(false);
    expect(declaredLength(new Headers({ 'content-length': '1234' }))).toBe(1234);
    expect(declaredLength(new Headers({ 'content-length': 'abc' }))).toBeNull();
    expect(declaredLength(new Headers())).toBeNull();
  });
});
