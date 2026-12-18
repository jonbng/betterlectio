// test-corpus/VERSION says which lectio-corpus commit the vendored copy came
// from and carries a content hash of the copy (see sync-test-corpus.sh). The
// hash is recomputed here, so a hand-edited fixture or golden (or a partial
// sync) fails until the corpus is re-synced with the script.
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, relative, sep } from 'path';

const vendored = join(import.meta.dir, '../../test-corpus');
const script = join(import.meta.dir, 'sync-test-corpus.sh');

function files(dir: string, root = dir): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path, root);
    const rel = relative(root, path).split(sep).join('/');
    return rel === 'VERSION' ? [] : [rel];
  });
}

/** Same algorithm as sync-test-corpus.sh: sha256 of the sorted `sha256sum` listing. */
function corpusContentHash(dir: string): string {
  const paths = files(dir).sort((a, b) => (Buffer.from(a) < Buffer.from(b) ? -1 : Buffer.from(a) > Buffer.from(b) ? 1 : 0));
  const listing = paths
    .map((p) => `${createHash('sha256').update(readFileSync(join(dir, p))).digest('hex')}  ${p}\n`)
    .join('');
  return createHash('sha256').update(listing).digest('hex');
}

function parseVersion(text: string): Record<string, string> {
  return Object.fromEntries(
    text.trim().split('\n').map((line) => {
      const i = line.indexOf('=');
      return [line.slice(0, i), line.slice(i + 1)];
    }),
  );
}

describe('test-corpus/VERSION', () => {
  test('the vendored copy is stamped with a corpus commit and its content hash', () => {
    const version = parseVersion(readFileSync(join(vendored, 'VERSION'), 'utf8'));
    expect(Object.keys(version).sort()).toEqual(['commit', 'dirty', 'sha256']);
    expect(version.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(version.dirty).toBe('false');
    expect(version.sha256).toBe(corpusContentHash(vendored));
  });
});

const hasTools = ['bash', 'git'].every((cmd) => spawnSync(cmd, ['--version']).status === 0);

describe.if(hasTools)('sync-test-corpus.sh', () => {
  function makeCorpus(): string {
    const dir = mkdtempSync(join(tmpdir(), 'bl-corpus-src-'));
    mkdirSync(join(dir, 'fixtures/forside'), { recursive: true });
    mkdirSync(join(dir, 'goldens/forside'), { recursive: true });
    writeFileSync(join(dir, 'fixtures/forside/1-real.html'), '<html>æøå</html>\r\n');
    writeFileSync(join(dir, 'goldens/forside/1-real.json'), '{"model":{}}\n');
    writeFileSync(join(dir, 'manifest.json'), '{"entries":[{"fixture":"fixtures/forside/1-real.html"}]}\n');
    writeFileSync(join(dir, 'SCHEMA.md'), '# schema\n');
    writeFileSync(join(dir, 'README.md'), '# readme\n');
    writeFileSync(join(dir, 'sources.json'), '{"private":true}\n'); // never vendored
    return dir;
  }

  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
    return r.stdout.trim();
  };

  const sync = (src: string, dest: string) => {
    const r = spawnSync('bash', [script, src, dest], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
    return parseVersion(readFileSync(join(dest, 'VERSION'), 'utf8'));
  };

  test('stamps commit, clean state and a hash that matches the copied files', () => {
    const src = makeCorpus();
    const dest = join(mkdtempSync(join(tmpdir(), 'bl-corpus-dest-')), 'test-corpus');
    try {
      git(src, 'init', '-q');
      git(src, 'add', '-A');
      git(src, 'commit', '-qm', 'corpus');
      const head = git(src, 'rev-parse', 'HEAD');
      const version = sync(src, dest);
      expect(version).toEqual({ commit: head, dirty: 'false', sha256: corpusContentHash(dest) });
      // Only the corpus files are vendored (no sources.json, no .git).
      expect(files(dest).sort()).toEqual(['README.md', 'SCHEMA.md', 'fixtures/forside/1-real.html', 'goldens/forside/1-real.json', 'manifest.json']);
      // Bytes are copied exactly (CRLF kept).
      expect(readFileSync(join(dest, 'fixtures/forside/1-real.html'), 'utf8')).toBe('<html>æøå</html>\r\n');

      // An uncommitted fixture edit: dirty, and a different hash.
      writeFileSync(join(src, 'fixtures/forside/1-real.html'), '<html>changed</html>\n');
      const dirty = sync(src, dest);
      expect(dirty.commit).toBe(head);
      expect(dirty.dirty).toBe('true');
      expect(dirty.sha256).not.toBe(version.sha256);
      expect(dirty.sha256).toBe(corpusContentHash(dest));
    } finally {
      rmSync(src, { recursive: true, force: true });
      rmSync(join(dest, '..'), { recursive: true, force: true });
    }
  });

  test('outside a git checkout the commit is "unknown"', () => {
    const src = makeCorpus();
    const dest = join(mkdtempSync(join(tmpdir(), 'bl-corpus-dest-')), 'test-corpus');
    try {
      const version = sync(src, dest);
      expect(version.commit).toBe('unknown');
      expect(version.dirty).toBe('false');
      expect(version.sha256).toBe(corpusContentHash(dest));
    } finally {
      rmSync(src, { recursive: true, force: true });
      rmSync(join(dest, '..'), { recursive: true, force: true });
    }
  });

  test('refuses a source without manifest.json and leaves the destination alone', () => {
    const src = mkdtempSync(join(tmpdir(), 'bl-corpus-empty-'));
    try {
      const r = spawnSync('bash', [script, src, join(src, 'out')], { encoding: 'utf8' });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain('no manifest.json');
    } finally {
      rmSync(src, { recursive: true, force: true });
    }
  });
});
