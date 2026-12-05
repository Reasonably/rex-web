import { useEffect, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import type { ArtifactSummary } from '@artifact-server/shared';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Center } from '@astryxdesign/core/Center';
import { Code } from '@astryxdesign/core/Code';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { Icon } from '@astryxdesign/core/Icon';
import { Layout, LayoutContent, LayoutHeader } from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import type { DropdownMenuOption } from '@astryxdesign/core/DropdownMenu';
import { Selector } from '@astryxdesign/core/Selector';
import { Spinner } from '@astryxdesign/core/Spinner';
import { StackItem } from '@astryxdesign/core/Stack';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { Timestamp } from '@astryxdesign/core/Timestamp';
import { useToast } from '@astryxdesign/core/Toast';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { VStack } from '@astryxdesign/core/VStack';
import { api, errorMessage } from '../api/client.ts';
import { useLiveQuery } from '../api/useLiveQuery.ts';
import { PageShell } from '../components/PageShell.tsx';
import { rememberFeedSearch } from '../feedState.ts';
import { ARTIFACT_KINDS, artifactPath, formatBytes, isArtifactKind, kindLabel } from '../format.ts';
import { ArchiveIcon, CommentIcon, TrashIcon } from '../icons.tsx';

const ALL = '__all__';

function ArtifactRow({
  artifact,
  onArchive,
  onDelete,
}: {
  artifact: ArtifactSummary;
  onArchive: (artifact: ArtifactSummary) => void;
  onDelete: (artifact: ArtifactSummary) => void;
}) {
  const navigate = useNavigate();
  const isHtml = artifact.kind === 'html';
  const items: DropdownMenuOption[] = [
    ...(isHtml
      ? [
          {
            label: '버전과 댓글 보기',
            icon: 'info' as const,
            onClick: () => navigate(artifactPath(artifact.id, undefined, { info: true })),
          },
        ]
      : []),
    {
      label: artifact.archived ? '보관 해제' : '보관',
      icon: ArchiveIcon,
      onClick: () => onArchive(artifact),
    },
    { label: '삭제', icon: TrashIcon, variant: 'destructive', onClick: () => onDelete(artifact) },
  ];

  return (
    <ListItem
      // Kind html needs a full page load. The server redirects it to the content origin.
      href={artifactPath(artifact.id)}
      target={isHtml ? '_self' : undefined}
      align="start"
      label={
        <HStack gap={1.5} vAlign="center">
          {artifact.unseen ? <StatusDot variant="accent" label="새 아티팩트" /> : null}
          <Text weight={artifact.unseen ? 'semibold' : 'medium'} maxLines={2} hasTruncateTooltip={false}>
            {artifact.title}
          </Text>
        </HStack>
      }
      description={
        <HStack gap={2} vAlign="center" wrap="wrap">
          <Badge label={kindLabel(artifact.kind)} />
          <Text type="supporting" color="secondary">
            {artifact.project}
          </Text>
          {artifact.latest.agent ? (
            <Text type="supporting" color="secondary">
              {artifact.latest.agent}
            </Text>
          ) : null}
          <Text type="supporting" color="secondary">{`v${artifact.latestVersion}`}</Text>
          <Timestamp value={artifact.updatedAt} format="relative_short" hasTooltip={false} />
          {artifact.archived ? <Badge variant="orange" label="보관됨" /> : null}
          {artifact.awaitingAnswer ? <Badge variant="warning" label="답변 필요" /> : null}
          {artifact.latest.hasForm && !artifact.awaitingAnswer ? <Badge variant="success" label="답변함" /> : null}
        </HStack>
      }
      endContent={
        <HStack gap={1} vAlign="center">
          {artifact.openCommentCount > 0 ? (
            <HStack gap={1} vAlign="center">
              <Icon icon={CommentIcon} size="sm" color="accent" label="열린 댓글" />
              <Text type="supporting" weight="semibold" hasTabularNumbers>
                {artifact.openCommentCount}
              </Text>
            </HStack>
          ) : null}
          <MoreMenu size="sm" label={`${artifact.title} 메뉴`} alignment="end" items={items} />
        </HStack>
      }
    />
  );
}

