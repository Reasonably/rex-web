import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import type { ComponentType } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { Anchor, ArtifactDetail, ArtifactKind, Thread } from '@artifact-server/shared';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { BottomSheet } from '@astryxdesign/core/BottomSheet';
import { Button } from '@astryxdesign/core/Button';
import { Center } from '@astryxdesign/core/Center';
import { HStack } from '@astryxdesign/core/HStack';
import { useMediaQuery } from '@astryxdesign/core/hooks';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Layout, LayoutContent, LayoutHeader, LayoutPanel } from '@astryxdesign/core/Layout';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { Selector } from '@astryxdesign/core/Selector';
import { Spinner } from '@astryxdesign/core/Spinner';
import { StackItem } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { VStack } from '@astryxdesign/core/VStack';
import { ApiRequestError, api, errorMessage } from '../api/client.ts';
import { useLiveQuery } from '../api/useLiveQuery.ts';
import { PageShell } from '../components/PageShell.tsx';
import { CommentPanel } from '../comments/CommentPanel.tsx';
import { LIST_VIEW } from '../comments/types.ts';
import type { PanelView } from '../comments/types.ts';
import { countOpen, useThreads } from '../comments/useThreads.ts';
import { feedPath } from '../feedState.ts';
import { artifactPath, contentUrl } from '../format.ts';
import { ArchiveIcon, CommentIcon, DownloadIcon, PinIcon, TrashIcon } from '../icons.tsx';
import ApkViewer from '../viewers/ApkViewer.tsx';
import HtmlInfo from '../viewers/HtmlInfo.tsx';
import OtherViewer from '../viewers/OtherViewer.tsx';
import type { ViewerProps } from '../viewers/types.ts';
import NotFoundPage from './NotFoundPage.tsx';

// The heavy viewers load on demand, so the feed does not pay for pdf.js or the Markdown renderer.
const VIEWERS: Record<Exclude<ArtifactKind, 'html'>, ComponentType<ViewerProps>> = {
  markdown: lazy(() => import('../viewers/MarkdownViewer.tsx')),
  image: lazy(() => import('../viewers/ImageViewer.tsx')),
  pdf: lazy(() => import('../viewers/PdfViewer.tsx')),
  apk: ApkViewer,
  other: OtherViewer,
};

/** Kinds whose viewer makes anchors. The other kinds take general comments only. */
const PIN_KINDS: ArtifactKind[] = ['markdown', 'image', 'pdf'];

const WIDE_QUERY = '(min-width: 768px)';

function Loading({ label }: { label: string }) {
  return (
    <Center height="100%" minHeight={160}>
      <Spinner aria-label={label} />
    </Center>
  );
}

