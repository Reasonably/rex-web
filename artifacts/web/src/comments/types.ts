import type { Anchor, CommentStatus, Thread } from '@artifact-server/shared';

/** What the comment panel shows. The owner page keeps this state. */
export type PanelView =
  | { type: 'list' }
  | { type: 'thread'; id: number }
  /** New root comment. `anchor` is the draft pin, or null for a general comment. */
  | { type: 'compose'; anchor: Anchor | null };

export const LIST_VIEW: PanelView = { type: 'list' };

export type ThreadFilter = CommentStatus;

export interface ThreadActions {
  /** Posts a new root comment. */
  create: (body: string, anchor: Anchor | null) => Promise<Thread>;
  reply: (threadId: number, body: string) => Promise<Thread>;
  setStatus: (threadId: number, status: CommentStatus) => Promise<Thread>;
  /** Deletes a root with its replies, or one reply. */
  remove: (commentId: number) => Promise<void>;
}
