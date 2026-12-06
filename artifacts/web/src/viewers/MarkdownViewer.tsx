import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent, PointerEvent, ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { CommentStatus, MarkdownAnchor } from '@artifact-server/shared';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Center } from '@astryxdesign/core/Center';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { HStack } from '@astryxdesign/core/HStack';
import { Icon } from '@astryxdesign/core/Icon';
import { Spinner } from '@astryxdesign/core/Spinner';
import { StackItem } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import { contentUrl } from '../format.ts';
import { DraftPin, PinButton, SheetSpace } from './image/PinButton.tsx';
import { revealInUpperArea, scrollToTop } from './image/reveal.ts';
import { anchorOfBlock, blockAtPoint, resolveAnchor } from './markdown/blocks.ts';
import { isMarkdownPath } from './markdown/paths.ts';
import { drawMermaid } from './markdown/mermaid.ts';
import { ID_PREFIX, renderMarkdown } from './markdown/render.ts';
import type { ViewerProps } from './types.ts';
import './markdown/markdown.css';

/** `key` names the request: the URL and the retry count. An answer for another key is stale. */
type LoadState =
  | { key: string; status: 'loading' }
  | { key: string; status: 'ready'; source: string }
  | { key: string; status: 'error' };

/** The part of a thread that the pins need. Plain data, so it can be compared as JSON. */
interface PinThread {
  id: number;
  number: number;
  status: CommentStatus;
  version: number;
  anchor: MarkdownAnchor;
}

interface PinPlacement {
  key: string;
  /** Offset from the top of the document box, in CSS px. */
  top: number;
  thread: PinThread | null;
  isApproximate: boolean;
}

/** How long a scroll target is applied again while late images still move the blocks. */
const SETTLE_MS = 3000;

/** Height of a pin plus the gap to the next one, before the first pin is on screen to measure. */
const FALLBACK_PIN_STEP = 28;
const PIN_GAP = 4;

function samePlacements(a: PinPlacement[], b: PinPlacement[]): boolean {
  return (
    a.length === b.length &&
    a.every((pin, index) => {
      const other = b[index];
      return (
        pin.key === other.key &&
        Math.abs(pin.top - other.top) < 0.5 &&
        pin.isApproximate === other.isApproximate &&
        pin.thread?.number === other.thread?.number &&
        pin.thread?.status === other.thread?.status
      );
    })
  );
}

/** Offset that centers a pin on the first text line of a block. */
function firstLineOffset(block: Element, pinHeight: number): number {
  const lineHeight = parseFloat(getComputedStyle(block).lineHeight);
  return Number.isFinite(lineHeight) ? Math.max(0, (lineHeight - pinHeight) / 2) : 0;
}

/**
 * Markdown viewer.
 * It renders one Markdown file of the version, draws the pins of its threads, and makes anchors in comment mode.
 * The query `file` picks another Markdown file of the same version, so the back button of the browser works.
 */
