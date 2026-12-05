import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  ApiError,
  ArtifactDetail,
  ArtifactSummary,
  ProjectSummary,
  StatsResponse,
} from '@artifact-server/shared';
import { openDb, PUBLIC_APP, queryOne, startTestServer, type TestServer } from './helpers.ts';

let t: TestServer;
beforeAll(async () => {
  t = await startTestServer();
});
afterAll(async () => {
  await t.stop();
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const cli = { 'X-Artifact-Client': 'cli' };

async function errorOf(res: Response): Promise<ApiError['error']> {
  return ((await res.json()) as ApiError).error;
}

describe('publish of each kind', () => {
  const cases: [string, Record<string, string | Uint8Array>, string, string][] = [
    ['markdown', { 'plan.md': '# 계획\n' }, 'plan.md', 'text/markdown'],
    ['html', { 'index.html': '<html><body>hi</body></html>', 'css/site.css': 'body{}' }, 'index.html', 'text/html'],
    ['image', { 'a.png': PNG, 'b.png': PNG }, 'a.png', 'image/png'],
    ['pdf', { 'report.pdf': '%PDF-1.4\n' }, 'report.pdf', 'application/pdf'],
    ['apk', { 'app-release.apk': 'not a real apk' }, 'app-release.apk', 'application/vnd.android.package-archive'],
    ['other', { 'data.bin': new Uint8Array([1, 2, 3]) }, 'data.bin', 'application/octet-stream'],
  ];

  for (const [kind, files, entry, mime] of cases) {
    test(kind, async () => {
      const result = await t.publish(files, { slug: `kind-${kind}`, title: `종류 ${kind}`, agent: 'claude', note: '첫 버전' });
      expect(result.created).toBe(true);
      expect(result.artifact.kind).toBe(kind as ArtifactSummary['kind']);
      expect(result.artifact.id).toMatch(/^[abcdefghjkmnpqrstuvwxyz23456789]{8}$/);
      expect(result.artifact.latestVersion).toBe(1);
      expect(result.artifact.unseen).toBe(true);
      expect(result.version.number).toBe(1);
      expect(result.version.entry).toBe(entry);
      expect(result.version.agent).toBe('claude');
      expect(result.version.note).toBe('첫 버전');
      expect(result.version.fileCount).toBe(Object.keys(files).length);
      expect(result.version.apk).toBeNull();
      expect(result.url).toBe(`${PUBLIC_APP}/a/${result.artifact.id}`);

      const detail = (await (await t.api('GET', `/api/artifacts/${result.artifact.id}`)).json()) as ArtifactDetail;
      expect(detail.version).toBe(1);
      expect(detail.files.map((f) => f.path).sort()).toEqual(Object.keys(files).sort());
      expect(detail.files.find((f) => f.path === entry)?.mime).toBe(mime);
      expect(detail.contentBase).toBe(`${t.content}/c/${result.artifact.id}/1/`);

      // The folder moved out of inbox/ into the version folder.
      const versionDir = join(t.dataDir, 'artifacts/demo', `kind-${kind}`, 'v1');
      expect(existsSync(join(versionDir, entry))).toBe(true);
    });
  }

  test('inbox is empty after the publishes', () => {
    expect(readdirSync(t.inboxDir)).toEqual([]);
  });

  test('a publish writes one log line', () => {
    expect(t.logs.some((line) => line.startsWith('publish demo/kind-markdown v1 '))).toBe(true);
  });
});

describe('entry selection', () => {
  let n = 0;
  async function entryOf(files: Record<string, string>, entry?: string): Promise<string> {
    n += 1;
    const result = await t.publish(files, { slug: `entry-${n}`, ...(entry ? { entry } : {}) });
    return result.version.entry;
  }

  test('1. the requested entry wins', async () => {
    expect(await entryOf({ 'index.html': 'a', 'pages/other.html': 'b' }, 'pages/other.html')).toBe('pages/other.html');
  });

  test('2. the only file', async () => {
    expect(await entryOf({ 'deep/only.txt': 'a' })).toBe('deep/only.txt');
  });

  test('3. index.html before README.md', async () => {
    expect(await entryOf({ 'README.md': 'a', 'index.html': 'b', 'a.txt': 'c' })).toBe('index.html');
  });

  test('4. README.md, then the first .md file', async () => {
    expect(await entryOf({ 'README.md': 'a', 'a.md': 'b', 'a.txt': 'c' })).toBe('README.md');
    expect(await entryOf({ 'b.md': 'a', 'a.md': 'b', '0.txt': 'c' })).toBe('a.md');
  });

  test('5. the first file in name order', async () => {
    expect(await entryOf({ 'b.txt': 'a', 'a.txt': 'b', 'assets/0.txt': 'c' })).toBe('a.txt');
  });

  test('a missing entry gives 400 and keeps the inbox folder', async () => {
    const inbox = t.makeInbox({ 'a.md': 'x' });
    const res = await t.api('POST', '/api/artifacts', { inbox, project: 'demo', slug: 'entry-missing', title: 't', entry: 'nope.md' }, cli);
    expect(res.status).toBe(400);
    expect((await errorOf(res)).code).toBe('invalid_request');
    expect(existsSync(join(t.inboxDir, inbox, 'a.md'))).toBe(true);
    expect((await t.api('GET', '/api/artifacts/by-slug/demo/entry-missing')).status).toBe(404);
  });
});

describe('versions and seen', () => {
  test('a second publish makes version 2 and sets unseen', async () => {
    const first = await t.publish({ 'doc.md': 'v1' }, { slug: 'versions', title: '첫 제목', description: '설명' });
    const id = first.artifact.id;
    expect(first.artifact.unseen).toBe(true);

    const seen = (await (await t.api('POST', `/api/artifacts/${id}/seen`)).json()) as ArtifactSummary;
    expect(seen.unseen).toBe(false);

    const second = await t.publish(
      { 'index.html': '<body>v2</body>' },
      { slug: 'versions', title: '둘째 제목', note: '고쳤어요', source: { cwd: '/repo', gitBranch: 'main', originalPath: '/repo/doc' } },
    );
    expect(second.created).toBe(false);
    expect(second.artifact.id).toBe(id);
    expect(second.artifact.latestVersion).toBe(2);
    expect(second.artifact.unseen).toBe(true);
    expect(second.artifact.title).toBe('둘째 제목');
    expect(second.artifact.description).toBe('설명');
    expect(second.artifact.kind).toBe('html');
    expect(second.version.source).toEqual({ cwd: '/repo', gitBranch: 'main', originalPath: '/repo/doc' });
    expect(second.artifact.createdAt).toBe(first.artifact.createdAt);

    const detail = (await (await t.api('GET', `/api/artifacts/${id}`)).json()) as ArtifactDetail;
    expect(detail.versions.map((v) => v.number)).toEqual([2, 1]);
    // Each version reports its own kind. The artifact reports the kind of the latest version.
    expect(detail.versions.map((v) => v.kind)).toEqual(['html', 'markdown']);
    expect(second.version.kind).toBe('html');
    expect(detail.latest.kind).toBe('html');
    expect(detail.version).toBe(2);
    expect(detail.files.map((f) => f.path)).toEqual(['index.html']);

    const old = (await (await t.api('GET', `/api/artifacts/${id}?version=1`)).json()) as ArtifactDetail;
    expect(old.version).toBe(1);
    expect(old.files.map((f) => f.path)).toEqual(['doc.md']);
    expect(old.contentBase).toBe(`${t.content}/c/${id}/1/`);

    expect((await t.api('GET', `/api/artifacts/${id}?version=9`)).status).toBe(404);
    expect(readFileSync(join(t.dataDir, 'artifacts/demo/versions/v1/doc.md'), 'utf8')).toBe('v1');
    expect(readFileSync(join(t.dataDir, 'artifacts/demo/versions/v2/index.html'), 'utf8')).toBe('<body>v2</body>');

    const bySlug = (await (await t.api('GET', '/api/artifacts/by-slug/demo/versions')).json()) as ArtifactDetail;
    expect(bySlug.id).toBe(id);
  });

  test('a stale folder without a version row does not block a publish', async () => {
    mkdirSync(join(t.dataDir, 'artifacts/demo/stale/v1'), { recursive: true });
    writeFileSync(join(t.dataDir, 'artifacts/demo/stale/v1/old.txt'), 'left over');
    const result = await t.publish({ 'new.md': 'new' }, { slug: 'stale' });
    expect(result.version.number).toBe(1);
    expect(readdirSync(join(t.dataDir, 'artifacts/demo/stale/v1'))).toEqual(['new.md']);
  });
});

describe('rejected publishes', () => {
  async function rejected(body: Record<string, unknown>): Promise<ApiError['error']> {
    const res = await t.api('POST', '/api/artifacts', { project: 'demo', slug: 'bad', title: 't', ...body }, cli);
    expect(res.status).toBe(400);
    return errorOf(res);
  }

  test('path separators and dots in inbox', async () => {
    const inbox = t.makeInbox({ 'a.md': 'x' });
    for (const name of [`../inbox/${inbox}`, `${inbox}/`, `x/${inbox}`, '..', '.', '', `..\\${inbox}`, '/etc']) {
      expect((await rejected({ inbox: name })).code).toBe('invalid_request');
    }
    expect((await rejected({ inbox: 'does-not-exist' })).code).toBe('invalid_request');
  });

  test('invalid names', async () => {
    const inbox = t.makeInbox({ 'a.md': 'x' });
    for (const bad of ['Upper', '../x', 'a/b', '', '-start', 'x'.repeat(65)]) {
      expect((await rejected({ inbox, project: bad })).code).toBe('invalid_request');
      expect((await rejected({ inbox, slug: bad })).code).toBe('invalid_request');
    }
    expect((await rejected({ inbox, title: '   ' })).code).toBe('invalid_request');
    expect(existsSync(join(t.inboxDir, inbox, 'a.md'))).toBe(true);
  });

  test('entry outside the folder', async () => {
    const inbox = t.makeInbox({ 'a.md': 'x' });
    for (const entry of ['../a.md', '/etc/passwd', 'x/../../a.md']) {
      expect((await rejected({ inbox, entry })).code).toBe('invalid_request');
    }
  });

  test('empty folder', async () => {
    const inbox = t.makeInbox({});
    expect((await rejected({ inbox })).code).toBe('invalid_request');
    const onlySkipped = t.makeInbox({ '.DS_Store': 'x', '.git/HEAD': 'ref' });
    expect((await rejected({ inbox: onlySkipped })).code).toBe('invalid_request');
  });

  test('symbolic links, at the top and nested', async () => {
    const secret = join(t.root, 'secret.txt');
    writeFileSync(secret, 'secret');
    const top = t.makeInbox({ 'index.html': '<body></body>' });
    symlinkSync(secret, join(t.inboxDir, top, 'link.txt'));
    expect((await rejected({ inbox: top, slug: 'symlink' })).message).toContain('link.txt');

    const nested = t.makeInbox({ 'index.html': '<body></body>', 'sub/a.txt': 'a' });
    symlinkSync(t.root, join(t.inboxDir, nested, 'sub/dir-link'));
    expect((await rejected({ inbox: nested, slug: 'symlink' })).message).toContain('sub/dir-link');

    // Nothing was registered and nothing moved.
    expect((await t.api('GET', '/api/artifacts/by-slug/demo/symlink')).status).toBe(404);
    expect(existsSync(join(t.dataDir, 'artifacts/demo/symlink'))).toBe(false);
    expect(existsSync(join(t.inboxDir, top, 'index.html'))).toBe(true);
  });

  test('an inbox name that is a symbolic link', async () => {
    const outside = join(t.root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'a.md'), 'x');
    symlinkSync(outside, join(t.inboxDir, 'linked'));
    expect((await rejected({ inbox: 'linked' })).code).toBe('invalid_request');
    expect(existsSync(join(outside, 'a.md'))).toBe(true);
  });

  test('body that is not a JSON object', async () => {
    const res = await fetch(`${t.app}/api/artifacts`, { method: 'POST', headers: cli, body: 'not json' });
    expect(res.status).toBe(400);
    expect((await errorOf(res)).code).toBe('invalid_request');
  });
});

describe('failures leave no half state', () => {
  test('a failed rename registers nothing and keeps the inbox folder', async () => {
    await t.publish({ 'a.md': 'v1' }, { slug: 'half-rename' });
    const folder = join(t.dataDir, 'artifacts/demo/half-rename');
    chmodSync(folder, 0o555);
    try {
      const inbox = t.makeInbox({ 'a.md': 'v2' });
      const res = await t.api('POST', '/api/artifacts', { inbox, project: 'demo', slug: 'half-rename', title: 't' }, cli);
      expect(res.status).toBe(500);
      expect((await errorOf(res)).message).toContain('옮기지 못했어요');
      expect(readFileSync(join(t.inboxDir, inbox, 'a.md'), 'utf8')).toBe('v2');
      expect(existsSync(join(folder, 'v2'))).toBe(false);
      const detail = (await (await t.api('GET', '/api/artifacts/by-slug/demo/half-rename')).json()) as ArtifactDetail;
      expect(detail.latestVersion).toBe(1);
      expect(t.logs.some((line) => line.startsWith('error POST /api/artifacts'))).toBe(true);
    } finally {
      chmodSync(folder, 0o755);
    }
  });

  // Changed for the gateway: the Bun test replaced store.addVersion in the same process.
  // Here a trigger in db.sqlite makes the version insert fail with the same message.
  test('a failed registration moves the folder back to inbox', async () => {
    const db = openDb(t.server.dbFile, false);
    db.exec("CREATE TRIGGER fail_version BEFORE INSERT ON version BEGIN SELECT RAISE(ABORT, 'disk is full'); END");
    try {
      const inbox = t.makeInbox({ 'a.md': 'x' });
      const res = await t.api('POST', '/api/artifacts', { inbox, project: 'half', slug: 'register', title: 't' }, cli);
      expect(res.status).toBe(500);
      expect((await errorOf(res)).message).toContain('disk is full');
      expect(readFileSync(join(t.inboxDir, inbox, 'a.md'), 'utf8')).toBe('x');
      expect(existsSync(join(t.dataDir, 'artifacts/half'))).toBe(false);
    } finally {
      db.exec('DROP TRIGGER fail_version');
      db.close();
    }
    expect((await t.api('GET', '/api/artifacts/by-slug/half/register')).status).toBe(404);
  });

  test('publishes of the same slug at the same time get their own versions', async () => {
    const results = await Promise.all(
      [1, 2, 3, 4].map((n) => t.publish({ 'a.apk': `build ${n}` }, { slug: 'same-time', note: `build ${n}` })),
    );
    expect(results.map((r) => r.version.number).sort()).toEqual([1, 2, 3, 4]);
    expect(new Set(results.map((r) => r.artifact.id)).size).toBe(1);
    expect(results.filter((r) => r.created)).toHaveLength(1);
    for (const result of results) {
      const file = join(t.dataDir, 'artifacts/demo/same-time', `v${result.version.number}`, 'a.apk');
      expect(readFileSync(file, 'utf8')).toBe(result.version.note!);
    }
  });
});

describe('skipped files', () => {
  test('.DS_Store and .git are not registered', async () => {
    const result = await t.publish({ 'a.md': 'x', '.DS_Store': 'x', '.git/HEAD': 'ref', 'img/.DS_Store': 'x', 'img/a.png': PNG }, { slug: 'skipped' });
    const detail = (await (await t.api('GET', `/api/artifacts/${result.artifact.id}`)).json()) as ArtifactDetail;
    expect(detail.files.map((f) => f.path)).toEqual(['a.md', 'img/a.png']);
    expect(detail.latest.fileCount).toBe(2);
    expect(detail.latest.totalSize).toBe(1 + PNG.length);
  });
});

describe('lists', () => {
  test('artifacts: newest first, filters, archive', async () => {
    const a = await t.publish({ 'a.md': 'x' }, { project: 'lists', slug: 'alpha', title: '알파 계획' });
    const b = await t.publish({ 'index.html': '<body></body>' }, { project: 'lists', slug: 'beta', title: '베타 시안 100%' });

    const list = async (query: string) =>
      ((await (await t.api('GET', `/api/artifacts?${query}`)).json()) as ArtifactSummary[]).map((x) => x.slug);

    expect(await list('project=lists')).toEqual(['beta', 'alpha']);
    expect(await list('project=lists&kind=html')).toEqual(['beta']);
    expect(await list(`project=lists&q=${encodeURIComponent('알파')}`)).toEqual(['alpha']);
    expect(await list(`project=lists&q=${encodeURIComponent('100%')}`)).toEqual(['beta']);
    expect(await list(`project=lists&q=${encodeURIComponent('%')}`)).toEqual(['beta']);

    // A new version moves an artifact to the top.
    await t.publish({ 'a.md': 'y' }, { project: 'lists', slug: 'alpha', title: '알파 계획' });
    expect(await list('project=lists')).toEqual(['alpha', 'beta']);

    const patched = await t.api('PATCH', `/api/artifacts/${b.artifact.id}`, { archived: true, title: '베타', description: null });
    expect(patched.status).toBe(200);
    const summary = (await patched.json()) as ArtifactSummary;
    expect(summary.archived).toBe(true);
    expect(summary.title).toBe('베타');
    expect(summary.description).toBeNull();
    expect(await list('project=lists')).toEqual(['alpha']);
    expect(await list('project=lists&archived=1')).toEqual(['beta']);
    expect(await list('project=lists&archived=all')).toEqual(['alpha', 'beta']);

    expect((await t.api('GET', '/api/artifacts?archived=maybe')).status).toBe(400);
    expect((await t.api('GET', '/api/artifacts?kind=video')).status).toBe(400);
    expect((await t.api('PATCH', `/api/artifacts/${a.artifact.id}`, {})).status).toBe(400);
    expect((await t.api('PATCH', '/api/artifacts/nope1234', { archived: true })).status).toBe(404);

    const projects = (await (await t.api('GET', '/api/projects')).json()) as ProjectSummary[];
    const lists = projects.find((p) => p.slug === 'lists');
    expect(lists?.artifactCount).toBe(1);
    expect(projects[0]?.slug).toBe('lists');
  });

  test('stats', async () => {
    const stats = (await (await t.api('GET', '/api/stats')).json()) as StatsResponse;
    expect(stats.artifactCount).toBeGreaterThan(5);
    expect(stats.versionCount).toBeGreaterThan(stats.artifactCount);
    expect(stats.totalBytes).toBeGreaterThan(0);
  });
});

describe('delete', () => {
  test('removes rows and the artifact folder', async () => {
    const result = await t.publish({ 'a.md': 'x' }, { project: 'gone', slug: 'doc' });
    const id = result.artifact.id;
    await t.api('POST', `/api/artifacts/${id}/comments`, { body: '댓글' });
    expect(existsSync(join(t.dataDir, 'artifacts/gone/doc/v1/a.md'))).toBe(true);

    const res = await t.api('DELETE', `/api/artifacts/${id}`);
    expect(res.status).toBe(204);
    expect((await t.api('GET', `/api/artifacts/${id}`)).status).toBe(404);
    expect(existsSync(join(t.dataDir, 'artifacts/gone'))).toBe(false);
    expect((await t.api('DELETE', `/api/artifacts/${id}`)).status).toBe(404);
    expect(queryOne(t.server.dbFile, 'SELECT COUNT(*) AS n FROM comment WHERE artifact_id = ?', id)).toEqual({ n: 0 });
    expect(queryOne(t.server.dbFile, 'SELECT COUNT(*) AS n FROM file WHERE artifact_id = ?', id)).toEqual({ n: 0 });

    // The same names start again at version 1 with a new id.
    const again = await t.publish({ 'a.md': 'x' }, { project: 'gone', slug: 'doc' });
    expect(again.created).toBe(true);
    expect(again.version.number).toBe(1);
    expect(again.artifact.id).not.toBe(id);
  });
});
