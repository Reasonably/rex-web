import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PUBLIC_APP, PUBLIC_HOST, rawRequest, startTestServer, type TestServer } from './helpers.ts';

let t: TestServer;
let id: string;
let base: string;
const TITLE = '시안 "A" <b>&</b> \'따옴표\'';
const PAGE = '<!doctype html><html><head><title>t</title></head><body><h1>안녕</h1></body></html>';
const BYTES = new Uint8Array(1000).map((_, i) => i % 251);

beforeAll(async () => {
  t = await startTestServer();
  const result = await t.publish(
    {
      'index.html': PAGE,
      'pages/detail.htm': '<p>no body tag</p>',
      'pages/index.html': '<body>pages index</body>',
      'data.bin': BYTES,
      'notes.md': '# 메모\n',
      'img/사진 1.png': new Uint8Array([1, 2, 3]),
      'img/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
      'build/app.apk': 'apk bytes',
      'doc.pdf': '%PDF-1.4',
      'media/a.mp4': 'mp4',
      'media/a.webm': 'webm',
      'data.json': '{}',
      'mod.wasm': 'wasm',
      'fonts/a.woff2': 'font',
      'fonts/a.ttf': 'font',
      'js/app.js': 'let a = 1;',
      'css/site.css': 'body{}',
      'empty.txt': '',
      'noext': 'plain',
      'img/50% off.png': new Uint8Array([5, 0]),
    },
    { slug: 'content', title: TITLE },
  );
  id = result.artifact.id;
  base = `${t.content}/c/${id}/1`;
});
afterAll(async () => {
  await t.stop();
});

