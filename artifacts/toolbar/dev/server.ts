// Dev harness for toolbar/toolbar.js. It is not part of the product.
// It serves the sample pages on a content port and a mock comment panel on an app port.
// Run: bun toolbar/dev/server.ts

import { join, normalize, extname } from 'node:path';

const APP_PORT = Number(process.env.TOOLBAR_DEV_APP_PORT ?? 8860);
const CONTENT_PORT = Number(process.env.TOOLBAR_DEV_CONTENT_PORT ?? 8861);
const HOST = '127.0.0.1';
const LATEST_VERSION = 2;
const DEV_DIR = import.meta.dir;
const SAMPLE_DIR = join(DEV_DIR, 'sample');
const TOOLBAR_FILE = join(DEV_DIR, '..', 'toolbar.js');

const TITLES: Record<string, string> = { demo: '온보딩 시안 A' };

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

// ---------- Mock data, in memory ----------

interface MockThread {
  id: number;
  artifactId: string;
  version: number;
  body: string;
  status: 'open' | 'resolved';
  anchor: Record<string, unknown> | null;
}

let threads: MockThread[] = [];
let nextId = 1;
let readyDelay = 0;

function numbered(artifactId: string) {
  return threads
    .filter((t) => t.artifactId === artifactId)
    .sort((a, b) => a.id - b.id)
    .map((t, i) => ({ ...t, number: i + 1 }));
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function escapeAttr(value: string) {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function origin(req: Request, port: number) {
  const hostname = new URL(req.url).hostname;
  return `http://${hostname}:${port}`;
}

// ---------- Content origin ----------

function injectToolbar(html: string, req: Request, id: string, version: number, path: string) {
  const tag =
    `<script src="/__toolbar.js" defer\n` +
    `  data-app-origin="${escapeAttr(origin(req, APP_PORT))}"\n` +
    `  data-artifact-id="${escapeAttr(id)}"\n` +
    `  data-version="${version}"\n` +
    `  data-latest-version="${LATEST_VERSION}"\n` +
    `  data-path="${escapeAttr(path)}"\n` +
    `  data-title="${escapeAttr(TITLES[id] ?? id)}"></script>`;
  const at = html.toLowerCase().lastIndexOf('</body>');
  if (at === -1) return html + tag;
  return html.slice(0, at) + tag + html.slice(at);
}

/** Version 1 lacks the blocks between the v2 markers. This shifts selectors between versions. */
function applyVersion(html: string, version: number) {
  if (version >= 2) return html;
  return html.replace(/<!--v2:start-->[\s\S]*?<!--v2:end-->/g, '');
}

async function serveContent(req: Request): Promise<Response> {
  const url = new URL(req.url);
  if (url.pathname === '/__toolbar.js') {
    return new Response(Bun.file(TOOLBAR_FILE), {
      headers: { 'content-type': MIME['.js'], 'cache-control': 'no-cache' },
    });
  }
  const match = /^\/c\/([^/]+)\/([^/]+)(?:\/(.*))?$/.exec(decodeURIComponent(url.pathname));
  if (!match) return new Response('not found', { status: 404 });
  const id = match[1];
  const version = match[2] === 'latest' ? LATEST_VERSION : Number(match[2]);
  const path = match[3] ?? '';
  if (!Number.isInteger(version) || version < 1 || version > LATEST_VERSION) {
    return new Response('no such version', { status: 404 });
  }
  if (path === '' || path.endsWith('/')) {
    return Response.redirect(`${origin(req, CONTENT_PORT)}/c/${id}/${match[2]}/index.html`, 302);
  }
  const file = normalize(join(SAMPLE_DIR, path));
  if (!file.startsWith(SAMPLE_DIR + '/')) return new Response('bad path', { status: 400 });
  const blob = Bun.file(file);
  if (!(await blob.exists())) return new Response('not found', { status: 404 });
  const type = MIME[extname(file)] ?? 'application/octet-stream';
  const headers = {
    'content-type': type,
    'cache-control': 'no-cache',
    'access-control-allow-origin': '*',
    'x-content-type-options': 'nosniff',
  };
  if (extname(file) !== '.html') return new Response(blob, { headers });
  let html = applyVersion(await blob.text(), version);
  if (url.searchParams.get('raw') !== '1') html = injectToolbar(html, req, id, version, path);
  return new Response(html, { headers });
}

// ---------- App origin ----------

async function serveApp(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;

  if (path === '/embed/comments') {
    const html = (await Bun.file(join(DEV_DIR, 'mock-panel.html')).text())
      .replace('__CONTENT_ORIGIN__', origin(req, CONTENT_PORT))
      .replace('__READY_DELAY__', String(readyDelay));
    return new Response(html, { headers: { 'content-type': MIME['.html'], 'cache-control': 'no-store' } });
  }

  if (path === '/') {
    const html =
      '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>목록 (mock)</title><body style="font-family:sans-serif;padding:24px">' +
      '<h1>목록 (mock)</h1>' +
      `<p><a href="${origin(req, CONTENT_PORT)}/c/demo/2/index.html">버전 2 열기</a></p>` +
      `<p><a href="${origin(req, CONTENT_PORT)}/c/demo/1/index.html">버전 1 열기</a></p>`;
    return new Response(html, { headers: { 'content-type': MIME['.html'] } });
  }

  const open = /^\/a\/([^/]+)$/.exec(path);
  if (open) return Response.redirect(`${origin(req, CONTENT_PORT)}/c/${open[1]}/latest/index.html`, 302);

  if (path === '/mock/threads' && req.method === 'GET') {
    return json(numbered(url.searchParams.get('artifact') ?? ''));
  }
  if (path === '/mock/threads' && req.method === 'POST') {
    const body = (await req.json()) as Partial<MockThread>;
    const thread: MockThread = {
      id: nextId++,
      artifactId: String(body.artifactId ?? ''),
      version: Number(body.version ?? LATEST_VERSION),
      body: String(body.body ?? ''),
      status: 'open',
      anchor: (body.anchor as MockThread['anchor']) ?? null,
    };
    threads.push(thread);
    return json(thread);
  }
  const one = /^\/mock\/threads\/(\d+)$/.exec(path);
  if (one && req.method === 'PATCH') {
    const body = (await req.json()) as Partial<MockThread>;
    const thread = threads.find((t) => t.id === Number(one[1]));
    if (!thread) return json({ error: 'not_found' }, 404);
    if (body.status === 'open' || body.status === 'resolved') thread.status = body.status;
    if (body.anchor && typeof body.anchor === 'object') thread.anchor = body.anchor;
    return json(thread);
  }
  if (one && req.method === 'DELETE') {
    threads = threads.filter((t) => t.id !== Number(one[1]));
    return new Response(null, { status: 204 });
  }
  if (path === '/mock/reset' && req.method === 'POST') {
    threads = [];
    nextId = 1;
    readyDelay = 0;
    return json({ ok: true });
  }
  // Delay of the panel 'ready' message in milliseconds. Tests the message queue of the toolbar.
  if (path === '/mock/config' && req.method === 'POST') {
    const body = (await req.json()) as { readyDelay?: number };
    readyDelay = Math.max(0, Number(body.readyDelay ?? 0));
    return json({ readyDelay });
  }
  return new Response('not found', { status: 404 });
}

function guard(handler: (req: Request) => Promise<Response>) {
  return async (req: Request) => {
    try {
      return await handler(req);
    } catch (err) {
      console.error(err);
      return new Response('server error', { status: 500 });
    }
  };
}

Bun.serve({ hostname: HOST, port: CONTENT_PORT, fetch: guard(serveContent) });
Bun.serve({ hostname: HOST, port: APP_PORT, fetch: guard(serveApp) });

console.log(`시안 페이지: http://${HOST}:${CONTENT_PORT}/c/demo/2/index.html`);
console.log(`버전 1 페이지: http://${HOST}:${CONTENT_PORT}/c/demo/1/index.html`);
console.log(`mock 댓글 패널: http://${HOST}:${APP_PORT}/embed/comments?artifact=demo&version=2&path=index.html`);