export default function FeedPage() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const showToast = useToast();
  const [pendingDelete, setPendingDelete] = useState<ArtifactSummary | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const project = params.get('project') ?? '';
  const kindParam = params.get('kind');
  const kind = isArtifactKind(kindParam) ? kindParam : undefined;
  const showArchived = params.get('archived') === '1';
  const hasFilter = project !== '' || kind !== undefined;

  useEffect(() => {
    rememberFeedSearch(location.search);
  }, [location.search]);

  const list = useLiveQuery<ArtifactSummary[]>(
    `artifacts:${project}:${kind ?? ''}:${showArchived ? 'all' : '0'}`,
    () =>
      api.listArtifacts({
        project: project || undefined,
        kind,
        archived: showArchived ? 'all' : '0',
      }),
    { keepPrevious: true },
  );
  const projects = useLiveQuery('projects', api.listProjects);
  const stats = useLiveQuery('stats', api.getStats);

  const setFilter = (name: 'project' | 'kind' | 'archived', value: string | null) => {
    const next = new URLSearchParams(params);
    if (value === null || value === '') next.delete(name);
    else next.set(name, value);
    setParams(next, { replace: true });
  };

  const refreshAll = () => {
    void list.refetch();
    void projects.refetch();
    void stats.refetch();
  };

  const toggleArchive = async (artifact: ArtifactSummary) => {
    try {
      await api.updateArtifact(artifact.id, { archived: !artifact.archived });
      showToast({ body: artifact.archived ? '보관을 해제했어요.' : '보관했어요.' });
      refreshAll();
    } catch (cause) {
      showToast({ type: 'error', body: errorMessage(cause) });
    }
  };

  const confirmDelete = async () => {
    if (pendingDelete === null) return;
    setIsDeleting(true);
    try {
      await api.deleteArtifact(pendingDelete.id);
      showToast({ body: '삭제했어요.' });
      refreshAll();
    } catch (cause) {
      showToast({ type: 'error', body: errorMessage(cause) });
    } finally {
      setIsDeleting(false);
      setPendingDelete(null);
    }
  };

  // The server sorts by updatedAt. Sort again, so a stale cache cannot break the order.
  const artifacts = [...(list.data ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  const projectSlugs = (projects.data ?? []).map((item) => item.slug);
  if (project !== '' && !projectSlugs.includes(project)) projectSlugs.unshift(project);
  const projectOptions = [
    { value: ALL, label: '모든 프로젝트' },
    ...projectSlugs.map((slug) => ({ value: slug, label: slug })),
  ];
  const kindOptions = [
    { value: ALL, label: '모든 종류' },
    ...ARTIFACT_KINDS.map((value) => ({ value, label: kindLabel(value) })),
  ];

  let body;
  if (list.data === undefined && list.error) {
    body = (
      <Banner
        status="error"
        title="아티팩트 목록을 불러오지 못했어요"
        description={errorMessage(list.error)}
        endContent={<Button label="다시 시도" size="sm" onClick={() => void list.refetch()} />}
      />
    );
  } else if (list.data === undefined) {
    body = (
      <Center minHeight={160}>
        <Spinner aria-label="아티팩트 목록을 불러오는 중" />
      </Center>
    );
  } else if (artifacts.length === 0 && hasFilter) {
    body = (
      <EmptyState
        title="조건에 맞는 아티팩트가 없어요"
        description="필터를 바꾸거나 지워요."
        actions={
          <Button
            label="필터 지우기"
            onClick={() => setParams(showArchived ? { archived: '1' } : {}, { replace: true })}
          />
        }
      />
    );
  } else if (artifacts.length === 0) {
    body = (
      <EmptyState
        title="아직 아티팩트가 없어요"
        description="에이전트가 artifact 명령으로 문서, 시안, 이미지, PDF, APK를 올리면 여기에 보여요. 에이전트에게 결과물을 아티팩트 서버에 올리라고 말해요."
        actions={<Code>artifact publish docs/plan.md</Code>}
      />
    );
  } else {
    body = (
      <List density="compact" hasDividers edge="outset">
        {artifacts.map((artifact) => (
          <ArtifactRow
            key={artifact.id}
            artifact={artifact}
            onArchive={toggleArchive}
            onDelete={setPendingDelete}
          />
        ))}
      </List>
    );
  }

  return (
    <PageShell>
      <Layout
        contentWidth={760}
        padding={4}
        header={
          <LayoutHeader hasDivider>
            <VStack gap={3}>
              <Heading level={1}>아티팩트</Heading>
              <HStack gap={2} vAlign="center">
                <StackItem size="fill">
                  <Selector
                    label="프로젝트"
                    isLabelHidden
                    size="sm"
                    width="100%"
                    presentation="adaptive"
                    options={projectOptions}
                    value={project === '' ? ALL : project}
                    onChange={(value) => setFilter('project', value === ALL ? null : value)}
                  />
                </StackItem>
                <StackItem size="fill">
                  <Selector
                    label="종류"
                    isLabelHidden
                    size="sm"
                    width="100%"
                    presentation="adaptive"
                    options={kindOptions}
                    value={kind ?? ALL}
                    onChange={(value) => setFilter('kind', value === ALL ? null : value)}
                  />
                </StackItem>
                <ToggleButton
                  label={showArchived ? '보관한 아티팩트 숨기기' : '보관한 아티팩트 보기'}
                  size="sm"
                  isIconOnly
                  icon={<Icon icon={ArchiveIcon} />}
                  isPressed={showArchived}
                  onPressedChange={(isPressed) => setFilter('archived', isPressed ? '1' : null)}
                />
              </HStack>
            </VStack>
          </LayoutHeader>
        }
        content={
          <LayoutContent>
            <VStack gap={4}>
              {list.data !== undefined && list.error ? (
                <Banner status="warning" title="목록을 새로 고치지 못했어요" description={errorMessage(list.error)} />
              ) : null}
              {body}
              {stats.data ? (
                <Text type="supporting" color="secondary" justify="center" display="block">
                  {`아티팩트 ${stats.data.artifactCount}개, 버전 ${stats.data.versionCount}개, 총 ${formatBytes(stats.data.totalBytes)}`}
                </Text>
              ) : null}
            </VStack>
          </LayoutContent>
        }
      />
      <AlertDialog
        isOpen={pendingDelete !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen && !isDeleting) setPendingDelete(null);
        }}
        title="아티팩트를 삭제할까요?"
        description={`${pendingDelete?.title ?? '이 아티팩트'}의 모든 버전과 댓글을 삭제해요. 되돌릴 수 없어요.`}
        actionLabel="삭제"
        cancelLabel="취소"
        isActionLoading={isDeleting}
        onAction={confirmDelete}
      />
    </PageShell>
  );
}
