import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { ApiError, ArtifactEvent, EventsResponse, PublishResponse, Submission, Thread } from '@artifact-server/shared';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { queryOne, startTestServer, type TestServer } from './helpers.ts';

let t: TestServer;
beforeAll(async () => {
  t = await startTestServer();
});
afterAll(async () => {
  await t.stop();
});

const cli = { 'X-Artifact-Client': 'cli' };
const panel = { 'X-Artifact-Client': 'panel' };
const FORM_PAGE = '<body><form data-artifact-form="choice"><input name="db"><button>ok</button></form></body>';

async function events(query = ''): Promise<EventsResponse> {
  const res = await t.api('GET', `/api/events${query}`);
  if (res.status !== 200) throw new Error(`events failed: ${res.status} ${await res.text()}`);
  return (await res.json()) as EventsResponse;
}

async function comment(id: string, body: string, extra: Record<string, unknown> = {}, headers = panel): Promise<Thread> {
  const res = await t.api('POST', `/api/artifacts/${id}/comments`, { body, ...extra }, headers);
  if (res.status !== 200) throw new Error(`comment failed: ${res.status} ${await res.text()}`);
  return (await res.json()) as Thread;
}

async function submit(id: string, answers: Record<string, string>): Promise<Submission> {
  const res = await t.api('POST', `/api/artifacts/${id}/submissions`, { form: 'choice', path: 'index.html', answers }, panel);
  if (res.status !== 200) throw new Error(`submit failed: ${res.status} ${await res.text()}`);
  return (await res.json()) as Submission;
}

function types(list: ArtifactEvent[]): string[] {
  return list.map((e) => e.type);
}

