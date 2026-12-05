import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type {
  ApiError,
  ArtifactSummary,
  CreateCommentRequest,
  HtmlAnchor,
  ProjectSummary,
  Thread,
  ThreadWithArtifact,
} from '@artifact-server/shared';
import { startTestServer, type TestServer } from './helpers.ts';

let t: TestServer;
beforeAll(async () => {
  t = await startTestServer();
});
afterAll(async () => {
  await t.stop();
});

const cli = { 'X-Artifact-Client': 'cli' };
const htmlAnchor: HtmlAnchor = {
  type: 'html',
  path: 'index.html',
  selector: '#submit',
  relX: 0.5,
  relY: 0.25,
  text: '보내기',
  element: 'button#submit.primary',
  viewportWidth: 390,
};

async function comment(id: string, body: CreateCommentRequest, headers: Record<string, string> = {}): Promise<Thread> {
  const res = await t.api('POST', `/api/artifacts/${id}/comments`, body, headers);
  if (res.status !== 200) throw new Error(`comment failed: ${res.status} ${await res.text()}`);
  return (await res.json()) as Thread;
}

async function threads(id: string, query = ''): Promise<Thread[]> {
  return (await (await t.api('GET', `/api/artifacts/${id}/comments${query}`)).json()) as Thread[];
}

async function summary(id: string): Promise<ArtifactSummary> {
  return (await (await t.api('GET', `/api/artifacts/${id}`)).json()) as ArtifactSummary;
}