describe('files', () => {
  test('GET sends the bytes and the fixed headers', async () => {
    const res = await fetch(`${base}/data.bin`);
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(BYTES);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(res.headers.get('content-length')).toBe('1000');
    expect(res.headers.get('access-control-allow-origin')).toBe(t.app);
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('accept-ranges')).toBe('bytes');
    expect(res.headers.get('etag')).toMatch(/^"[^"]+"$/);
    expect(res.headers.get('content-disposition')).toBe('inline');
  });

  test('MIME types', async () => {
    const expected: Record<string, string> = {
      'notes.md': 'text/markdown; charset=utf-8',
      'img/logo.svg': 'image/svg+xml; charset=utf-8',
      'build/app.apk': 'application/vnd.android.package-archive',
      'doc.pdf': 'application/pdf',
      'media/a.mp4': 'video/mp4',
      'media/a.webm': 'video/webm',
      'data.json': 'application/json; charset=utf-8',
      'mod.wasm': 'application/wasm',
      'fonts/a.woff2': 'font/woff2',
      'fonts/a.ttf': 'font/ttf',
      'js/app.js': 'text/javascript; charset=utf-8',
      'css/site.css': 'text/css; charset=utf-8',
      'index.html': 'text/html; charset=utf-8',
      'pages/detail.htm': 'text/html; charset=utf-8',
      noext: 'application/octet-stream',
    };
    for (const [path, type] of Object.entries(expected)) {
      const res = await fetch(`${base}/${path}`, { method: 'HEAD' });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe(type);
    }
  });

  test('HEAD has the headers and no body', async () => {
    const res = await fetch(`${base}/data.bin`, { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-length')).toBe('1000');
    expect(res.headers.get('etag')).not.toBeNull();
    expect((await res.arrayBuffer()).byteLength).toBe(0);
  });

  test('a file name with spaces and Korean letters', async () => {
    const res = await fetch(`${base}/img/${encodeURIComponent('사진 1.png')}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    // The same name in decomposed Unicode form finds the file too.
    const nfd = await fetch(`${base}/img/${encodeURIComponent('사진 1.png'.normalize('NFD'))}`);
    expect(nfd.status).toBe(200);
  });

  test('a file name with a percent sign, linked with and without encoding', async () => {
    // A browser sends <img src="img/50% off.png"> with the "%" as written.
    for (const path of ['img/50%25%20off.png', 'img/50%%20off.png']) {
      const res = await rawRequest(t.content, `GET /c/${id}/1/${path} HTTP/1.1`);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('image/png');
      expect(res.headers['content-length']).toBe('2');
    }
    for (const path of ['img/50%2%20off.png', '%zz', '%E0%A4%A']) {
      expect((await rawRequest(t.content, `GET /c/${id}/1/${path} HTTP/1.1`)).status).toBe(404);
    }
  });

  test('latest follows the newest version', async () => {
    const other = await t.publish({ 'a.txt': 'one' }, { slug: 'content-latest' });
    const url = `${t.content}/c/${other.artifact.id}`;
    const first = await fetch(`${url}/latest/a.txt`);
    expect(await first.text()).toBe('one');
    await t.publish({ 'a.txt': 'two' }, { slug: 'content-latest' });
    const second = await fetch(`${url}/latest/a.txt`, { headers: { 'If-None-Match': first.headers.get('etag')! } });
    expect(second.status).toBe(200);
    expect(await second.text()).toBe('two');
    expect(await (await fetch(`${url}/1/a.txt`)).text()).toBe('one');
  });

  test('missing things give 404', async () => {
    for (const url of [
      `${base}/nope.txt`,
      `${t.content}/c/${id}/9/index.html`,
      `${t.content}/c/${id}/x/index.html`,
      `${t.content}/c/zzzzzzzz/1/index.html`,
      `${t.content}/c/${id}`,
      `${t.content}/`,
      `${t.content}/api/config`,
    ]) {
      const res = await fetch(url);
      expect(res.status).toBe(404);
    }
    expect((await fetch(`${base}/data.bin`, { method: 'POST' })).status).toBe(405);
  });
});

describe('range', () => {
  const range = (value: string, headers: Record<string, string> = {}) =>
    fetch(`${base}/data.bin`, { headers: { Range: value, ...headers } });

  test('a closed range', async () => {
    const res = await range('bytes=10-19');
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 10-19/1000');
    expect(res.headers.get('content-length')).toBe('10');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(BYTES.slice(10, 20));
  });

  test('an open range and a suffix range', async () => {
    const open = await range('bytes=990-');
    expect(open.status).toBe(206);
    expect(open.headers.get('content-range')).toBe('bytes 990-999/1000');
    expect(new Uint8Array(await open.arrayBuffer())).toEqual(BYTES.slice(990));

    const suffix = await range('bytes=-5');
    expect(suffix.status).toBe(206);
    expect(suffix.headers.get('content-range')).toBe('bytes 995-999/1000');
    expect(new Uint8Array(await suffix.arrayBuffer())).toEqual(BYTES.slice(995));

    const clipped = await range('bytes=500-99999');
    expect(clipped.status).toBe(206);
    expect(clipped.headers.get('content-range')).toBe('bytes 500-999/1000');
    expect((await clipped.arrayBuffer()).byteLength).toBe(500);
  });

  test('a range past the end gives 416', async () => {
    const res = await range('bytes=1000-');
    expect(res.status).toBe(416);
    expect(res.headers.get('content-range')).toBe('bytes */1000');
  });

  test('multiple ranges and other units get the whole file', async () => {
    for (const value of ['bytes=0-1,5-6', 'items=0-1', 'bytes=5-2']) {
      const res = await range(value);
      expect(res.status).toBe(200);
      expect((await res.arrayBuffer()).byteLength).toBe(1000);
    }
  });

  test('HEAD with a range', async () => {
    const res = await fetch(`${base}/data.bin`, { method: 'HEAD', headers: { Range: 'bytes=0-99' } });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-length')).toBe('100');
  });

  test('If-Range with another ETag gets the whole file', async () => {
    const etag = (await fetch(`${base}/data.bin`, { method: 'HEAD' })).headers.get('etag')!;
    expect((await range('bytes=0-9', { 'If-Range': etag })).status).toBe(206);
    expect((await range('bytes=0-9', { 'If-Range': '"other"' })).status).toBe(200);
  });
});

describe('etag', () => {
  test('If-None-Match gives 304 without a body', async () => {
    const first = await fetch(`${base}/data.bin`);
    const etag = first.headers.get('etag')!;
    for (const value of [etag, `W/${etag}`, `"x", ${etag}`, '*']) {
      const res = await fetch(`${base}/data.bin`, { headers: { 'If-None-Match': value } });
      expect(res.status).toBe(304);
      expect(res.headers.get('etag')).toBe(etag);
      expect(res.headers.get('cache-control')).toBe('no-cache');
      expect(res.headers.get('access-control-allow-origin')).toBe(t.app);
      expect((await res.arrayBuffer()).byteLength).toBe(0);
    }
    const other = await fetch(`${base}/data.bin`, { headers: { 'If-None-Match': '"nope"' } });
    expect(other.status).toBe(200);
  });

  test('different files have different ETags', async () => {
    const a = (await fetch(`${base}/data.json`, { method: 'HEAD' })).headers.get('etag');
    const b = (await fetch(`${base}/mod.wasm`, { method: 'HEAD' })).headers.get('etag');
    expect(a).not.toBe(b);
  });
});

describe('download', () => {
  test('?download=1 adds Content-Disposition with the file name', async () => {
    const res = await fetch(`${base}/img/${encodeURIComponent('사진 1.png')}?download=1`);
    expect(res.headers.get('content-disposition')).toBe(
      `attachment; filename="__ 1.png"; filename*=UTF-8''${encodeURIComponent('사진 1.png')}`,
    );
    const plain = await fetch(`${base}/doc.pdf?download=1`);
    expect(plain.headers.get('content-disposition')).toBe(`attachment; filename="doc.pdf"; filename*=UTF-8''doc.pdf`);
  });

  test('a downloaded page is the file as published, without the toolbar tag', async () => {
    const res = await fetch(`${base}/index.html?download=1`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename="index.html"; filename*=UTF-8''index.html`);
    expect(await res.text()).toBe(PAGE);
  });

  test('an apk always downloads', async () => {
    const res = await fetch(`${base}/build/app.apk`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/vnd.android.package-archive');
    expect(res.headers.get('content-disposition')).toStartWith('attachment; filename="app.apk"');
    expect(await res.text()).toBe('apk bytes');
  });
});

describe('redirects to the entry', () => {
  test('an empty path and a path that ends with a slash', async () => {
    for (const [path, target] of [
      ['', `/c/${id}/1/index.html`],
      ['/', `/c/${id}/1/index.html`],
      ['/?raw=1', `/c/${id}/1/index.html?raw=1`],
      ['/pages/', `/c/${id}/1/pages/index.html`],
      ['/pages', `/c/${id}/1/pages/`],
      ['/img/', `/c/${id}/1/index.html`],
    ] as const) {
      const res = await fetch(`${base}${path}`, { redirect: 'manual' });
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe(target);
    }
    const latest = await fetch(`${t.content}/c/${id}/latest/`, { redirect: 'manual' });
    expect(latest.headers.get('location')).toBe(`/c/${id}/latest/index.html`);
    const followed = await fetch(`${base}/`);
    expect(followed.status).toBe(200);
    expect(await followed.text()).toContain('<h1>안녕</h1>');
  });
});

describe('html injection', () => {
  const expectedTag = (appOrigin: string, path: string) =>
    `<script src="/__toolbar.js" defer data-app-origin="${appOrigin}" data-artifact-id="${id}" data-version="1" ` +
    `data-latest-version="1" data-path="${path}" ` +
    'data-title="시안 &quot;A&quot; &lt;b&gt;&amp;&lt;/b&gt; &#39;따옴표&#39;"></script>';

  test('the tag sits just before </body>', async () => {
    const res = await fetch(`${base}/index.html`);
    const text = await res.text();
    const tag = expectedTag(t.app, 'index.html');
    expect(text).toBe(PAGE.replace('</body>', `${tag}\n</body>`));
    expect(res.headers.get('content-length')).toBe(String(new TextEncoder().encode(text).length));
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
  });

  test('a page without </body> gets the tag at the end', async () => {
    const text = await (await fetch(`${base}/pages/detail.htm`)).text();
    expect(text).toBe(`<p>no body tag</p>\n${expectedTag(t.app, 'pages/detail.htm')}\n`);
  });

  test('a Tailscale request gets the public app origin', async () => {
    const res = await fetch(`${base}/index.html`, {
      headers: { Host: `${PUBLIC_HOST}:8444`, 'x-forwarded-for': '100.64.0.7', 'tailscale-user-login': 'user@example.com' },
    });
    expect(await res.text()).toContain(expectedTag(PUBLIC_APP, 'index.html'));
  });

  test('?raw=1 sends the file as published, with ranges', async () => {
    const res = await fetch(`${base}/index.html?raw=1`);
    expect(await res.text()).toBe(PAGE);
    const part = await fetch(`${base}/index.html?raw=1`, { headers: { Range: 'bytes=0-8' } });
    expect(part.status).toBe(206);
    expect(await part.text()).toBe('<!doctype');
  });

  test('a range request on an injected page gets the whole document with 200', async () => {
    const res = await fetch(`${base}/index.html`, { headers: { Range: 'bytes=0-8' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-range')).toBeNull();
    expect(await res.text()).toContain('data-artifact-id');
  });

  test('ETag of an injected page: 304, and a new one after a new version', async () => {
    const first = await fetch(`${base}/index.html`);
    const etag = first.headers.get('etag')!;
    expect((await fetch(`${base}/index.html`, { headers: { 'If-None-Match': etag } })).status).toBe(304);
    const head = await fetch(`${base}/index.html`, { method: 'HEAD' });
    expect(head.headers.get('etag')).toBe(etag);
    expect((await head.arrayBuffer()).byteLength).toBe(0);

    // data-latest-version changes, so the cached page must not be used again.
    await t.publish({ 'index.html': PAGE }, { slug: 'content', title: TITLE });
    const res = await fetch(`${base}/index.html`, { headers: { 'If-None-Match': etag } });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('data-version="1" data-latest-version="2"');
  });

  test('other text files are not changed', async () => {
    expect(await (await fetch(`${base}/notes.md`)).text()).toBe('# 메모\n');
    expect(await (await fetch(`${base}/img/logo.svg`)).text()).not.toContain('__toolbar');
  });
  // Dropped for the gateway: 'injectToolbar keeps bytes that are not UTF-8 and uses the last </BODY >'
  // called a function of the Bun server. The cargo test content::tests::injects_before_the_last_body_close checks the same bytes.
});

describe('toolbar script', () => {
  test('GET /__toolbar.js', async () => {
    const res = await fetch(`${t.content}/__toolbar.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(await res.text()).toBe('/* toolbar */');
    const again = await fetch(`${t.content}/__toolbar.js`, { headers: { 'If-None-Match': res.headers.get('etag')! } });
    expect(again.status).toBe(304);
  });

  test('a missing script gives 404', async () => {
    const other = await startTestServer();
    try {
      rmSync(other.server.config.toolbarFile);
      expect((await fetch(`${other.content}/__toolbar.js`)).status).toBe(404);
    } finally {
      await other.stop();
    }
  });
});

describe('preflight', () => {
  test('OPTIONS allows Range from any origin', async () => {
    const res = await fetch(`${base}/doc.pdf`, {
      method: 'OPTIONS',
      headers: { Origin: t.app, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'range' },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(t.app);
    expect(res.headers.get('access-control-allow-headers')).toContain('Range');
  });
});

describe('unsafe paths', () => {
  test('dot segments and encoded separators never leave the version folder', async () => {
    writeFileSync(join(t.dataDir, 'artifacts/demo/content/secret.txt'), 'secret');
    const lines = [
      `/c/${id}/1/../secret.txt`,
      `/c/${id}/1/../../../../db.sqlite`,
      `/c/${id}/1/%2e%2e/secret.txt`,
      `/c/${id}/1/..%2fsecret.txt`,
      `/c/${id}/1/%2e%2e%2f%2e%2e%2f%2e%2e%2f%2e%2e%2fdb.sqlite`,
      `/c/${id}/1/pages/..%2f..%2fsecret.txt`,
      `/c/${id}/1/pages/%2e%2e/%2e%2e/secret.txt`,
      `/c/${id}/1/..%5csecret.txt`,
      `/c/${id}/1//etc/passwd`,
      `/c/${id}/1/%2fetc%2fpasswd`,
      `/c/${id}/1/index.html%00.png`,
      `/c/${id}/1/%zz`,
      `/c/${id}/1/./.././secret.txt`,
    ];
    for (const line of lines) {
      const res = await rawRequest(t.content, `GET ${line} HTTP/1.1`);
      expect([400, 404]).toContain(res.status);
      expect(res.body).not.toContain('secret');
      expect(res.body).not.toContain('SQLite');
    }
  });

  test('a symbolic link put into a version folder is not served', async () => {
    const versionDir = join(t.dataDir, 'artifacts/demo/content/v1');
    writeFileSync(join(t.root, 'outside.txt'), 'outside');
    // Replace a registered file with a link, and link a registered folder away.
    rmSync(join(versionDir, 'noext'));
    symlinkSync(join(t.root, 'outside.txt'), join(versionDir, 'noext'));
    expect((await fetch(`${base}/noext`)).status).toBe(404);

    rmSync(join(versionDir, 'css'), { recursive: true });
    writeFileSync(join(t.root, 'site.css'), 'outside');
    symlinkSync(t.root, join(versionDir, 'css'));
    const res = await fetch(`${base}/css/site.css`);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('outside');
  });

  test('a file that is not registered is not served', async () => {
    writeFileSync(join(t.dataDir, 'artifacts/demo/content/v1/added-later.txt'), 'later');
    expect((await fetch(`${base}/added-later.txt`)).status).toBe(404);
  });
});

describe('content origin CORS', () => {
  test('allows only the app origin, also for a request with another Origin through the public host', async () => {
    const t = await startTestServer();
    try {
      const published = await t.publish({ 'a.md': '# a' });
      const path = `/c/${published.artifact.id}/1/a.md`;
      const local = await fetch(`${t.content}${path}`, { headers: { Origin: 'https://evil.example' } });
      expect(local.headers.get('access-control-allow-origin')).toBe(t.app);
      const dev = await fetch(`${t.content}${path}`, { headers: { Origin: 'http://127.0.0.1:5173' } });
      expect(dev.headers.get('access-control-allow-origin')).toBe('http://127.0.0.1:5173');
    } finally {
      await t.stop();
    }
  });
});
