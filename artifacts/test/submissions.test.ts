import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { ApiError, ArtifactSummary, CreateSubmissionRequest, Submission } from '@artifact-server/shared';
import { queryOne, startTestServer, type TestServer } from './helpers.ts';

let t: TestServer;
beforeAll(async () => {
  t = await startTestServer();
});
afterAll(async () => {
  await t.stop();
});

const panel = { 'X-Artifact-Client': 'panel' };
const FORM_PAGE = '<body><form data-artifact-form="choice"><input name="db"><button>ok</button></form></body>';

async function submit(id: string, body: Partial<CreateSubmissionRequest>): Promise<Submission> {
  const res = await t.api('POST', `/api/artifacts/${id}/submissions`, { path: 'index.html', answers: {}, ...body }, panel);
  if (res.status !== 200) throw new Error(`submit failed: ${res.status} ${await res.text()}`);
  return (await res.json()) as Submission;
}

async function list(id: string, query = ''): Promise<Submission[]> {
  return (await (await t.api('GET', `/api/artifacts/${id}/submissions${query}`)).json()) as Submission[];
}

async function summary(id: string): Promise<ArtifactSummary> {
  return (await (await t.api('GET', `/api/artifacts/${id}`)).json()) as ArtifactSummary;
}

async function errorCode(res: Response): Promise<string> {
  return ((await res.json()) as ApiError).error.code;
}

describe('form detection at publish', () => {
  test('a page with data-artifact-form sets hasForm and awaitingAnswer', async () => {
    const published = await t.publish({ 'index.html': FORM_PAGE }, { slug: 'detect-form' });
    expect(published.version.hasForm).toBe(true);
    expect(published.artifact.awaitingAnswer).toBe(true);
    expect(published.artifact.submissionCount).toBe(0);
  });

  test('a form in a page of a subfolder counts', async () => {
    const published = await t.publish(
      { 'index.html': '<body></body>', 'pages/ask.html': FORM_PAGE },
      { slug: 'detect-sub' },
    );
    expect(published.version.hasForm).toBe(true);
  });

  test('a page without the attribute has no form', async () => {
    const published = await t.publish({ 'index.html': '<body><form><input name="a"></form></body>' }, { slug: 'detect-none' });
    expect(published.version.hasForm).toBe(false);
    expect(published.artifact.awaitingAnswer).toBe(false);
  });

  test('the attribute in a file that is not HTML does not count', async () => {
    const published = await t.publish({ 'notes.md': 'data-artifact-form' }, { slug: 'detect-md' });
    expect(published.version.hasForm).toBe(false);
  });
});

