import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import type { ArtifactSummary } from '@artifact-server/shared';
import { PUBLIC_CONTENT, rawRequest, startTestServer, type TestServer } from './helpers.ts';

let t: TestServer;
const INDEX = '<!doctype html><title>web app</title>';

beforeAll(async () => {
  t = await startTestServer();
});
afterAll(async () => {
  await t.stop();
});

const open = (path: string, headers: Record<string, string> = {}) => fetch(`${t.app}${path}`, { redirect: 'manual', headers });

async function unseen(id: string): Promise<boolean> {
  return ((await (await t.api('GET', `/api/artifacts/${id}`)).json()) as ArtifactSummary).unseen;
}

describe('/a/:id', () => {
  test('kind html: 302 to the entry on the content origin, and the artifact is seen', async () => {
    const result = await t.publish({ 'pages/시작 화면.html': '<body></body>', 'a.css': '' }, { slug: 'page-html', entry: 'pages/시작 화면.html' });
    const id = result.artifact.id;
    expect(await unseen(id)).toBe(true);

    const res = await open(`/a/${id}`);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`${t.content}/c/${id}/1/pages/${encodeURIComponent('시작 화면.html')}`);
    expect(await unseen(id)).toBe(false);

    // The redirect target works.
    const page = await fetch(res.headers.get('location')!);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('data-path="pages/시작 화면.html"');
  });

  test('a Tailscale request is sent to the public content origin', async () => {
    const result = await t.publish({ 'index.html': '<body></body>' }, { slug: 'page-remote' });
    const res = await open(`/a/${result.artifact.id}`, {
      Host: `${t.server.config.publicHost}:8443`,
      'x-forwarded-for': '100.64.0.7',
      'tailscale-user-login': 'user@example.com',
    });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`${PUBLIC_CONTENT}/c/${result.artifact.id}/1/index.html`);
  });

  test('?info=1 serves the web app and does not mark the artifact as seen', async () => {
    const result = await t.publish({ 'index.html': '<body></body>' }, { slug: 'page-info' });
    const res = await open(`/a/${result.artifact.id}?info=1`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(INDEX);
    expect(await unseen(result.artifact.id)).toBe(true);
  });

  test('/a/:id/v/:n goes to that version', async () => {
    const first = await t.publish({ 'index.html': '<body>1</body>' }, { slug: 'page-versions' });
    const id = first.artifact.id;
    await t.publish({ 'index.html': '<body>2</body>' }, { slug: 'page-versions' });

    const old = await open(`/a/${id}/v/1`);
    expect(old.status).toBe(302);
    expect(old.headers.get('location')).toBe(`${t.content}/c/${id}/1/index.html`);
    // Opening an old version does not clear the mark of the newer one.
    expect(await unseen(id)).toBe(true);

    const latest = await open(`/a/${id}`);
    expect(latest.headers.get('location')).toBe(`${t.content}/c/${id}/2/index.html`);
    expect(await unseen(id)).toBe(false);

    for (const path of [`/a/${id}/v/9`, `/a/${id}/v/x`, `/a/${id}/v/2?info=1`]) {
      const res = await open(path);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(INDEX);
    }
  });

  test('other kinds and unknown ids serve the web app', async () => {
    const result = await t.publish({ 'a.md': '# a' }, { slug: 'page-md' });
    for (const path of [`/a/${result.artifact.id}`, `/a/${result.artifact.id}/v/1`, '/a/zzzzzzzz', '/a/zzzzzzzz/v/1']) {
      const res = await open(path);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(await res.text()).toBe(INDEX);
    }
    expect(await unseen(result.artifact.id)).toBe(true);
  });
});

describe('web app files', () => {
  test('index.html for the feed, the panel, and unknown routes', async () => {
    for (const path of ['/', '/embed/comments?artifact=abc&version=1&path=index.html', '/some/route', '/index.html']) {
      const res = await open(path);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(INDEX);
      expect(res.headers.get('cache-control')).toBe('no-cache');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    }
  });

  test('only the comment panel may be framed by the content origin', async () => {
    const feed = await open('/');
    expect(feed.headers.get('content-security-policy')).toBe("frame-ancestors 'self'");
    const panel = await open('/embed/comments?artifact=abc');
    expect(panel.headers.get('content-security-policy')).toBe(`frame-ancestors 'self' ${t.content}`);
    // Another route under /embed/ shows a screen with links into the app. It must not sit in a frame.
    for (const path of ['/embed/other', '/embed/', '/embed', '/embed/comments/x', '/embed/..%2f']) {
      const res = await rawRequest(t.app, `GET ${path} HTTP/1.1`);
      expect(res.status).toBe(200);
      expect(res.headers['content-security-policy']).toBe("frame-ancestors 'self'");
    }
  });

  test('static files with ETag', async () => {
    const res = await open('/assets/app-abc123.js');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(res.headers.get('cache-control')).toContain('immutable');
    expect(await res.text()).toBe('console.log("app")');
    const again = await open('/assets/app-abc123.js', { 'If-None-Match': res.headers.get('etag')! });
    expect(again.status).toBe(304);
    expect((await open('/assets/missing.js')).status).toBe(404);
  });

  test('paths outside web/dist fall back to index.html', async () => {
    for (const line of ['/../toolbar.js', '/%2e%2e/toolbar.js', '/..%2ftoolbar.js', '/assets/..%2f..%2ftoolbar.js']) {
      const res = await rawRequest(t.app, `GET ${line} HTTP/1.1`);
      expect(res.body).not.toContain('toolbar');
    }
  });

  test('other methods get 405', async () => {
    const res = await fetch(`${t.app}/`, { method: 'POST', headers: { 'X-Artifact-Client': 'web' } });
    expect(res.status).toBe(405);
  });

  test('a missing build gives a short message, not a crash', async () => {
    const other = await startTestServer();
    try {
      rmSync(other.server.config.webDist, { recursive: true });
      for (const path of ['/', '/a/zzzzzzzz', '/embed/comments']) {
        const res = await fetch(`${other.app}${path}`);
        expect(res.status).toBe(503);
        expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
        expect(await res.text()).toContain('bun run build');
      }
      expect((await fetch(`${other.app}/api/stats`)).status).toBe(200);
    } finally {
      await other.stop();
    }
  });
});