describe('event log', () => {
  let first: PublishResponse;
  let other: PublishResponse;
  let start: number;

  beforeAll(async () => {
    first = await t.publish({ 'index.html': FORM_PAGE }, { project: 'alpha', slug: 'ask', source: { originalPath: '/work/ask' } });
    other = await t.publish({ 'doc.md': '# 문서' }, { project: 'beta', slug: 'doc' });
    start = other.cursor;
  });

  test('publish gives the position of the log', async () => {
    expect(first.cursor).toBe(0);
    expect(start).toBe(0);
    expect(await events()).toEqual({ events: [], cursor: 0 });
  });

  test('a comment, a reply, a status change, and a submission each give one event', async () => {
    const root = await comment(first.artifact.id, '버튼이 작아요');
    const withReply = await comment(first.artifact.id, '48로 키웠어요', { parentId: root.id }, cli);
    const replyId = withReply.replies[0]!.id;
    await t.api('PATCH', `/api/comments/${root.id}`, { status: 'resolved' });
    await t.api('PATCH', `/api/comments/${root.id}`, { status: 'resolved' });
    await t.api('PATCH', `/api/comments/${root.id}`, { status: 'open' }, cli);
    const saved = await submit(first.artifact.id, { db: 'sqlite' });

    const all = await events('?after=0');
    expect(types(all.events)).toEqual(['comment', 'comment', 'resolved', 'reopened', 'submission']);
    expect(all.events.map((e) => e.id)).toEqual([1, 2, 3, 4, 5]);
    expect(all.cursor).toBe(5);
    expect(all.events.map((e) => e.actor)).toEqual(['user', 'agent', 'user', 'agent', 'user']);

    const [made, replied, resolved, reopened, submitted] = all.events;
    if (made?.type !== 'comment' || replied?.type !== 'comment') throw new Error('expected comment events');
    expect(made.commentId).toBe(root.id);
    expect(made.thread.id).toBe(root.id);
    expect(made.thread.number).toBe(1);
    expect(made.artifact).toMatchObject({ id: first.artifact.id, project: 'alpha', slug: 'ask', originalPath: '/work/ask' });
    expect(replied.commentId).toBe(replyId);
    expect(replied.thread.id).toBe(root.id);
    expect(replied.thread.replies.map((r) => r.id)).toEqual([replyId]);
    if (resolved?.type !== 'resolved' || reopened?.type !== 'reopened') throw new Error('expected status events');
    expect(resolved.thread.id).toBe(root.id);
    if (submitted?.type !== 'submission') throw new Error('expected a submission event');
    expect(submitted.submission.id).toBe(saved.id);
    expect(submitted.submission.answers).toEqual({ db: 'sqlite' });
    expect(Number.isNaN(Date.parse(submitted.createdAt))).toBe(false);
  });

  test('a reply of the user that reopens a thread is one comment event', async () => {
    const root = await comment(other.artifact.id, '제목이 길어요');
    await t.api('PATCH', `/api/comments/${root.id}`, { status: 'resolved' });
    const before = (await events()).cursor;
    const thread = await comment(other.artifact.id, '아직 길어요', { parentId: root.id });
    expect(thread.status).toBe('open');
    const next = await events(`?after=${before}`);
    expect(types(next.events)).toEqual(['comment']);
    const [event] = next.events;
    if (event?.type !== 'comment') throw new Error('expected a comment event');
    expect(event.thread.status).toBe('open');
  });

  test('filters by after, project, artifact, types, and actor', async () => {
    const all = (await events('?after=0')).events;
    expect(all.length).toBe(8);
    expect((await events('?after=5')).events.map((e) => e.id)).toEqual([6, 7, 8]);
    expect((await events('?after=0&project=beta')).events.map((e) => e.id)).toEqual([6, 7, 8]);
    expect((await events(`?after=0&artifact=${first.artifact.id}`)).events.length).toBe(5);
    expect((await events('?after=0&artifact=ask')).events.length).toBe(5);
    expect((await events('?after=0&artifact=ask&project=beta')).events.length).toBe(0);
    expect(types((await events('?after=0&types=submission')).events)).toEqual(['submission']);
    expect(types((await events('?after=0&types=comment,reopened&actor=user')).events)).toEqual(['comment', 'comment', 'comment']);
    expect((await events('?after=0&actor=agent')).events.map((e) => e.id)).toEqual([2, 4]);
  });

  test('the cursor moves past events that the filter left out', async () => {
    const res = await events('?after=0&types=submission&project=beta');
    expect(res.events).toEqual([]);
    expect(res.cursor).toBe(8);
  });

  test('a full page gives the id of its last event as the cursor', async () => {
    const page = await events('?after=0&limit=3');
    expect(page.events.map((e) => e.id)).toEqual([1, 2, 3]);
    expect(page.cursor).toBe(3);
    const rest = await events(`?after=${page.cursor}&limit=500`);
    expect(rest.events.map((e) => e.id)).toEqual([4, 5, 6, 7, 8]);
    expect(rest.cursor).toBe(8);
  });

  test('without after the request reads from now on', async () => {
    const now = await events();
    expect(now).toEqual({ events: [], cursor: 8 });
  });

  test('a cursor ahead of the log stays as it is', async () => {
    expect(await events('?after=500')).toEqual({ events: [], cursor: 500 });
  });

  test('rejects bad parameters', async () => {
    for (const query of ['?after=x', '?after=-1', '?wait=61', '?wait=1.5', '?limit=0', '?limit=501', '?types=publish', '?actor=me']) {
      const res = await t.api('GET', `/api/events${query}`);
      expect(res.status).toBe(400);
      expect(((await res.json()) as ApiError).error.code).toBe('invalid_request');
    }
  });

  test('a request through Tailscale Serve can read events', async () => {
    const res = await t.remoteApi('GET', '/api/events?after=7');
    expect(res.status).toBe(200);
    const body = (await res.json()) as EventsResponse;
    expect(body.events.length).toBe(1);
    expect(body.events[0]!.artifact.url.startsWith('https://')).toBe(true);
  });
});