describe('submissions', () => {
  let id: string;
  beforeAll(async () => {
    id = (await t.publish({ 'index.html': FORM_PAGE, 'two.html': FORM_PAGE }, { slug: 'answers' })).artifact.id;
  });

  test('saves answers and keeps their types and order', async () => {
    const answers = { db: 'sqlite', features: ['offline', 'sync'], skipped: null, note: '첫 줄\n둘째 줄' };
    const saved = await submit(id, { form: 'choice', answers });
    expect(saved.artifactId).toBe(id);
    expect(saved.version).toBe(1);
    expect(saved.form).toBe('choice');
    expect(saved.path).toBe('index.html');
    expect(saved.answers).toEqual(answers);
    expect(Object.keys(saved.answers)).toEqual(['db', 'features', 'skipped', 'note']);
    expect(Number.isNaN(Date.parse(saved.createdAt))).toBe(false);
  });

  test('the artifact stops waiting for an answer', async () => {
    const after = await summary(id);
    expect(after.awaitingAnswer).toBe(false);
    expect(after.submissionCount).toBe(1);
  });

  test('a missing form name means "default"', async () => {
    const saved = await submit(id, { answers: { a: '1' } });
    expect(saved.form).toBe('default');
  });

  test('lists newest first and filters by form, version, and after', async () => {
    const second = await submit(id, { form: 'choice', answers: { db: 'postgres' }, path: 'two.html' });
    const all = await list(id);
    expect(all.map((s) => s.id)).toEqual([...all.map((s) => s.id)].sort((a, b) => b - a));
    expect(all.length).toBe(3);

    const choice = await list(id, '?form=choice');
    expect(choice.length).toBe(2);
    expect(choice[0]!.id).toBe(second.id);

    expect((await list(id, '?version=1')).length).toBe(3);
    expect((await list(id, '?version=latest')).length).toBe(3);
    expect((await list(id, '?version=7')).length).toBe(0);
    expect((await list(id, `?after=${second.id}`)).length).toBe(0);
    expect((await list(id, `?after=${second.id - 1}`)).map((s) => s.id)).toEqual([second.id]);
  });

  test('latest=1 gives the newest submission of each form', async () => {
    const latest = await list(id, '?latest=1');
    expect(latest.map((s) => s.form).sort()).toEqual(['choice', 'default']);
    expect(latest.find((s) => s.form === 'choice')!.answers).toEqual({ db: 'postgres' });
  });

  test('a new version waits for an answer again and keeps old submissions', async () => {
    await t.publish({ 'index.html': FORM_PAGE }, { slug: 'answers' });
    const after = await summary(id);
    expect(after.latestVersion).toBe(2);
    expect(after.awaitingAnswer).toBe(true);
    expect(after.submissionCount).toBe(0);
    expect((await list(id)).length).toBe(3);
    expect((await list(id, '?version=latest')).length).toBe(0);

    const saved = await submit(id, { form: 'choice', answers: { db: 'sqlite' } });
    expect(saved.version).toBe(2);
    const old = await submit(id, { form: 'choice', version: 1, answers: { db: 'old' } });
    expect(old.version).toBe(1);
  });

  test('rejects bad input', async () => {
    const post = (body: unknown) => t.api('POST', `/api/artifacts/${id}/submissions`, body, panel);
    const base = { form: 'choice', path: 'index.html', answers: {} };
    const bad: unknown[] = [
      { ...base, form: 'has space' },
      { ...base, form: 'x'.repeat(65) },
      { ...base, path: 'missing.html' },
      { ...base, path: '../index.html' },
      { ...base, version: 99 },
      { ...base, version: 1.5 },
      { ...base, answers: [] },
      { ...base, answers: 'text' },
      { ...base, answers: { a: 1 } },
      { ...base, answers: { a: { nested: true } } },
      { ...base, answers: { a: ['ok', 2] } },
      { ...base, answers: { '': 'empty name' } },
      { ...base, answers: { a: 'x'.repeat(20_001) } },
      { form: 'choice', answers: {} },
    ];
    for (const body of bad) {
      const res = await post(body);
      expect(res.status).toBe(400);
      expect(await errorCode(res)).toBe('invalid_request');
    }
  });

  test('a control named __proto__ stays a plain answer', async () => {
    const res = await t.api(
      'POST',
      `/api/artifacts/${id}/submissions`,
      JSON.parse('{"form":"proto","path":"index.html","answers":{"__proto__":"x","b":"y"}}'),
      panel,
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain('"__proto__":"x"');
  });

  test('needs the client header', async () => {
    const res = await fetch(`${t.app}/api/artifacts/${id}/submissions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ form: 'choice', path: 'index.html', answers: {} }),
    });
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe('missing_client_header');
  });

  test('a request through Tailscale Serve can submit', async () => {
    const res = await t.remoteApi('POST', `/api/artifacts/${id}/submissions`, {
      form: 'remote',
      path: 'index.html',
      answers: { ok: 'yes' },
    });
    expect(res.status).toBe(200);
  });

  test('an unknown artifact gives 404', async () => {
    expect((await t.api('GET', '/api/artifacts/nope1234/submissions')).status).toBe(404);
    const res = await t.api('POST', '/api/artifacts/nope1234/submissions', { path: 'index.html', answers: {} }, panel);
    expect(res.status).toBe(404);
  });

  test('deletes one submission', async () => {
    const saved = await submit(id, { form: 'gone', answers: { a: 'b' } });
    expect((await t.api('DELETE', `/api/submissions/${saved.id}`)).status).toBe(204);
    expect((await list(id, '?form=gone')).length).toBe(0);
    expect((await t.api('DELETE', `/api/submissions/${saved.id}`)).status).toBe(404);
  });

  test('deleting the artifact removes its submissions', async () => {
    const other = (await t.publish({ 'index.html': FORM_PAGE }, { slug: 'answers-gone' })).artifact.id;
    await submit(other, { answers: { a: 'b' } });
    expect((await t.api('DELETE', `/api/artifacts/${other}`)).status).toBe(204);
    const row = queryOne<{ n: number }>(t.server.dbFile, 'SELECT COUNT(*) AS n FROM submission WHERE artifact_id = ?', other);
    expect(row.n).toBe(0);
  });
});
