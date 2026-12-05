import { useState } from 'react';
import type { ReactNode } from 'react';
import type { Anchor, Comment, Thread } from '@artifact-server/shared';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Center } from '@astryxdesign/core/Center';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { HStack } from '@astryxdesign/core/HStack';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Layout, LayoutContent, LayoutFooter, LayoutHeader } from '@astryxdesign/core/Layout';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Spinner } from '@astryxdesign/core/Spinner';
import { StackItem } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { VStack } from '@astryxdesign/core/VStack';
import { errorMessage } from '../api/client.ts';
import { PlusIcon } from '../icons.tsx';
import { CommentItem } from './CommentItem.tsx';
import { AnchorInfo, Composer, ReplyBox } from './Composer.tsx';
import { ThreadList, VersionMark } from './ThreadList.tsx';
import { LIST_VIEW } from './types.ts';
import type { PanelView, ThreadActions, ThreadFilter } from './types.ts';
import { countOpen } from './useThreads.ts';

export interface CommentPanelProps {
  threads: Thread[];
  isLoading: boolean;
  error: Error | null;
  actions: ThreadActions;
  /** Version on screen. Threads of another version get a mark. Null turns the mark off. */
  viewedVersion: number | null;
  view: PanelView;
  onViewChange: (view: PanelView) => void;
  /** The user picked a thread in the list. The panel has already switched to that thread. */
  onPickThread?: (thread: Thread) => void;
  /** The user discarded the composer. The panel has already switched to the list. */
  onCancelCompose?: (anchor: Anchor | null) => void;
  /** A new root comment was saved. The panel has already switched to the list. */
  onSubmitted?: (thread: Thread) => void;
  /** Shows a close button when given. */
  onClose?: () => void;
  /** Extra line for the empty list. It tells the user how to add a pin on this screen. */
  emptyHint?: string;
  /** 'fill' takes the height of the container and pins header and footer. 'auto' grows with the content. */
  height?: 'fill' | 'auto';
}

/**
 * Comment panel body: thread list, thread detail, and composer.
 * The owner decides the surface: bottom sheet, side panel, or the whole iframe.
 */
