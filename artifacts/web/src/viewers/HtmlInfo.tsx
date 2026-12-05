import type { ArtifactDetail, VersionInfo } from '@artifact-server/shared';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { Icon } from '@astryxdesign/core/Icon';
import { List, ListItem } from '@astryxdesign/core/List';
import { StackItem } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { Timestamp } from '@astryxdesign/core/Timestamp';
import { VStack } from '@astryxdesign/core/VStack';
import { ThreadList } from '../comments/ThreadList.tsx';
import { SubmissionList } from './SubmissionList.tsx';
import { ReadingColumn } from '../components/ReadingColumn.tsx';
import { artifactPath, contentUrl, encodePath, formatBytes } from '../format.ts';
import { PlusIcon } from '../icons.tsx';
import type { ViewerProps } from './types.ts';

export interface HtmlInfoProps extends ViewerProps {
  /** Opens the composer for a general comment. */
  onComposeGeneral?: () => void;
}

/** Entry page URL of another version. contentBase ends with "/<version>/". */
function versionEntryUrl(artifact: ArtifactDetail, version: VersionInfo): string {
  // A version of another kind opens in the app viewer.
  if (version.kind !== 'html') return artifactPath(artifact.id, version.number);
  const base = artifact.contentBase.replace(/[^/]+\/$/, `${version.number}/`);
  return `${base}${encodePath(version.entry)}`;
}

/**
 * Info screen for kind html. The page itself opens on the content origin, where the toolbar handles pins.
 * This screen lists the versions and the general comments.
 */
export default function HtmlInfo({ artifact, threads, onSelectThread, selectedThreadId, onComposeGeneral }: HtmlInfoProps) {
  const viewed = artifact.versions.find((item) => item.number === artifact.version) ?? artifact.latest;
  const general = threads.filter((thread) => thread.anchor === null);
  const pinCount = threads.length - general.length;

  return (
    <ReadingColumn gap={5}>
      <VStack gap={3}>
        <VStack gap={1}>
          <Heading level={2}>{artifact.title}</Heading>
          {artifact.description ? <Text color="secondary">{artifact.description}</Text> : null}
        </VStack>
        <Button
          label={`버전 ${viewed.number} 페이지 열기`}
          variant="primary"
          size="lg"
          href={contentUrl(artifact, viewed.entry)}
          target="_self"
        />
        <Text type="supporting" color="secondary">
          페이지 구석의 둥근 버튼으로 핀 댓글을 남겨요.
        </Text>
      </VStack>

      <List density="compact" hasDividers edge="flush" header="버전">
        {artifact.versions.map((version) => (
          <ListItem
            key={version.number}
            href={versionEntryUrl(artifact, version)}
            target="_self"
            label={
              <HStack gap={2} vAlign="center">
                <Text weight="semibold">{`v${version.number}`}</Text>
                {version.number === artifact.latestVersion ? <Badge variant="blue" label="최신" /> : null}
              </HStack>
            }
            description={
              <VStack gap={0.5}>
                {version.note ? (
                  <Text type="supporting" maxLines={2} hasTruncateTooltip={false}>
                    {version.note}
                  </Text>
                ) : null}
                <HStack gap={2} vAlign="center" wrap="wrap">
                  {version.agent ? (
                    <Text type="supporting" color="secondary">
                      {version.agent}
                    </Text>
                  ) : null}
                  <Timestamp value={version.createdAt} format="relative_short" hasTooltip={false} />
                  <Text type="supporting" color="secondary">
                    {`파일 ${version.fileCount}개, ${formatBytes(version.totalSize)}`}
                  </Text>
                </HStack>
              </VStack>
            }
            endContent={<Icon icon="chevronRight" size="sm" color="secondary" />}
          />
        ))}
      </List>

      <SubmissionList artifactId={artifact.id} version={viewed.number} hasForm={viewed.hasForm} />

      <VStack gap={2}>
        <HStack gap={2} vAlign="center">
          <StackItem size="fill">
            <Heading level={3}>일반 댓글</Heading>
          </StackItem>
          {onComposeGeneral ? (
            <Button size="sm" label="댓글 쓰기" icon={<Icon icon={PlusIcon} />} onClick={onComposeGeneral} />
          ) : null}
        </HStack>
        {general.length === 0 ? (
          <Text color="secondary">아직 일반 댓글이 없어요.</Text>
        ) : (
          <ThreadList
              threads={general}
              filter="open"
              viewedVersion={artifact.version}
              selectedId={selectedThreadId}
              onSelect={(thread) => onSelectThread(thread.id)}
              emptyHint="해결한 댓글은 댓글 패널에서 볼 수 있어요."
          />
        )}
        {pinCount > 0 ? (
          <Text type="supporting" color="secondary">
            {`핀 댓글 ${pinCount}개는 페이지와 댓글 패널에서 볼 수 있어요.`}
          </Text>
        ) : null}
      </VStack>
    </ReadingColumn>
  );
}