export default function MarkdownViewer({
  artifact,
  threads,
  commentMode,
  onCreateAnchor,
  onSelectThread,
  selectedThreadId,
  draftAnchor,
}: ViewerProps) {
  const location = useLocation();
  const navigate = useNavigate();

  const { contentBase, version } = artifact;
  const entry = (artifact.versions.find((item) => item.number === version) ?? artifact.latest).entry;

  // `artifact` and `threads` get a new identity on every poll. Strings keep the memos below stable.
  const markdownPathsKey = artifact.files
    .filter((file) => isMarkdownPath(file.path))
    .map((file) => file.path)
    .join('\n');
  const markdownPaths = useMemo(() => new Set(markdownPathsKey.split('\n')), [markdownPathsKey]);

  const requested = new URLSearchParams(location.search).get('file');
  const path = requested !== null && markdownPaths.has(requested) ? requested : entry;
  const pathname = location.pathname;

  const fileHref = useCallback(
    (target: string, hash: string) =>
      `${pathname}${target === entry ? '' : `?file=${encodeURIComponent(target)}`}${hash}`,
    [pathname, entry],
  );

  // ---------- Load ----------

  const url = contentUrl({ contentBase }, path);
  const [attempt, setAttempt] = useState(0);
  const loadKey = `${attempt}:${url}`;
  const [loaded, setLoaded] = useState<LoadState>({ key: loadKey, status: 'loading' });
  const load: LoadState = loaded.key === loadKey ? loaded : { key: loadKey, status: 'loading' };

  useEffect(() => {
    const controller = new AbortController();
    fetch(url, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.text();
      })
      .then((source) => setLoaded({ key: loadKey, status: 'ready', source }))
      .catch(() => {
        if (!controller.signal.aborted) setLoaded({ key: loadKey, status: 'error' });
      });
    return () => controller.abort();
  }, [url, loadKey]);

  const source = load.status === 'ready' ? load.source : null;
  const fragment = useMemo(
    () => (source === null ? null : renderMarkdown(source, { contentBase, path, markdownPaths, fileHref })),
    [source, contentBase, path, markdownPaths, fileHref],
  );
  const isEmpty = source !== null && source.trim() === '';

  // ---------- Pins ----------

  const pinThreadsJson = JSON.stringify(
    threads.flatMap((thread): PinThread[] => {
      const anchor = thread.anchor;
      if (anchor === null || anchor.type !== 'markdown' || anchor.path !== path) return [];
      // A resolved pin shows only while its thread is selected, like the pins on HTML pages.
      if (thread.status !== 'open' && thread.id !== selectedThreadId) return [];
      return [{ id: thread.id, number: thread.number, status: thread.status, version: thread.version, anchor }];
    }),
  );
  const pinThreads = useMemo(() => JSON.parse(pinThreadsJson) as PinThread[], [pinThreadsJson]);

  const isDraftHere = draftAnchor !== null && draftAnchor.type === 'markdown' && draftAnchor.path === path;
  const draftJson = isDraftHere ? JSON.stringify(draftAnchor) : null;
  const draft = useMemo(() => (draftJson === null ? null : (JSON.parse(draftJson) as MarkdownAnchor)), [draftJson]);

  const rootRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLElement>(null);
  const hotRef = useRef<HTMLElement | null>(null);
  const markedRef = useRef<Array<[HTMLElement, string]>>([]);
  const blockOfThreadRef = useRef(new Map<number, HTMLElement>());
  const draftBlockRef = useRef<HTMLElement | null>(null);
  const [pins, setPins] = useState<PinPlacement[]>([]);

  const setHot = useCallback((block: HTMLElement | null) => {
    if (hotRef.current === block) return;
    hotRef.current?.classList.remove('md-hot');
    block?.classList.add('md-hot');
    hotRef.current = block;
  }, []);

  // Finds the block of every pin, marks the selected and the draft block, and stacks the pins in the gutter.
  const layoutPins = useCallback(() => {
    const root = rootRef.current;
    const body = bodyRef.current;
    for (const [block, className] of markedRef.current) block.classList.remove(className);
    markedRef.current = [];
    blockOfThreadRef.current = new Map();
    draftBlockRef.current = null;
    if (root === null || body === null) {
      setPins((current) => (current.length === 0 ? current : []));
      return;
    }

    const mark = (block: HTMLElement, className: string) => {
      block.classList.add(className);
      markedRef.current.push([block, className]);
    };

    const pinHeight = root.querySelector<HTMLElement>('.av-pin')?.offsetHeight ?? FALLBACK_PIN_STEP - PIN_GAP;
    const rootTop = root.getBoundingClientRect().top;
    const topOf = (block: HTMLElement) =>
      block.getBoundingClientRect().top - rootTop + firstLineOffset(block, pinHeight);

    const next: PinPlacement[] = [];
    for (const thread of pinThreads) {
      const found = resolveAnchor(body, thread.anchor, thread.version === version);
      if (found === null) continue;
      blockOfThreadRef.current.set(thread.id, found.block);
      if (thread.id === selectedThreadId) mark(found.block, 'md-selected');
      next.push({ key: `t${thread.id}`, top: topOf(found.block), thread, isApproximate: found.isApproximate });
    }
    if (draft !== null) {
      const found = resolveAnchor(body, draft, true);
      if (found !== null) {
        draftBlockRef.current = found.block;
        mark(found.block, 'md-draft');
        next.push({ key: 'draft', top: topOf(found.block), thread: null, isApproximate: false });
      }
    }

    // Pins of the same block, or of blocks close together, go below each other.
    const order = (pin: PinPlacement) => pin.thread?.number ?? Number.MAX_SAFE_INTEGER;
    next.sort((a, b) => a.top - b.top || order(a) - order(b));
    let free = -Infinity;
    for (const pin of next) {
      pin.top = Math.max(pin.top, free);
      free = pin.top + pinHeight + PIN_GAP;
    }
    setPins((current) => (samePlacements(current, next) ? current : next));
  }, [pinThreads, draft, selectedThreadId, version]);

  // Mounts the rendered document. React does not own the children of the article element.
  const isFirstDocument = useRef(true);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (body === null) return;
    hotRef.current = null;
    markedRef.current = [];
    if (fragment === null) body.replaceChildren();
    else body.replaceChildren(document.importNode(fragment, true));
  }, [fragment]);

  useLayoutEffect(() => {
    layoutPins();
  }, [layoutPins, fragment]);

  // The last scroll target. An image that loads late moves the blocks, so the scroll runs again for a short time.
  // A scroll by the user ends that.
  const settleRef = useRef<{ run: () => void; until: number }>({ run: () => {}, until: 0 });
  const scrollAndSettle = useCallback((run: () => void) => {
    settleRef.current = { run, until: performance.now() + SETTLE_MS };
    run();
  }, []);
  const stopSettling = () => {
    settleRef.current = { run: () => {}, until: 0 };
  };

  // Images, fonts, open details, and a new width move the blocks. The pins follow.
  const layoutPinsRef = useRef(layoutPins);
  useEffect(() => {
    layoutPinsRef.current = layoutPins;
  }, [layoutPins]);

  // Mermaid diagrams are drawn after the document shows. A drawing changes the height of its block, so the pins move.
  useEffect(() => {
    const body = bodyRef.current;
    if (body === null || fragment === null) return;
    let isCurrent = true;
    drawMermaid(body, () => isCurrent)
      .then(() => {
        if (isCurrent) layoutPinsRef.current();
      })
      .catch(() => {});
    return () => {
      isCurrent = false;
    };
  }, [fragment]);

  useEffect(() => {
    const root = rootRef.current;
    if (root === null || fragment === null) return;
    const observer = new ResizeObserver(() => {
      layoutPinsRef.current();
      if (performance.now() < settleRef.current.until) settleRef.current.run();
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, [fragment]);

  // ---------- Scroll ----------

  const scrollToHash = useCallback((hash: string, isInstant = false) => {
    const body = bodyRef.current;
    if (body === null) return;
    let id = hash.replace(/^#/, '');
    try {
      id = decodeURIComponent(id);
    } catch {
      // Keep the raw text.
    }
    if (id === '') {
      scrollToTop(body);
      return;
    }
    const target = body.querySelector(`[id="${CSS.escape(ID_PREFIX + id)}"], a[name="${CSS.escape(ID_PREFIX + id)}"]`);
    const isReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target?.scrollIntoView({ block: 'start', behavior: isReduced || isInstant ? 'auto' : 'smooth' });
  }, []);

  // A new document starts at its top, or at the heading that the URL names.
  const hashRef = useRef(location.hash);
  useEffect(() => {
    hashRef.current = location.hash;
  }, [location.hash]);
  useEffect(() => {
    const body = bodyRef.current;
    if (fragment === null || body === null) return;
    const hash = hashRef.current;
    if (hash !== '') scrollAndSettle(() => scrollToHash(hash, true));
    else if (!isFirstDocument.current) scrollToTop(body);
    isFirstDocument.current = false;
  }, [fragment, scrollToHash, scrollAndSettle]);

  // A selected thread of another Markdown file opens that file.
  const threadsRef = useRef(threads);
  useEffect(() => {
    threadsRef.current = threads;
  }, [threads]);
  const openFileRef = useRef<(target: string) => void>(() => {});
  useEffect(() => {
    openFileRef.current = (target) => {
      if (target !== path && markdownPaths.has(target)) navigate(fileHref(target, ''));
    };
  }, [path, markdownPaths, navigate, fileHref]);
  useEffect(() => {
    if (selectedThreadId === null) return;
    const anchor = threadsRef.current.find((thread) => thread.id === selectedThreadId)?.anchor;
    if (anchor?.type === 'markdown') openFileRef.current(anchor.path);
  }, [selectedThreadId]);

  // Scrolls to the block of the selected thread, once for each selection and document.
  const revealedRef = useRef<string | null>(null);
  useEffect(() => {
    if (selectedThreadId === null) {
      revealedRef.current = null;
      return;
    }
    const key = `${selectedThreadId}@${path}`;
    if (revealedRef.current === key) return;
    const block = blockOfThreadRef.current.get(selectedThreadId);
    if (!block) return;
    revealedRef.current = key;
    scrollAndSettle(() => {
      if (block.isConnected) revealInUpperArea(block);
    });
  }, [selectedThreadId, path, pins, scrollAndSettle]);

  // The composer covers the lower part of a phone screen. Keep the draft block above it.
  useEffect(() => {
    const block = draftBlockRef.current;
    if (draft === null || block === null) return;
    scrollAndSettle(() => {
      if (block.isConnected) revealInUpperArea(block);
    });
  }, [draft, scrollAndSettle]);

  useEffect(() => {
    if (!commentMode) setHot(null);
  }, [commentMode, setHot]);

  // ---------- Events ----------

  const blockUnder = (event: { target: EventTarget | null; clientY: number }) => {
    const body = bodyRef.current;
    return body === null ? null : blockAtPoint(body, event.target, event.clientY);
  };

  const handlePointer = (event: PointerEvent<HTMLElement>) => {
    if (commentMode) setHot(blockUnder(event));
  };

  const handlePointerEnd = (event: PointerEvent<HTMLElement>) => {
    // A mouse keeps pointing at the block after a click. A finger is gone.
    if (event.type !== 'pointerup' || event.pointerType !== 'mouse') setHot(null);
  };

  const handleClick = (event: MouseEvent<HTMLElement>) => {
    if (commentMode) {
      // The tap picks a block. It must not follow a link or open a details element.
      event.preventDefault();
      const block = blockUnder(event);
      setHot(null);
      if (block !== null) onCreateAnchor(anchorOfBlock(block, path));
      return;
    }

    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[data-md-link]') : null;
    const href = link?.getAttribute('href');
    if (!link || !href) return;
    event.preventDefault();
    if (link.dataset.mdLink === 'hash') {
      navigate({ search: location.search, hash: href }, { replace: true });
      stopSettling();
      scrollToHash(href);
    } else {
      navigate(href);
    }
  };

  // ---------- Render ----------

  const fileBar =
    path !== entry ? (
      <HStack gap={2} vAlign="center" paddingInline={2} paddingBlock={1.5}>
        <Button label="처음 문서로" size="sm" variant="ghost" icon={<Icon icon="chevronLeft" />} href={pathname} />
        <StackItem size="fill">
          <Text type="supporting" color="secondary" maxLines={1} wordBreak="break-all">
            {path}
          </Text>
        </StackItem>
      </HStack>
    ) : null;

  let content: ReactNode;
  if (load.status === 'loading') {
    content = (
      <Center minHeight={160}>
        <Spinner aria-label="문서를 불러오는 중" />
      </Center>
    );
  } else if (load.status === 'error') {
    content = (
      <VStack padding={4}>
        <Banner
          status="error"
          title="문서를 불러오지 못했어요"
          description="연결을 확인하고 다시 시도해요."
          endContent={<Button label="다시 시도" size="sm" onClick={() => setAttempt((count) => count + 1)} />}
        />
      </VStack>
    );
  } else if (isEmpty) {
    content = <EmptyState title="내용이 없는 문서예요" description="이 파일은 비어 있어요." />;
  } else {
    content = (
      <section
        ref={rootRef}
        className="md-doc"
        data-comment-mode={commentMode ? 'true' : undefined}
        onClick={handleClick}
        onPointerDown={handlePointer}
        onPointerMove={handlePointer}
        onPointerUp={handlePointerEnd}
        onPointerLeave={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onWheel={stopSettling}
        onTouchMove={stopSettling}
      >
        <article ref={bodyRef} className="md-body" />
        {pins.map((pin) =>
          pin.thread === null ? (
            <DraftPin key={pin.key} className="md-pin" style={{ top: pin.top }} />
          ) : (
            <PinButton
              key={pin.key}
              className="md-pin"
              style={{ top: pin.top }}
              number={pin.thread.number}
              threadId={pin.thread.id}
              status={pin.thread.status}
              isSelected={pin.thread.id === selectedThreadId}
              isApproximate={pin.isApproximate}
              onSelect={onSelectThread}
            />
          ),
        )}
      </section>
    );
  }

  return (
    <VStack gap={0}>
      {fileBar}
      {content}
      {selectedThreadId !== null || draft !== null ? <SheetSpace /> : null}
    </VStack>
  );
}