export function CommentPanel({
  threads,
  isLoading,
  error,
  actions,
  viewedVersion,
  view,
  onViewChange,
  onPickThread,
  onCancelCompose,
  onSubmitted,
  onClose,
  emptyHint,
  height = 'fill',
}: CommentPanelProps) {
  const [filter, setFilter] = useState<ThreadFilter>('open');
  const [pendingDelete, setPendingDelete] = useState<Comment | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const showToast = useToast();

  const openCount = countOpen(threads);
  const resolvedCount = threads.length - openCount;
  const thread = view.type === 'thread' ? (threads.find((item) => item.id === view.id) ?? null) : null;

  const run = async <T,>(task: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await task();
    } catch (cause) {
      showToast({ type: 'error', body: errorMessage(cause) });
      return undefined;
    }
  };

  const closeButton = onClose ? (
    <IconButton label="댓글 닫기" variant="ghost" icon={<Icon icon="close" />} onClick={onClose} />
  ) : null;

  const confirmDelete = async () => {
    const target = pendingDelete;
    if (target === null) return;
    setIsDeleting(true);
    const done = await run(async () => {
      await actions.remove(target.id);
      return true;
    });
    setIsDeleting(false);
    setPendingDelete(null);
    if (done && target.parentId === null) onViewChange(LIST_VIEW);
  };

  let header: ReactNode;
  let content: ReactNode;
  let footer: ReactNode = null;

  if (view.type === 'compose') {
    const cancel = () => {
      onViewChange(LIST_VIEW);
      onCancelCompose?.(view.anchor);
    };
    header = (
      <HStack gap={2} vAlign="center">
        <StackItem size="fill">
          <Text as="h2" type="large" weight="semibold">
            {view.anchor === null ? '새 댓글' : '새 핀 댓글'}
          </Text>
        </StackItem>
        <IconButton label="댓글 쓰기 취소" variant="ghost" icon={<Icon icon="close" />} onClick={cancel} />
      </HStack>
    );
    content = (
      <Composer
        key={JSON.stringify(view.anchor)}
        anchor={view.anchor}
        onCancel={cancel}
        onSubmit={async (body) => {
          const created = await run(() => actions.create(body, view.anchor));
          if (!created) return;
          setFilter('open');
          onViewChange(LIST_VIEW);
          onSubmitted?.(created);
        }}
      />
    );
  } else if (view.type === 'thread') {
    header = (
      <HStack gap={1} vAlign="center">
        <IconButton
          label="댓글 목록으로"
          variant="ghost"
          icon={<Icon icon="chevronLeft" />}
          onClick={() => onViewChange(LIST_VIEW)}
        />
        <StackItem size="fill">
          <HStack gap={2} vAlign="center">
            <Text as="h2" type="large" weight="semibold">
              {thread ? `${thread.number}번 댓글` : '댓글'}
            </Text>
            {thread?.status === 'resolved' ? <Badge variant="success" label="해결" /> : null}
          </HStack>
        </StackItem>
        {thread ? (
          <Button
            size="sm"
            label={thread.status === 'open' ? '해결' : '다시 열기'}
            icon={thread.status === 'open' ? <Icon icon="check" /> : undefined}
            clickAction={async () => {
              await run(() => actions.setStatus(thread.id, thread.status === 'open' ? 'resolved' : 'open'));
            }}
          />
        ) : null}
        {closeButton}
      </HStack>
    );
    if (thread) {
      content = (
        <VStack gap={3}>
          <HStack gap={2} vAlign="start" wrap="wrap">
            <StackItem size="fill">
              <AnchorInfo anchor={thread.anchor} />
            </StackItem>
            <VersionMark thread={thread} viewedVersion={viewedVersion} />
          </HStack>
          <CommentItem comment={thread} onDelete={() => setPendingDelete(thread)} />
          {thread.replies.map((reply) => (
            <CommentItem key={reply.id} comment={reply} onDelete={() => setPendingDelete(reply)} />
          ))}
        </VStack>
      );
      footer = (
        <ReplyBox
          key={thread.id}
          isResolved={thread.status === 'resolved'}
          onSubmit={async (body) => {
            const updated = await run(() => actions.reply(thread.id, body));
            return updated !== undefined;
          }}
        />
      );
    } else if (isLoading) {
      content = (
        <Center>
          <Spinner aria-label="댓글을 불러오는 중" />
        </Center>
      );
    } else {
      content = (
        <EmptyState
          isCompact
          title="이 댓글을 찾지 못했어요"
          description="댓글이 삭제되었을 수 있어요."
          actions={<Button label="댓글 목록으로" onClick={() => onViewChange(LIST_VIEW)} />}
        />
      );
    }
  } else {
    header = (
      <HStack gap={2} vAlign="center">
        <StackItem size="fill">
          <Text as="h2" type="large" weight="semibold">
            댓글
          </Text>
        </StackItem>
        <Button
          size="sm"
          label="댓글 쓰기"
          icon={<Icon icon={PlusIcon} />}
          onClick={() => onViewChange({ type: 'compose', anchor: null })}
        />
        {closeButton}
      </HStack>
    );
    content = (
      <VStack gap={3}>
        <SegmentedControl
          label="댓글 상태"
          size="sm"
          layout="fill"
          value={filter}
          onChange={(value) => setFilter(value === 'resolved' ? 'resolved' : 'open')}
        >
          <SegmentedControlItem value="open" label={`열린 댓글 ${openCount}`} />
          <SegmentedControlItem value="resolved" label={`해결한 댓글 ${resolvedCount}`} />
        </SegmentedControl>
        {error && threads.length === 0 ? (
          <Banner status="error" title="댓글을 불러오지 못했어요" description={errorMessage(error)} />
        ) : isLoading ? (
          <Center>
            <Spinner aria-label="댓글을 불러오는 중" />
          </Center>
        ) : (
          <ThreadList
            threads={threads}
            filter={filter}
            viewedVersion={viewedVersion}
            selectedId={null}
            emptyHint={emptyHint}
            onSelect={(picked) => {
              onViewChange({ type: 'thread', id: picked.id });
              onPickThread?.(picked);
            }}
          />
        )}
      </VStack>
    );
  }

  const isRootDelete = pendingDelete !== null && pendingDelete.parentId === null;

  return (
    <>
      <Layout
        height={height}
        padding={3}
        header={
          <LayoutHeader hasDivider paddingBlockEnd={2}>
            {header}
          </LayoutHeader>
        }
        content={
          <LayoutContent padding={3} isScrollable={height === 'fill'}>
            {content}
          </LayoutContent>
        }
        footer={
          footer ? (
            <LayoutFooter hasDivider>
              <VStack paddingBlockStart={3}>{footer}</VStack>
            </LayoutFooter>
          ) : undefined
        }
      />
      <AlertDialog
        isOpen={pendingDelete !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen && !isDeleting) setPendingDelete(null);
        }}
        title={isRootDelete ? '댓글을 삭제할까요?' : '답글을 삭제할까요?'}
        description={
          isRootDelete ? '이 댓글과 답글을 모두 삭제해요. 되돌릴 수 없어요.' : '이 답글을 삭제해요. 되돌릴 수 없어요.'
        }
        actionLabel="삭제"
        cancelLabel="취소"
        isActionLoading={isDeleting}
        onAction={confirmDelete}
      />
    </>
  );
}
