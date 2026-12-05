import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { ApiError, ArtifactDetail, ArtifactSummary, ConfigResponse, PublishResponse, ThreadWithArtifact } from '@artifact-server/shared';
import { ALLOWED_LOGIN, PUBLIC_APP, PUBLIC_CONTENT, PUBLIC_HOST, startTestServer, type TestServer } from './helpers.ts';

let t: TestServer;
let appPort: number;
let contentPort: number;
beforeAll(async () => {
  t = await startTestServer();
  appPort = t.server.config.appPort;
  contentPort = t.server.config.contentPort;
});
afterAll(async () => {
  await t.stop();
});

async function codeOf(res: Response): Promise<string> {
  return ((await res.json()) as ApiError).error.code;
}

describe('host allowlist', () => {
  test('the app origin accepts its three hosts', async () => {
    for (const host of [`127.0.0.1:${appPort}`, `localhost:${appPort}`, `${PUBLIC_HOST}:8443`, `LOCALHOST:${appPort}`]) {
      const res = await fetch(`${t.app}/api/config`, { headers: { Host: host } });
      expect(res.status).toBe(200);
    }
  });

  test('other hosts get 403 forbidden_host on the app origin', async () => {
    const hosts = [
      'evil.example',
      `evil.example:${appPort}`,
      `127.0.0.1:${contentPort}`,
      '127.0.0.1',
      PUBLIC_HOST,
      `${PUBLIC_HOST}:8444`,
      `${PUBLIC_HOST}.evil.example:8443`,
      `[::1]:${appPort}`,
    ];
    for (const host of hosts) {
      for (const path of ['/api/config', '/', '/a/abc']) {
        const res = await fetch(`${t.app}${path}`, { headers: { Host: host } });
        expect(res.status).toBe(403);
        expect(await codeOf(res)).toBe('forbidden_host');
      }
    }
  });

  test('a Host that makes the request URL invalid gets 403, not 500', async () => {
    const before = t.logs.length;
    for (const host of ['evil.example:99999', `localhost:${appPort}.`, '[::1']) {
      for (const origin of [t.app, t.content]) {
        const res = await fetch(`${origin}/api/config`, { headers: { Host: host } });
        expect(res.status).toBe(403);
        expect(await codeOf(res)).toBe('forbidden_host');
      }
    }
    const lines = t.logs.slice(before);
    expect(lines).toHaveLength(6);
    for (const line of lines) expect(line).toStartWith('reject GET ');
  });

  test('the content origin has its own allowlist', async () => {
    const ok = await fetch(`${t.content}/__toolbar.js`, { headers: { Host: `${PUBLIC_HOST}:8444` } });
    expect(ok.status).toBe(200);
    for (const host of ['evil.example', `127.0.0.1:${appPort}`, `${PUBLIC_HOST}:8443`]) {
      const res = await fetch(`${t.content}/__toolbar.js`, { headers: { Host: host } });
      expect(res.status).toBe(403);
      expect(await codeOf(res)).toBe('forbidden_host');
    }
  });
});

