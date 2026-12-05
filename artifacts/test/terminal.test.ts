// New in the gateway: read-only GET /api/artifacts on the terminal listener
// (REXWEB_LISTEN), for the drawer of the rex-web page.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { ArtifactSummary } from '@artifact-server/shared';
import { ALLOWED_LOGIN, PUBLIC_APP, startTestServer, type TestServer } from './helpers.ts';

let t: TestServer;
let id: string;
beforeAll(async () => {
  t = await startTestServer();
  await t.publish({ 'a.md': '# a' }, { project: 'one', slug: 'a', title: '첫째' });
  id = (await t.publish({ 'index.html': '<body></body>' }, { project: 'two', slug: 'b', title: '둘째' })).artifact.id;
});
afterAll(async () => {
  await t.stop();
});

const terminal = (query = '', login: string | null = ALLOWED_LOGIN) =>
  fetch(`${t.server.terminalUrl}/api/artifacts${query}`, { headers: login ? { 'tailscale-user-login': login } : {} });

describe('terminal listener GET /api/artifacts', () => {
  test('same JSON as the artifact API through Tailscale Serve, with public origins', async () => {
    for (const query of ['', '?project=two', '?kind=markdown', '?archived=all', `?q=${encodeURIComponent('둘')}`]) {
      const res = await terminal(query);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toStartWith('application/json');
      expect(res.headers.get('cache-control')).toBe('no-store');
      const expected = await (await t.remoteApi('GET', `/api/artifacts${query}`)).text();
      expect(await res.text()).toBe(expected);
    }
    const list = (await (await terminal()).json()) as ArtifactSummary[];
    expect(list.map((a) => a.slug)).toEqual(['b', 'a']);
    expect(list[0]!.url).toBe(`${PUBLIC_APP}/a/${id}`);
  });

  test('bad parameters give the same 400 JSON', async () => {
    const res = await terminal('?kind=video');
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('invalid_request');
  });

  test('goes through the login check of the terminal listener', async () => {
    expect((await terminal('', null)).status).toBe(403);
    expect((await terminal('', 'other@example.com')).status).toBe(403);
  });

  test('is read only', async () => {
    const res = await fetch(`${t.server.terminalUrl}/api/artifacts`, {
      method: 'POST',
      headers: { 'tailscale-user-login': ALLOWED_LOGIN, 'X-Artifact-Client': 'cli' },
      body: '{}',
    });
    expect(res.status).toBe(405);
  });
});