export default function ArtifactPage() {
  const { id = '', n } = useParams();
  const navigate = useNavigate();
  const showToast = useToast();
  const isWide = useMediaQuery(WIDE_QUERY);

  const requested = n !== undefined && /^\d+$/.test(n) ? Number(n) : undefined;
  // Without a version in the URL the page stays on the version of the first load.
  // A newer version shows a banner, so the content does not change under the user.
  const stickyVersion = useRef<number | undefined>(undefined);

  const query = useLiveQuery<ArtifactDetail>(
    `artifact:${id}:${requested ?? 'auto'}`,
    async () => {
      const detail = await api.getArtifact(id, requested ?? stickyVersion.current);
      if (requested === undefined) stickyVersion.current = detail.version;
      return detail;
    },
    { keepPrevious: true },
  );
  const detail = query.data;

  const { threads, isLoading: threadsLoading, error: threadsError, actions } = useThreads(api, id, detail?.version);

  const [commentMode, setCommentMode] = useState(false);
  const [isPanelOpen, setIsPanelOpen] = useState(false);
  const [view, setView] = useState<PanelView>(LIST_VIEW);
  const [selectedThreadId, setSelectedThreadId] = useState<number | null>(null);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  // Mark as seen once per latest version, and only while the latest version is on screen.
  const seenVersion = useRef<number | null>(null);
  useEffect(() => {
    if (!detail || !detail.unseen) return;
    if (detail.version !== detail.latestVersion) return;
    if (seenVersion.current === detail.latestVersion) return;
    seenVersion.current = detail.latestVersion;
    api.markSeen(detail.id).catch(() => {
      seenVersion.current = null;
    });
  }, [detail]);

  useEffect(() => {
    if (detail) document.title = `${detail.title} - 아티팩트`;
    return () => {
      document.title = '아티팩트';
    };
  }, [detail]);

  if (!detail) {
    if (query.error instanceof ApiRequestError && query.error.isNotFound) {
      return (
        <NotFoundPage
          title="아티팩트를 찾지 못했어요"
          description="삭제한 아티팩트이거나 주소가 잘못됐어요. 버전 번호도 확인해요."
        />
      );
    }
    return (
      <PageShell>
        {query.error ? (
          <Banner
            status="error"
            container="section"
            title="아티팩트를 불러오지 못했어요"
            description={errorMessage(query.error)}
            endContent={<Button label="다시 시도" size="sm" onClick={() => void query.refetch()} />}
          />
        ) : (
          <Loading label="아티팩트를 불러오는 중" />
        )}
      </PageShell>
    );
  }

  const viewed = detail.versions.find((item) => item.number === detail.version) ?? detail.latest;
  // Versions of one artifact can differ in kind. The viewer follows the version on screen.
  const kind = viewed.kind;
  const isHtml = kind === 'html';
  const canPin = PIN_KINDS.includes(kind);
  const openCount = countOpen(threads);
  const draftAnchor = view.type === 'compose' ? view.anchor : null;

  const goToVersion = (version: number) => {
    stickyVersion.current = undefined;
    const target = detail.versions.find((item) => item.number === version);
    // Without ?info=1 a reload of an html version would leave the app for the content origin.
    navigate(artifactPath(detail.id, version, { info: target?.kind === 'html' }), { replace: true });
  };

  const closePanel = () => {
    setIsPanelOpen(false);
    setView(LIST_VIEW);
    setSelectedThreadId(null);
  };

  const changeView = (next: PanelView) => {
    setView(next);
    if (next.type !== 'thread') setSelectedThreadId(null);
  };

  const changeCommentMode = (isOn: boolean) => {
    setCommentMode(isOn);
    if (!isOn) return;
    if (view.type === 'compose') setView(LIST_VIEW);
    // On a phone the sheet covers the content. Close it, so the user can pick a spot.
    if (!isWide) closePanel();
  };

  const handleCreateAnchor = (anchor: Anchor) => {
    setCommentMode(false);
    setSelectedThreadId(null);
    setView({ type: 'compose', anchor });
    setIsPanelOpen(true);
  };

  const handleSelectThread = (threadId: number) => {
    setSelectedThreadId(threadId);
    setView({ type: 'thread', id: threadId });
    setIsPanelOpen(true);
  };

  const composeGeneral = () => {
    setSelectedThreadId(null);
    setView({ type: 'compose', anchor: null });
    setIsPanelOpen(true);
  };

  const handleSubmitted = (thread: Thread) => {
    if (thread.anchor === null) return;
    setSelectedThreadId(thread.id);
    if (!isWide) {
      // Back to the content, so the user can go on with the review.
      setIsPanelOpen(false);
      // A short toast. It sits where the sheet opens when the user taps the new pin.
      showToast({ body: `${thread.number}번 핀 댓글을 남겼어요.`, autoHideDuration: 2500 });
    }
  };

  const toggleArchive = async () => {
    try {
      await api.updateArtifact(detail.id, { archived: !detail.archived });
      showToast({ body: detail.archived ? '보관을 해제했어요.' : '보관했어요.' });
      await query.refetch();
    } catch (cause) {
      showToast({ type: 'error', body: errorMessage(cause) });
    }
  };

  const confirmDelete = async () => {
    setIsDeleting(true);
    try {
      await api.deleteArtifact(detail.id);
      showToast({ body: '삭제했어요.' });
      navigate(feedPath(), { replace: true });
    } catch (cause) {
      showToast({ type: 'error', body: errorMessage(cause) });
      setIsDeleting(false);
      setIsDeleteOpen(false);
    }
  };

  const backButton = (
    <IconButton label="아티팩트 목록으로" variant="ghost" icon={<Icon icon="chevronLeft" />} href={feedPath()} />
  );
  const title = (
    <StackItem size="fill">
      <HStack gap={2} vAlign="center">
        <Text as="h1" type="large" weight="semibold" maxLines={1}>
          {detail.title}
        </Text>
        {detail.archived ? <Badge variant="orange" label="보관됨" /> : null}
      </HStack>
    </StackItem>
  );
  const versionSelect = (
    <Selector
      label="버전"
      isLabelHidden
      size="sm"
      variant="secondary"
      presentation="adaptive"
      options={detail.versions.map((version) => ({
        value: String(version.number),
        label: `v${version.number}`,
        description:
          [version.number === detail.latestVersion ? '최신 버전' : null, version.note].filter(Boolean).join(', ') ||
          undefined,
      }))}
      value={String(detail.version)}
      onChange={(value) => {
        if (value !== null && Number(value) !== detail.version) goToVersion(Number(value));
      }}
    />
  );
  const modeToggle = canPin ? (
    <ToggleButton
      label="댓글 모드"
      size="sm"
      icon={<Icon icon={PinIcon} />}
      isPressed={commentMode}
      onPressedChange={changeCommentMode}
    />
  ) : null;
  const commentsButton = (
    <Button
      label="댓글"
      size="sm"
      icon={<Icon icon={CommentIcon} />}
      endContent={openCount > 0 ? <Badge variant="blue" label={String(openCount)} /> : undefined}
      onClick={() => (isPanelOpen ? closePanel() : setIsPanelOpen(true))}
    />
  );
  const downloadButton = (
    <IconButton
      label="내려받기"
      size="sm"
      variant="ghost"
      icon={<Icon icon={DownloadIcon} />}
      href={contentUrl(detail, viewed.entry, { download: true })}
      target="_self"
    />
  );
  const menu = (
    <MoreMenu
      label="아티팩트 메뉴"
      size="sm"
      alignment="end"
      items={[
        {
          label: detail.archived ? '보관 해제' : '보관',
          icon: ArchiveIcon,
          onClick: () => void toggleArchive(),
        },
        { label: '삭제', icon: TrashIcon, variant: 'destructive', onClick: () => setIsDeleteOpen(true) },
      ]}
    />
  );

  const viewerProps: ViewerProps = {
    artifact: detail,
    threads,
    commentMode,
    onCreateAnchor: handleCreateAnchor,
    onSelectThread: handleSelectThread,
    selectedThreadId,
    draftAnchor,
  };
  const Viewer = isHtml ? null : VIEWERS[kind as Exclude<ArtifactKind, 'html'>] ?? OtherViewer;

  const panel = (
    <CommentPanel
      threads={threads}
      isLoading={threadsLoading}
      error={threadsError}
      actions={actions}
      viewedVersion={detail.version}
      view={view}
      onViewChange={changeView}
      onPickThread={(thread) => setSelectedThreadId(thread.id)}
      onCancelCompose={(anchor) => {
        if (anchor !== null && !isWide) setIsPanelOpen(false);
      }}
      onSubmitted={handleSubmitted}
      onClose={closePanel}
      emptyHint={
        canPin
          ? '댓글 모드를 켜고 원하는 위치를 눌러요.'
          : isHtml
            ? '핀 댓글은 페이지를 열어서 남겨요.'
            : '댓글 쓰기를 눌러서 남겨요.'
      }
      height={!isWide && view.type === 'compose' ? 'auto' : 'fill'}
    />
  );

  return (
    <PageShell>
      <Layout
        header={
          <LayoutHeader hasDivider padding={2} label="아티팩트 도구">
            {isWide ? (
              <HStack gap={2} vAlign="center">
                {backButton}
                {title}
                {versionSelect}
                {modeToggle}
                {commentsButton}
                {downloadButton}
                {menu}
              </HStack>
            ) : (
              <VStack gap={1.5}>
                <HStack gap={1} vAlign="center">
                  {backButton}
                  {title}
                  {menu}
                </HStack>
                <HStack gap={1.5} vAlign="center">
                  {versionSelect}
                  <StackItem size="fill" />
                  {modeToggle}
                  {commentsButton}
                  {downloadButton}
                </HStack>
              </VStack>
            )}
          </LayoutHeader>
        }
        content={
          <LayoutContent padding={0} isScrollable={false}>
            <VStack gap={0} height="100%">
              {commentMode ? (
                <Banner
                  status="info"
                  container="section"
                  title="댓글을 남길 위치를 눌러요"
                  endContent={<Button label="댓글 모드 끄기" size="sm" onClick={() => changeCommentMode(false)} />}
                />
              ) : null}
              {detail.version < detail.latestVersion ? (
                <Banner
                  status="warning"
                  container="section"
                  title="이전 버전을 보고 있어요"
                  endContent={<Button label="최신 버전 보기" size="sm" onClick={() => goToVersion(detail.latestVersion)} />}
                />
              ) : null}
              {/* The viewer scrolls inside this region. A viewer can also take height 100% and scroll by itself. */}
              <StackItem size="fill" isScrollable>
                {Viewer ? (
                  <Suspense fallback={<Loading label="보기 화면을 불러오는 중" />}>
                    <Viewer key={`${detail.id}:${detail.version}`} {...viewerProps} />
                  </Suspense>
                ) : (
                  <HtmlInfo {...viewerProps} onComposeGeneral={composeGeneral} />
                )}
              </StackItem>
            </VStack>
          </LayoutContent>
        }
        end={
          isWide && isPanelOpen ? (
            <LayoutPanel width={380} hasDivider padding={0} isScrollable={false} role="complementary" label="댓글">
              {panel}
            </LayoutPanel>
          ) : undefined
        }
      />
      {!isWide ? (
        <BottomSheet
          isOpen={isPanelOpen}
          onOpenChange={(isOpen) => {
            if (isOpen) setIsPanelOpen(true);
            else closePanel();
          }}
          label="댓글"
          hasScrim={false}
          padding={0}
          purpose={view.type === 'compose' ? 'form' : 'info'}
          height={view.type === 'compose' ? 'hug' : 'capped'}
        >
          {panel}
        </BottomSheet>
      ) : null}
      <AlertDialog
        isOpen={isDeleteOpen}
        onOpenChange={(isOpen) => {
          if (!isOpen && !isDeleting) setIsDeleteOpen(false);
        }}
        title="아티팩트를 삭제할까요?"
        description={`${detail.title}의 모든 버전과 댓글을 삭제해요. 되돌릴 수 없어요.`}
        actionLabel="삭제"
        cancelLabel="취소"
        isActionLoading={isDeleting}
        onAction={confirmDelete}
      />
    </PageShell>
  );
}