describe('comment threads', () => {
  let id: string;
  beforeAll(async () => {
    id = (await t.publish({ 'index.html': '<body></body>' }, { slug: 'threads' })).artifact.id;
    await t.publish({ 'index.html': '<body>2</body>' }, { slug: 'threads' });
  });

  test('create: defaults for the web client', async () => {
    const thread = await comment(id, { body: '  간격이 좁아요  ', anchor: htmlAnchor });
    expect(thread.number).toBe(1);
    expect(thread.parentId).toBeNull();
    expect(thread.authorKind).toBe('user');
    expect(thread.authorName).toBe('나');
    expect(thread.body).toBe('간격이 좁아요');
    expect(thread.anchor).toEqual(htmlAnchor);
    expect(thread.status).toBe('open');
    expect(thread.resolvedAt).toBeNull();
    expect(thread.version).toBe(2);
    expect(thread.replies).toEqual([]);
    expect(thread.artifactId).toBe(id);
    expect(new Date(thread.createdAt).toISOString()).toBe(thread.createdAt);
  });

  test('create: the panel client is the user, the cli client is an agent', async () => {
    const panel = await comment(id, { body: '일반 댓글', version: 1 }, { 'X-Artifact-Client': 'panel' });
    expect(panel.number).toBe(2);
    expect(panel.authorKind).toBe('user');
    expect(panel.anchor).toBeNull();
    expect(panel.version).toBe(1);

    const agent = await comment(id, { body: '에이전트 메모' }, cli);
    expect(agent.number).toBe(3);
    expect(agent.authorKind).toBe('agent');
    expect(agent.authorName).toBe('agent');

    const named = await comment(id, { body: '이름 있는 메모', authorName: 'claude' }, cli);
    expect(named.number).toBe(4);
    expect(named.authorName).toBe('claude');
  });

  test('reply returns the whole thread', async () => {
    const [first] = await threads(id);
    const thread = await comment(id, { body: '16으로 고쳤어요', parentId: first!.id, authorName: 'claude', anchor: htmlAnchor }, cli);
    expect(thread.id).toBe(first!.id);
    expect(thread.number).toBe(1);
    expect(thread.replies).toHaveLength(1);
    const reply = thread.replies[0]!;
    expect(reply.parentId).toBe(first!.id);
    expect(reply.authorKind).toBe('agent');
    expect(reply.authorName).toBe('claude');
    expect(reply.anchor).toBeNull();
    expect(reply.status).toBe('open');

    // A reply to a reply joins the same thread.
    const again = await comment(id, { body: '확인했어요', parentId: reply.id });
    expect(again.id).toBe(first!.id);
    expect(again.replies.map((r) => r.body)).toEqual(['16으로 고쳤어요', '확인했어요']);
    expect(again.replies[1]!.parentId).toBe(first!.id);
  });

  test('resolve, agent reply keeps it resolved, user reply reopens', async () => {
    const [first] = await threads(id);
    const rootId = first!.id;
    const replyId = first!.replies[0]!.id;

    // PATCH on a reply applies the status to the root.
    const resolved = (await (await t.api('PATCH', `/api/comments/${replyId}`, { status: 'resolved' })).json()) as Thread;
    expect(resolved.id).toBe(rootId);
    expect(resolved.status).toBe('resolved');
    expect(resolved.resolvedAt).not.toBeNull();
    expect(resolved.replies.every((r) => r.status === 'open')).toBe(true);
    expect((await summary(id)).openCommentCount).toBe(3);
    expect((await summary(id)).commentCount).toBe(4);

    const afterAgent = await comment(id, { body: '에이전트 답글', parentId: rootId }, cli);
    expect(afterAgent.status).toBe('resolved');

    const afterUser = await comment(id, { body: '아직 안 맞아요', parentId: rootId });
    expect(afterUser.status).toBe('open');
    expect(afterUser.resolvedAt).toBeNull();
    expect((await summary(id)).openCommentCount).toBe(4);
  });

  test('numbers stay when a thread is resolved, and status filters work', async () => {
    const all = await threads(id);
    expect(all.map((x) => x.number)).toEqual([1, 2, 3, 4]);
    await t.api('PATCH', `/api/comments/${all[1]!.id}`, { status: 'resolved' });

    expect((await threads(id, '?status=open')).map((x) => x.number)).toEqual([1, 3, 4]);
    expect((await threads(id, '?status=resolved')).map((x) => x.number)).toEqual([2]);
    expect((await threads(id, '?status=all')).map((x) => x.number)).toEqual([1, 2, 3, 4]);
    expect((await t.api('GET', `/api/artifacts/${id}/comments?status=nope`)).status).toBe(400);

    const reopened = (await (await t.api('PATCH', `/api/comments/${all[1]!.id}`, { status: 'open' })).json()) as Thread;
    expect(reopened.status).toBe('open');
    expect(reopened.resolvedAt).toBeNull();
    expect(reopened.number).toBe(2);
  });

  test('edit the body of a root and of a reply', async () => {
    const [first] = await threads(id);
    const edited = (await (await t.api('PATCH', `/api/comments/${first!.id}`, { body: '간격이 너무 좁아요' })).json()) as Thread;
    expect(edited.body).toBe('간격이 너무 좁아요');
    const replyId = first!.replies[0]!.id;
    const editedReply = (await (await t.api('PATCH', `/api/comments/${replyId}`, { body: '20으로 고쳤어요' })).json()) as Thread;
    expect(editedReply.body).toBe('간격이 너무 좁아요');
    expect(editedReply.replies[0]!.body).toBe('20으로 고쳤어요');
    expect(editedReply.status).toBe('open');

    expect((await t.api('PATCH', `/api/comments/${replyId}`, {})).status).toBe(400);
    expect((await t.api('PATCH', `/api/comments/${replyId}`, { body: ' ' })).status).toBe(400);
    expect((await t.api('PATCH', `/api/comments/${replyId}`, { status: 'done' })).status).toBe(400);
    expect((await t.api('PATCH', '/api/comments/999999', { status: 'open' })).status).toBe(404);
    expect((await t.api('PATCH', '/api/comments/abc', { status: 'open' })).status).toBe(404);
  });

  test('GET /api/comments/:id returns the thread for a root or a reply', async () => {
    const [first] = await threads(id);
    const viaRoot = (await (await t.api('GET', `/api/comments/${first!.id}`)).json()) as ThreadWithArtifact;
    const viaReply = (await (await t.api('GET', `/api/comments/${first!.replies[0]!.id}`)).json()) as ThreadWithArtifact;
    expect(viaReply).toEqual(viaRoot);
    expect(viaRoot.id).toBe(first!.id);
    expect(viaRoot.artifact.slug).toBe('threads');
    expect(viaRoot.artifact.kind).toBe('html');
    expect(viaRoot.artifact.latestVersion).toBe(2);
    expect((await t.api('GET', '/api/comments/999999')).status).toBe(404);
  });

  test('delete: a reply, then a root with its replies, and the numbers move up', async () => {
    const before = await threads(id);
    const first = before[0]!;
    const replyId = first.replies[0]!.id;
    expect((await t.api('DELETE', `/api/comments/${replyId}`)).status).toBe(204);
    const afterReply = await threads(id);
    expect(afterReply[0]!.replies.map((r) => r.id)).not.toContain(replyId);
    expect(afterReply[0]!.replies.length).toBe(first.replies.length - 1);

    const leftReplies = afterReply[0]!.replies.map((r) => r.id);
    expect(leftReplies.length).toBeGreaterThan(0);
    expect((await t.api('DELETE', `/api/comments/${first.id}`)).status).toBe(204);
    for (const gone of [first.id, ...leftReplies]) {
      expect((await t.api('GET', `/api/comments/${gone}`)).status).toBe(404);
    }
    const after = await threads(id);
    expect(after.map((x) => x.id)).toEqual(before.slice(1).map((x) => x.id));
    expect(after.map((x) => x.number)).toEqual([1, 2, 3]);
    expect((await t.api('DELETE', `/api/comments/${first.id}`)).status).toBe(404);
    expect((await summary(id)).commentCount).toBe(3);

    // Ids are never used again, so a new root goes to the end.
    const next = await comment(id, { body: '새 댓글' });
    expect(next.id).toBeGreaterThan(before[before.length - 1]!.id);
    expect(next.number).toBe(4);
  });

  test('invalid comments', async () => {
    const other = (await t.publish({ 'a.md': 'x' }, { slug: 'threads-other' })).artifact.id;
    const foreign = await comment(other, { body: '다른 아티팩트' });
    const bad: unknown[] = [
      {},
      { body: '' },
      { body: '   ' },
      { body: 5 },
      { body: 'x', version: 0 },
      { body: 'x', version: 3 },
      { body: 'x', version: 1.5 },
      { body: 'x', parentId: 999999 },
      { body: 'x', parentId: foreign.id },
      { body: 'x', anchor: { type: 'video', path: 'a.mp4' } },
      { body: 'x', anchor: { type: 'image', path: 'a.png', x: 'left', y: 0 } },
      { body: 'x', anchor: { type: 'markdown', path: 'a.md', lineStart: 3, lineEnd: 2, quote: '' } },
      { body: 'x', anchor: { type: 'pdf', path: 'a.pdf', page: 0, x: 0, y: 0 } },
      { body: 'x', anchor: 'top' },
      { body: 'x', authorKind: 'robot' },
    ];
    for (const body of bad) {
      const res = await t.api('POST', `/api/artifacts/${id}/comments`, body);
      expect(res.status).toBe(400);
      expect(((await res.json()) as ApiError).error.code).toBe('invalid_request');
    }
    expect((await t.api('POST', '/api/artifacts/zzzzzzzz/comments', { body: 'x' })).status).toBe(404);
  });

  test('every anchor type is stored without unknown fields', async () => {
    const target = (await t.publish({ 'a.md': 'x' }, { slug: 'anchors' })).artifact.id;
    const anchors = [
      { type: 'markdown', path: 'a.md', lineStart: 3, lineEnd: 5, quote: '인용' },
      { type: 'image', path: 'img/a.png', x: 0.1, y: 0.9 },
      { type: 'pdf', path: 'a.pdf', page: 2, x: 0.5, y: 0.5 },
      htmlAnchor,
    ] as const;
    for (const anchor of anchors) {
      const thread = await comment(target, { body: 'x', anchor: { ...anchor, extra: 'dropped' } as never });
      expect(thread.anchor).toEqual(anchor);
    }
  });
});

