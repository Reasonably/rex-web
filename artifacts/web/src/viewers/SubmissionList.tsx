import type { AnswerValue, Submission } from '@artifact-server/shared';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { List, ListItem } from '@astryxdesign/core/List';
import { Text } from '@astryxdesign/core/Text';
import { Timestamp } from '@astryxdesign/core/Timestamp';
import { VStack } from '@astryxdesign/core/VStack';
import { api } from '../api/client.ts';
import { BodyText } from '../comments/CommentItem.tsx';
import { useLiveQuery } from '../api/useLiveQuery.ts';

export interface SubmissionListProps {
  artifactId: string;
  version: number;
  /** True when the version on screen holds a form. */
  hasForm: boolean;
}

function answerText(value: AnswerValue): string {
  if (value === null) return '고르지 않았어요';
  if (Array.isArray(value)) return value.length === 0 ? '고르지 않았어요' : value.join(', ');
  return value === '' ? '비어 있어요' : value;
}

function SubmissionBlock({ submission }: { submission: Submission }) {
  const entries = Object.entries(submission.answers);
  return (
    <List
      density="compact"
      hasDividers
      edge="flush"
      header={
        <HStack gap={2} vAlign="center" wrap="wrap">
          <Text weight="semibold">{`폼 ${submission.form}`}</Text>
          <Timestamp value={submission.createdAt} format="relative_short" hasTooltip={false} />
        </HStack>
      }
    >
      {entries.length === 0 ? (
        <ListItem label={<Text color="secondary">답변 항목이 없어요.</Text>} />
      ) : (
        entries.map(([name, value]) => (
          <ListItem
            key={name}
            label={
              <Text type="supporting" color="secondary" wordBreak="break-all">
                {name}
              </Text>
            }
            description={
              <BodyText body={answerText(value)} />
            }
          />
        ))
      )}
    </List>
  );
}

/**
 * Newest answers of each form on one version of an HTML artifact.
 * The user sends them in the page. The agent reads them with the CLI.
 */
export function SubmissionList({ artifactId, version, hasForm }: SubmissionListProps) {
  const { data } = useLiveQuery(`submissions:${artifactId}:${version}`, () =>
    api.listSubmissions(artifactId, { version, latestOnly: true }),
  );
  const submissions = data ?? [];
  if (!hasForm && submissions.length === 0) return null;

  return (
    <VStack gap={2}>
      <Heading level={3}>제출한 답변</Heading>
      {submissions.length === 0 ? (
        <Text color="secondary">아직 답변을 제출하지 않았어요. 페이지를 열고 폼을 제출해요.</Text>
      ) : (
        submissions.map((submission) => <SubmissionBlock key={submission.id} submission={submission} />)
      )}
    </VStack>
  );
}