describe('client header', () => {
  test('a non-GET request without the header gets 403', async () => {
    const calls: [string, string][] = [
      ['POST', '/api/artifacts'],
      ['PATCH', '/api/artifacts/abc'],
      ['DELETE', '/api/artifacts/abc'],
      ['POST', '/api/artifacts/abc/seen'],
      ['POST', '/api/artifacts/abc/comments'],
      ['PATCH', '/api/comments/1'],
      ['DELETE', '/api/comments/1'],
      ['OPTIONS', '/api/artifacts'],
    ];
    for (const [method, path] of calls) {
      const res = await fetch(`${t.app}${path}`, { method, body: method === 'OPTIONS' ? undefined : '{}' });
      expect(res.status).toBe(403);
      expect(await codeOf(res)).toBe('missing_client_header');
    }
  });

  test('an unknown value is the same as no header', async () => {
    const res = await fetch(`${t.app}/api/artifacts`, { method: 'POST', headers: { 'X-Artifact-Client': 'browser' }, body: '{}' });
    expect(res.status).toBe(403);
    expect(await codeOf(res)).toBe('missing_client_header');
  });

  test('GET needs no header and the API sends no CORS headers', async () => {
    const res = await fetch(`${t.app}/api/artifacts`, { headers: { Origin: 'https://evil.example' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-type')).toStartWith('application/json');
  });

  test('a refused change writes one log line', async () => {
    await fetch(`${t.app}/api/artifacts/abc`, { method: 'DELETE' });
    expect(t.logs).toContain(
      'reject DELETE /api/artifacts/abc 403 missing_client_header: X-Artifact-Client 헤더가 필요해요. 값은 web, panel, cli 중 하나예요.',
    );
  });

  test('unknown API paths give 404 JSON', async () => {
    const res = await t.api('GET', '/api/nope');
    expect(res.status).toBe(404);
    expect(await codeOf(res)).toBe('not_found');
    expect((await t.api('GET', '/api/artifacts/zzzzzzzz')).status).toBe(404);
  });
});

describe('local only', () => {
  const body = { project: 'demo', slug: 'remote', title: 't' };

  test('publish through Tailscale Serve gets 403 local_only', async () => {
    const inbox = t.makeInbox({ 'a.md': 'x' });
    const res = await t.remoteApi('POST', '/api/artifacts', { inbox, ...body });
    expect(res.status).toBe(403);
    expect(await codeOf(res)).toBe('local_only');
  });

  // Changed for the gateway: a forwarded request must carry an allowed login, so the
  // Bun server's "someone" now gets forbidden_login. An allowed login still gets local_only.
  test('a local Host with x-forwarded-for or tailscale-user-login is not local', async () => {
    const inbox = t.makeInbox({ 'a.md': 'x' });
    for (const header of ['x-forwarded-for', 'tailscale-user-login']) {
      const res = await t.api('POST', '/api/artifacts', { inbox, ...body }, { 'X-Artifact-Client': 'cli', [header]: 'someone' });
      expect(res.status).toBe(403);
      expect(await codeOf(res)).toBe('forbidden_login');
    }
    for (const extra of [{ 'tailscale-user-login': ALLOWED_LOGIN }, { 'x-forwarded-for': '100.64.0.7', 'tailscale-user-login': ALLOWED_LOGIN }]) {
      const res = await t.api('POST', '/api/artifacts', { inbox, ...body }, { 'X-Artifact-Client': 'cli', ...extra });
      expect(res.status).toBe(403);
      expect(await codeOf(res)).toBe('local_only');
    }
    expect((await t.api('GET', '/api/artifacts/by-slug/demo/remote')).status).toBe(404);
  });

  test('the public Host without forwarded headers is not local', async () => {
    const inbox = t.makeInbox({ 'a.md': 'x' });
    const res = await t.api('POST', '/api/artifacts', { inbox, ...body }, { 'X-Artifact-Client': 'cli', Host: `${PUBLIC_HOST}:8443` });
    expect(res.status).toBe(403);
    expect(await codeOf(res)).toBe('local_only');
  });

  test('a remote client can read, comment, and delete', async () => {
    const published = await t.publish({ 'a.md': 'x' }, { slug: 'remote-ok' });
    const id = published.artifact.id;
    expect((await t.remoteApi('GET', `/api/artifacts/${id}`)).status).toBe(200);
    expect((await t.remoteApi('POST', `/api/artifacts/${id}/comments`, { body: '휴대폰에서 썼어요' })).status).toBe(200);
    expect((await t.remoteApi('DELETE', `/api/artifacts/${id}`)).status).toBe(204);
  });
});

describe('URL origins', () => {
  let published: PublishResponse;
  beforeAll(async () => {
    published = await t.publish({ 'a.md': 'x' }, { slug: 'origins', source: { originalPath: '/repo/a.md' } });
    await t.api('POST', `/api/artifacts/${published.artifact.id}/comments`, { body: '댓글' });
  });

  test('config for a local request', async () => {
    const config = (await (await t.api('GET', '/api/config')).json()) as ConfigResponse;
    expect(config).toEqual({
      appOrigin: `http://127.0.0.1:${appPort}`,
      contentOrigin: `http://127.0.0.1:${contentPort}`,
      publicAppOrigin: PUBLIC_APP,
      local: true,
      inboxDir: t.inboxDir,
      dataDir: t.dataDir,
    });
  });

  test('config for localhost keeps the host name', async () => {
    const res = await fetch(`${t.app}/api/config`, { headers: { Host: `localhost:${appPort}` } });
    const config = (await res.json()) as ConfigResponse;
    expect(config.appOrigin).toBe(`http://localhost:${appPort}`);
    expect(config.contentOrigin).toBe(`http://localhost:${contentPort}`);
    expect(config.local).toBe(true);
  });

  test('config for a Tailscale request hides the folders', async () => {
    const config = (await (await t.remoteApi('GET', '/api/config')).json()) as ConfigResponse;
    expect(config).toEqual({ appOrigin: PUBLIC_APP, contentOrigin: PUBLIC_CONTENT, publicAppOrigin: PUBLIC_APP, local: false });
  });

  test('a local Host with a forwarded header gets public origins', async () => {
    const res = await t.api('GET', '/api/config', undefined, { 'x-forwarded-for': '100.64.0.7', 'tailscale-user-login': ALLOWED_LOGIN });
    const config = (await res.json()) as ConfigResponse;
    expect(config).toEqual({ appOrigin: PUBLIC_APP, contentOrigin: PUBLIC_CONTENT, publicAppOrigin: PUBLIC_APP, local: false });
  });

  test('publish: artifact.url is local, url is public', () => {
    const id = published.artifact.id;
    expect(published.artifact.url).toBe(`http://127.0.0.1:${appPort}/a/${id}`);
    expect(published.url).toBe(`${PUBLIC_APP}/a/${id}`);
  });

  test('artifact and comment URLs follow the request', async () => {
    const id = published.artifact.id;
    const local = (await (await t.api('GET', `/api/artifacts/${id}`)).json()) as ArtifactDetail;
    expect(local.url).toBe(`http://127.0.0.1:${appPort}/a/${id}`);
    expect(local.contentBase).toBe(`http://127.0.0.1:${contentPort}/c/${id}/1/`);

    const remote = (await (await t.remoteApi('GET', `/api/artifacts/${id}`)).json()) as ArtifactDetail;
    expect(remote.url).toBe(`${PUBLIC_APP}/a/${id}`);
    expect(remote.contentBase).toBe(`${PUBLIC_CONTENT}/c/${id}/1/`);

    const list = (await (await t.remoteApi('GET', '/api/artifacts')).json()) as ArtifactSummary[];
    expect(list.find((a) => a.id === id)?.url).toBe(`${PUBLIC_APP}/a/${id}`);

    const localThreads = (await (await t.api('GET', `/api/comments?artifact=${id}`)).json()) as ThreadWithArtifact[];
    expect(localThreads[0]?.artifact.url).toBe(`http://127.0.0.1:${appPort}/a/${id}`);
    const remoteThreads = (await (await t.remoteApi('GET', `/api/comments?artifact=${id}`)).json()) as ThreadWithArtifact[];
    expect(remoteThreads[0]?.artifact.url).toBe(`${PUBLIC_APP}/a/${id}`);
  });
});

// New in the gateway: requests through Tailscale Serve need a login from REXWEB_ALLOW_LOGINS.
describe('login allowlist', () => {
  const forwarded = (login?: string, host = `${PUBLIC_HOST}:8443`) => ({
    Host: host,
    'x-forwarded-for': '100.64.0.7',
    ...(login === undefined ? {} : { 'tailscale-user-login': login }),
  });

  test('an allowed login reaches both origins', async () => {
    expect((await fetch(`${t.app}/api/config`, { headers: forwarded(ALLOWED_LOGIN) })).status).toBe(200);
    expect((await fetch(`${t.app}/`, { headers: forwarded(ALLOWED_LOGIN) })).status).toBe(200);
    const toolbar = await fetch(`${t.content}/__toolbar.js`, { headers: forwarded(ALLOWED_LOGIN, `${PUBLIC_HOST}:8444`) });
    expect(toolbar.status).toBe(200);
  });

  test('another login or no login gets 403 forbidden_login on both origins', async () => {
    const before = t.logs.length;
    for (const login of ['other@example.com', '', undefined]) {
      for (const [origin, host, path] of [
        [t.app, `${PUBLIC_HOST}:8443`, '/api/artifacts'],
        [t.app, `${PUBLIC_HOST}:8443`, '/'],
        [t.content, `${PUBLIC_HOST}:8444`, '/__toolbar.js'],
      ] as const) {
        const res = await fetch(`${origin}${path}`, { headers: forwarded(login, host) });
        expect(res.status).toBe(403);
        expect(await codeOf(res)).toBe('forbidden_login');
      }
    }
    const lines = t.logs.slice(before);
    expect(lines).toHaveLength(9);
    for (const line of lines) expect(line).toStartWith('reject GET ');
  });

  test('the Host rule comes first', async () => {
    const res = await fetch(`${t.app}/api/config`, { headers: forwarded('other@example.com', 'evil.example') });
    expect(res.status).toBe(403);
    expect(await codeOf(res)).toBe('forbidden_host');
  });

  test('plain local requests need no login', async () => {
    expect((await fetch(`${t.app}/api/config`)).status).toBe(200);
    expect((await fetch(`${t.app}/api/config`, { headers: { Host: `localhost:${appPort}` } })).status).toBe(200);
    expect((await fetch(`${t.content}/__toolbar.js`)).status).toBe(200);
  });
});