describe('waiting on the event log', () => {
  let id: string;
  beforeAll(async () => {
    id = (await t.publish({ 'index.html': FORM_PAGE }, { project: 'gamma', slug: 'wait' })).artifact.id;
  });

  test('wait answers as soon as an event comes', async () => {
    const cursor = (await events()).cursor;
    const started = Date.now();
    const pending = events(`?after=${cursor}&wait=20&artifact=${id}`);
    await Bun.sleep(150);
    const saved = await submit(id, { db: 'postgres' });
    const res = await pending;
    expect(Date.now() - started).toBeLessThan(5000);
    // Dropped for the gateway: the count of waiting requests in the process is not visible from outside.
    expect(types(res.events)).toEqual(['submission']);
    const [event] = res.events;
    if (event?.type !== 'submission') throw new Error('expected a submission event');
    expect(event.submission.id).toBe(saved.id);
    expect(res.cursor).toBe(event.id);
  });

  test('wait without after takes the next event', async () => {
    const pending = events(`?wait=20&artifact=${id}`);
    await Bun.sleep(150);
    await comment(id, '질문이 이상해요');
    const res = await pending;
    expect(types(res.events)).toEqual(['comment']);
  });

  test('an event that the filter leaves out does not end the wait', async () => {
    const cursor = (await events()).cursor;
    const started = Date.now();
    const pending = events(`?after=${cursor}&wait=1&types=submission&artifact=${id}`);
    await Bun.sleep(100);
    await comment(id, '다른 댓글');
    const res = await pending;
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    expect(res.events).toEqual([]);
    expect(res.cursor).toBe(cursor + 1);
  });

  test('wait gives an empty answer when the time is over', async () => {
    const cursor = (await events()).cursor;
    const started = Date.now();
    const res = await events(`?after=${cursor}&wait=1`);
    const took = Date.now() - started;
    expect(took).toBeGreaterThanOrEqual(900);
    expect(took).toBeLessThan(4000);
    expect(res).toEqual({ events: [], cursor });
  });

  // Changed for the gateway: the Bun test also counted the waiting requests inside the
  // process. Here only the visible part stays: a dropped wait breaks nothing.
  test('a waiting request that the client drops is cleaned up', async () => {
    const before = (await events()).cursor;
    const controller = new AbortController();
    const pending = fetch(`${t.app}/api/events?after=${before}&wait=30`, { signal: controller.signal }).catch(() => null);
    await Bun.sleep(150);
    controller.abort();
    await pending;
    await Bun.sleep(150);
    // The next write must not fail on the dropped request.
    await comment(id, '끊긴 뒤의 댓글');
    expect((await events(`?after=${before}`)).events.length).toBe(1);
  });
});

describe('deletes and the event log', () => {
  test('events of a deleted comment, submission, and artifact are gone and ids are not used again', async () => {
    const made = await t.publish({ 'index.html': FORM_PAGE }, { project: 'delta', slug: 'gone' });
    const id = made.artifact.id;
    const start = made.cursor;
    const root = await comment(id, '지울 댓글');
    await comment(id, '답글', { parentId: root.id }, cli);
    const saved = await submit(id, { db: 'x' });
    expect((await events(`?after=${start}`)).events.length).toBe(3);

    expect((await t.api('DELETE', `/api/comments/${root.id}`)).status).toBe(204);
    expect(types((await events(`?after=${start}`)).events)).toEqual(['submission']);
    expect((await t.api('DELETE', `/api/submissions/${saved.id}`)).status).toBe(204);
    const empty = await events(`?after=${start}`);
    expect(empty.events).toEqual([]);
    expect(empty.cursor).toBe(start + 3);

    const next = await comment(id, '새 댓글');
    const after = await events(`?after=${empty.cursor}`);
    expect(after.events.map((e) => e.id)).toEqual([start + 4]);
    expect(after.events[0]!.type === 'comment' && after.events[0]!.commentId).toBe(next.id);

    expect((await t.api('DELETE', `/api/artifacts/${id}`)).status).toBe(204);
    const row = queryOne<{ n: number }>(t.server.dbFile, 'SELECT COUNT(*) AS n FROM event WHERE artifact_id = ?', id);
    expect(row.n).toBe(0);
    expect((await events(`?after=${start}`)).cursor).toBe(start + 4);
  });
});

