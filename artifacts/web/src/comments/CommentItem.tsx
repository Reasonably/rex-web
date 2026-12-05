import type { Comment } from '@artifact-server/shared';
import { Badge } from '@astryxdesign/core/Badge';
import { Card } from '@astryxdesign/core/Card';
import { HStack } from '@astryxdesign/core/HStack';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { StackItem } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { Timestamp } from '@astryxdesign/core/Timestamp';
import { VStack } from '@astryxdesign/core/VStack';
import { TrashIcon } from '../icons.tsx';

/** Comment text. It keeps the line breaks the author typed. */
export function BodyText({ body }: { body: string }) {
  const lines = body.split('\n');
  return (
    <VStack gap={0}>
      {lines.map((line, index) => (
        <Text key={index} display="block" wordBreak="break-word">
          {line === '' ? ' ' : line}
        </Text>
      ))}
    </VStack>
  );
}

export function AuthorLine({ comment }: { comment: Comment }) {
  const isAgent = comment.authorKind === 'agent';
  return (
    <HStack gap={2} vAlign="center" wrap="wrap">
      <Text weight="semibold">{comment.authorName}</Text>
      {isAgent ? <Badge variant="purple" label="에이전트" /> : null}
      <Timestamp value={comment.createdAt} format="relative_short" hasTooltip={false} />
    </HStack>
  );
}

interface CommentItemProps {
  comment: Comment;
  /** Shows a menu with a delete action when given. */
  onDelete?: () => void;
}

/**
 * One comment or reply.
 * An agent comment sits on a muted card with an agent badge. A user comment sits on a plain card.
 */
export function CommentItem({ comment, onDelete }: CommentItemProps) {
  const isAgent = comment.authorKind === 'agent';
  return (
    <Card variant={isAgent ? 'muted' : 'default'} padding={3}>
      <VStack gap={1.5}>
        <HStack gap={2} vAlign="center">
          <StackItem size="fill">
            <AuthorLine comment={comment} />
          </StackItem>
          {onDelete ? (
            <MoreMenu
              size="sm"
              label="댓글 메뉴"
              alignment="end"
              items={[
                {
                  label: '삭제',
                  variant: 'destructive',
                  icon: TrashIcon,
                  onClick: onDelete,
                },
              ]}
            />
          ) : null}
        </HStack>
        <BodyText body={comment.body} />
      </VStack>
    </Card>
  );
}