describe('inbox for agents', () => {
  let alpha: string;
  let beta: string;
  let gamma: string;
  const ids = (list: ThreadWithArtifact[]) => list.map((x) => x.body);
  const inbox = async (query = ''): Promise<ThreadWithArtifact[]> =>
    (await (await t.api('GET', `/api/comments${query}`)).json()) as ThreadWithArtifact[];

  beforeAll(async () => {
    alpha = (await t.publish({ 'a.md': 'x' }, { project: 'inbox-one', slug: 'alpha', title: '알파', source: { originalPath: '/repo/docs/a.md' } })).artifact.id;
    await t.publish({ 'a.md': 'y' }, { project: 'inbox-one', slug: 'alpha', title: '알파', source: { originalPath: '/repo/docs/a-v2.md' } });
    beta = (await t.publish({ 'b.md': 'x' }, { project: 'inbox-one', slug: 'beta', title: '베타' })).artifact.id;
    gamma = (await t.publish({ 'c.md': 'x' }, { project: 'inbox-two', slug: 'alpha', title: '감마' })).artifact.id;

    const a1 = await comment(alpha, { body: 'a1', version: 1 });
    await comment(alpha, { body: 'a1-reply', parentId: a1.id }, cli);
    await comment(alpha, { body: 'a2' });
    const b1 = await comment(beta, { body: 'b1' });
    await comment(gamma, { body: 'c1' });
    await t.api('PATCH', `/api/comments/${b1.id}`, { status: 'resolved' });
  });

  test('default: open threads, newest root first, with artifact context', async () => {
    const list = (await inbox()).filter((x) => x.artifact.project.startsWith('inbox-'));
    expect(ids(list)).toEqual(['c1', 'a2', 'a1']);
    const a1 = list[2]!;
    expect(a1.replies.map((r) => r.body)).toEqual(['a1-reply']);
    expect(a1.number).toBe(1);
    expect(a1.artifact).toEqual({
      id: alpha,
      project: 'inbox-one',
      slug: 'alpha',
      title: '알파',
      kind: 'markdown',
      latestVersion: 2,
      url: `${t.app}/a/${alpha}`,
      originalPath: '/repo/docs/a.md',
    });
    // originalPath follows the version the comment was written on.
    expect(list[1]!.artifact.originalPath).toBe('/repo/docs/a-v2.md');
    expect(list[0]!.artifact.originalPath).toBeNull();
  });

  test('filters: project, artifact id, artifact slug, status', async () => {
    expect(ids(await inbox('?project=inbox-one'))).toEqual(['a2', 'a1']);
    expect(ids(await inbox('?project=inbox-one&status=all'))).toEqual(['b1', 'a2', 'a1']);
    expect(ids(await inbox('?project=inbox-one&status=resolved'))).toEqual(['b1']);
    expect(ids(await inbox(`?artifact=${alpha}`))).toEqual(['a2', 'a1']);
    expect(ids(await inbox(`?artifact=${beta}&status=all`))).toEqual(['b1']);
    expect(ids(await inbox('?artifact=alpha'))).toEqual(['c1', 'a2', 'a1']);
    expect(ids(await inbox('?artifact=alpha&project=inbox-two'))).toEqual(['c1']);
    expect(ids(await inbox('?project=nope'))).toEqual([]);
    expect((await t.api('GET', '/api/comments?status=nope')).status).toBe(400);
  });

  test('project summaries count open threads', async () => {
    const projects = (await (await t.api('GET', '/api/projects')).json()) as ProjectSummary[];
    const one = projects.find((p) => p.slug === 'inbox-one');
    expect(one?.artifactCount).toBe(2);
    expect(one?.openCommentCount).toBe(2);
    expect(projects.find((p) => p.slug === 'inbox-two')?.openCommentCount).toBe(1);
    expect(new Date(one!.updatedAt).toISOString()).toBe(one!.updatedAt);
  });
});
