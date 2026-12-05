import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { List, ListItem } from '@astryxdesign/core/List';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import { ReadingColumn } from '../components/ReadingColumn.tsx';
import { contentUrl, formatBytes } from '../format.ts';
import { DownloadIcon, FileIcon } from '../icons.tsx';
import type { ViewerProps } from './types.ts';

/** Fallback for kinds without a preview: a file list with sizes and download links. */
export default function OtherViewer({ artifact }: ViewerProps) {
  const version = artifact.versions.find((item) => item.number === artifact.version) ?? artifact.latest;
  const total = artifact.files.reduce((sum, file) => sum + file.size, 0);

  return (
    <ReadingColumn gap={4}>
      <VStack gap={1}>
        <Heading level={2}>{artifact.title}</Heading>
        {artifact.description ? <Text color="secondary">{artifact.description}</Text> : null}
        <Text color="secondary">이 종류는 미리보기가 없어요. 파일을 내려받아서 확인해요.</Text>
      </VStack>

      <Button
        label="시작 파일 내려받기"
        variant="primary"
        icon={<Icon icon={DownloadIcon} />}
        href={contentUrl(artifact, version.entry, { download: true })}
        target="_self"
      />

      <List
        density="compact"
        hasDividers
        edge="flush"
        header={`파일 ${artifact.files.length}개, 총 ${formatBytes(total)}`}
      >
        {artifact.files.map((file) => (
          <ListItem
            key={file.path}
            startContent={<Icon icon={FileIcon} size="sm" color="secondary" />}
            label={
              <Text wordBreak="break-all" maxLines={2} hasTruncateTooltip={false}>
                {file.path}
              </Text>
            }
            description={`${formatBytes(file.size)}, ${file.mime}`}
            endContent={
              <IconButton
                label={`${file.path} 내려받기`}
                variant="ghost"
                size="sm"
                icon={<Icon icon={DownloadIcon} />}
                href={contentUrl(artifact, file.path, { download: true })}
                target="_self"
              />
            }
          />
        ))}
      </List>
    </ReadingColumn>
  );
}
