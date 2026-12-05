import { useMemo } from 'react';
import type { Thread } from '@artifact-server/shared';
import type { ApiClient } from '../api/client.ts';
import { useLiveQuery } from '../api/useLiveQuery.ts';
import type { ThreadActions } from './types.ts';

const NO_THREADS: Thread[] = [];

function upsert(list: Thread[] | undefined, thread: Thread): Thread[] {
  const current = list ?? [];
  const next = current.some((item) => item.id === thread.id)
    ? current.map((item) => (item.id === thread.id ? thread : item))
    : [...current, thread];
  return next.sort((a, b) => a.id - b.id);
}

/**
 * Threads of one artifact, all statuses, oldest root first.
 * It loads them again on focus and every 15 seconds.
 * `version` is the version the user looks at. New comments carry it.
 */
export function useThreads(client: ApiClient, artifactId: string | null, version: number | undefined) {
  const query = useLiveQuery<Thread[]>(artifactId === null ? null : `threads:${artifactId}`, () =>
    client.listThreads(artifactId ?? '', 'all'),
  );
  const { setData, refetch } = query;

  const actions = useMemo<ThreadActions>(() => {
    const id = artifactId ?? '';
    return {
      create: async (body, anchor) => {
        const thread = await client.createComment(id, { body, anchor, version });
        setData((list) => upsert(list, thread));
        return thread;
      },
      reply: async (threadId, body) => {
        const thread = await client.createComment(id, { body, parentId: threadId, version });
        setData((list) => upsert(list, thread));
        return thread;
      },
      setStatus: async (threadId, status) => {
        const thread = await client.updateComment(threadId, { status });
        setData((list) => upsert(list, thread));
        return thread;
      },
      remove: async (commentId) => {
        await client.deleteComment(commentId);
        // Pin numbers can change after a root is deleted. Ask the server.
        await refetch();
      },
    };
  }, [client, artifactId, version, setData, refetch]);

  return {
    threads: query.data ?? NO_THREADS,
    isLoading: query.isLoading,
    error: query.error,
    fetchCount: query.fetchCount,
    refetch,
    actions,
  };
}

export function countOpen(threads: Thread[]): number {
  return threads.reduce((count, thread) => count + (thread.status === 'open' ? 1 : 0), 0);
}