describe('migration to the event log', () => {
  // Changed for the gateway: the Bun test built the old database with its Store class and read
  // the rows with Store.listEvents. Here bun:sqlite builds a schema version 2 database, the
  // gateway starts on it, and the API shows the events.
  const SCHEMA_V2 = `
    CREATE TABLE artifact (id TEXT PRIMARY KEY, project TEXT NOT NULL, slug TEXT NOT NULL, title TEXT NOT NULL,
      description TEXT, kind TEXT NOT NULL, latest_version INTEGER NOT NULL, seen_version INTEGER NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE (project, slug));
    CREATE INDEX artifact_updated ON artifact (updated_at);
    CREATE TABLE version (artifact_id TEXT NOT NULL REFERENCES artifact (id) ON DELETE CASCADE, number INTEGER NOT NULL,
      kind TEXT NOT NULL, entry TEXT NOT NULL, note TEXT, agent TEXT, source TEXT NOT NULL DEFAULT '{}',
      file_count INTEGER NOT NULL, total_size INTEGER NOT NULL, apk TEXT, created_at TEXT NOT NULL,
      PRIMARY KEY (artifact_id, number));
    CREATE TABLE file (artifact_id TEXT NOT NULL, version INTEGER NOT NULL, path TEXT NOT NULL, size INTEGER NOT NULL,
      mime TEXT NOT NULL, PRIMARY KEY (artifact_id, version, path),
      FOREIGN KEY (artifact_id, version) REFERENCES version (artifact_id, number) ON DELETE CASCADE);
    CREATE TABLE comment (id INTEGER PRIMARY KEY AUTOINCREMENT, artifact_id TEXT NOT NULL REFERENCES artifact (id) ON DELETE CASCADE,
      version INTEGER NOT NULL, parent_id INTEGER REFERENCES comment (id) ON DELETE CASCADE, author_kind TEXT NOT NULL,
      author_name TEXT NOT NULL, body TEXT NOT NULL, anchor TEXT, status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL, resolved_at TEXT);
    CREATE INDEX comment_artifact ON comment (artifact_id, parent_id);
    CREATE INDEX comment_parent ON comment (parent_id);
    ALTER TABLE version ADD COLUMN has_form INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE submission (id INTEGER PRIMARY KEY AUTOINCREMENT, artifact_id TEXT NOT NULL REFERENCES artifact (id) ON DELETE CASCADE,
      version INTEGER NOT NULL, form TEXT NOT NULL, path TEXT NOT NULL, answers TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE INDEX submission_artifact ON submission (artifact_id, version, form);
  `;

  test('old comments and submissions get events in time order', async () => {
    const old = await startTestServer({
      prepare: (_root, dataDir) => {
        mkdirSync(dataDir, { recursive: true });
        const seed = new Database(join(dataDir, 'db.sqlite'));
        seed.exec(SCHEMA_V2);
        seed.exec('PRAGMA user_version = 2');
        seed.exec(`
          INSERT INTO artifact (id, project, slug, title, kind, latest_version, created_at, updated_at)
            VALUES ('aaaa2222', 'p', 's', 't', 'html', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
          INSERT INTO version (artifact_id, number, kind, entry, file_count, total_size, created_at)
            VALUES ('aaaa2222', 1, 'html', 'index.html', 1, 1, '2026-01-01T00:00:00.000Z');
          INSERT INTO comment (artifact_id, version, author_kind, author_name, body, created_at)
            VALUES ('aaaa2222', 1, 'user', '나', '첫 댓글', '2026-01-02T00:00:00.000Z');
          INSERT INTO submission (artifact_id, version, form, path, answers, created_at)
            VALUES ('aaaa2222', 1, 'f', 'index.html', '{}', '2026-01-03T00:00:00.000Z');
          INSERT INTO comment (artifact_id, version, parent_id, author_kind, author_name, body, created_at)
            VALUES ('aaaa2222', 1, 1, 'agent', 'claude', '답글', '2026-01-04T00:00:00.000Z');
        `);
        seed.close();
      },
    });
    try {
      const res = (await (await old.api('GET', '/api/events?after=0&limit=10')).json()) as EventsResponse;
      expect(
        res.events.map((e) => [
          e.id,
          e.type,
          e.actor,
          e.type === 'comment' ? e.commentId : null,
          e.type === 'submission' ? e.submission.id : null,
        ]),
      ).toEqual([
        [1, 'comment', 'user', 1, null],
        [2, 'submission', 'user', null, 1],
        [3, 'comment', 'agent', 2, null],
      ]);
      expect(res.cursor).toBe(3);
      // Check with a plain connection that the schema version moved.
      expect(queryOne<{ user_version: number }>(old.server.dbFile, 'PRAGMA user_version').user_version).toBe(3);
    } finally {
      await old.stop();
    }
  });
});
