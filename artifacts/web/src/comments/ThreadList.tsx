import type { Thread } from '@artifact-server/shared';
import { Badge } from '@astryxdesign/core/Badge';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { HStack } from '@astryxdesign/core/HStack';
import { List, ListItem } from '@astryxdesign/core/List';
import { Text } from '@astryxdesign/core/Text';
import { Timestamp } from '@astryxdesign/core/Timestamp';
import { anchorSummary } from './anchorText.ts';
import type { ThreadFilter } from './types.ts';

/** Numbered mark of a thread. The same number shows on the pin. */
export function PinNumber({ thread }: { thread: Pick<Thread, 'number' | 'status'> }) {
  return <Badge variant={thread.status === 'open' ? 'blue' : 'neutral'} label={String(thread.number)} />;
}

/** Mark for a thread that was written on another version than the one on screen. */
export function VersionMark({ thread, viewedVersion }: { thread: Thread; viewedVersion: number | null }) {
  if (viewedVersion === null || thread.version === viewedVersion) return null;
  return <Badge variant="orange" label={`버전 ${thread.version}에서 남김`} />;
}

interface ThreadListProps {
  threads: Thread[];
  filter: ThreadFilter;
  viewedVersion: number | null;
  selectedId: number | null;
  onSelect: (thread: Thread) => void;
  /** Extra line for the empty state of open threads. */
  emptyHint?: string;
}

export function ThreadList({ threads, filter, viewedVersion, selectedId, onSelect, emptyHint }: ThreadListProps) {
  const visible = threads.filter((thread) => thread.status === filter);

  if (visible.length === 0) {
    return filter === 'open' ? (
      <EmptyState isCompact title="열린 댓글이 없어요" description={emptyHint} />
    ) : (
      <EmptyState isCompact title="해결한 댓글이 없어요" />
    );
  }

  return (
    <List density="compact" hasDividers edge="flush">
      {visible.map((thread) => {
        const last = thread.replies[thread.replies.length - 1];
        return (
          <ListItem
            key={thread.id}
            align="start"
            isSelected={thread.id === selectedId}
            onClick={() => onSelect(thread)}
            startContent={<PinNumber thread={thread} />}
            label={
              <Text maxLines={2} hasTruncateTooltip={false}>
                {thread.body}
              </Text>
            }
            description={
              <HStack gap={2} vAlign="center" wrap="wrap">
                <Text type="supporting" color="secondary">
                  {thread.authorName}
                </Text>
                {thread.authorKind === 'agent' ? <Badge variant="purple" label="에이전트" /> : null}
                <Timestamp value={thread.createdAt} format="relative_short" hasTooltip={false} />
                <Text type="supporting" color="secondary">
                  {anchorSummary(thread.anchor)}
                </Text>
                {thread.replies.length > 0 ? (
                  <Text type="supporting" color="secondary">
                    {`답글 ${thread.replies.length}개`}
                  </Text>
                ) : null}
                {last?.authorKind === 'agent' ? <Badge variant="purple" label="에이전트 답글" /> : null}
                <VersionMark thread={thread} viewedVersion={viewedVersion} />
              </HStack>
            }
          />
        );
      })}
    </List>
  );
}
