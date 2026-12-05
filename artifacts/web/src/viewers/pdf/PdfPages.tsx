import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Anchor, Thread } from '@artifact-server/shared';
import { useMediaQuery } from '@astryxdesign/core/hooks';
import { Text } from '@astryxdesign/core/Text';
import { Theme, ThemeContext } from '@astryxdesign/core/theme';
import { VStack } from '@astryxdesign/core/VStack';
import { RenderQueue, clamp01, findScrollParent, scrollByAmount, viewportOf, zoomStep } from './layout.ts';
import type { PageSize } from './layout.ts';
import { PdfPage } from './PdfPage.tsx';
import type { PDFDocumentProxy } from './pdfjs.ts';
import type { PagePin } from './PinMark.tsx';

interface PdfPagesProps {
  doc: PDFDocumentProxy;
  sizes: PageSize[];
  /** Path of the PDF inside the version folder. New anchors carry it. */
  path: string;
  /** Version on screen. */
  version: number;
  threads: Thread[];
  commentMode: boolean;
  onCreateAnchor: (anchor: Anchor) => void;
  onSelectThread: (id: number) => void;
  selectedThreadId: number | null;
  draftAnchor: Anchor | null;
}

const WIDE_QUERY = '(min-width: 768px)';
const NO_PAGES: ReadonlySet<number> = new Set();
const NO_PINS: readonly PagePin[] = [];
const RESIZE_DELAY = 200;
const ZOOM_DELAY = 300;
const SPOT_DELAY = 80;

/** Scroll position as a place in a page, so it survives a change of the page heights. */
interface ScrollAnchor {
  index: number;
  /** Part of the page height above the top edge of the viewport. */
  fraction: number;
  /** Distance in px, when the top edge is above the page. */
  gap: number;
}

/** Index of the first page whose bottom edge is below `y`. Pages are in document order, so a binary search works. */
function firstPageBelow(pages: HTMLElement[], y: number): number {
  let low = 0;
  let high = pages.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (pages[middle].getBoundingClientRect().bottom > y) high = middle;
    else low = middle + 1;
  }
  return low;
}

function round4(value: number): number {
  return Math.round(clamp01(value) * 10000) / 10000;
}

/** Makes a state updater that follows which pages intersect an observer. */
function trackPages(setPages: (update: (previous: ReadonlySet<number>) => ReadonlySet<number>) => void) {
  return (entries: IntersectionObserverEntry[]) => {
    setPages((previous) => {
      let next: Set<number> | null = null;
      for (const entry of entries) {
        const page = Number((entry.target as HTMLElement).dataset.page);
        if (entry.isIntersecting === previous.has(page)) continue;
        next ??= new Set(previous);
        if (entry.isIntersecting) next.add(page);
        else next.delete(page);
      }
      return next ?? previous;
    });
  };
}

/**
 * PDF paper is light in dark mode too. This keeps the app theme and forces its light colors
 * for the page boxes and the pins, so a pin never blends into the paper.
 */
function PaperTheme({ children }: { children: ReactNode }) {
  const theme = useContext(ThemeContext)?.theme;
  if (theme === undefined) return children;
  return (
    <Theme theme={theme} mode="light">
      {children}
    </Theme>
  );
}

/** The page column: lazy canvases, pins, page counter, and scroll handling. */
export function PdfPages({
  doc,
  sizes,
  path,
  version,
  threads,
  commentMode,
  onCreateAnchor,
  onSelectThread,
  selectedThreadId,
  draftAnchor,
}: PdfPagesProps) {
  const isWide = useMediaQuery(WIDE_QUERY);
  const rootRef = useRef<HTMLElement>(null);
  const pagesRef = useRef<HTMLElement[]>([]);
  const scrollerRef = useRef<HTMLElement | null>(null);
  const scrollAnchorRef = useRef<ScrollAnchor | null>(null);
  const [queue] = useState(() => new RenderQueue());
  const [near, setNear] = useState(NO_PAGES);
  const [kept, setKept] = useState(NO_PAGES);
  const [currentPage, setCurrentPage] = useState(1);
  const [renderKey, setRenderKey] = useState(0);
  const [zoom, setZoom] = useState(1);

  /** Reads the scroll position: the page under the eye, and the anchor for `restoreScroll`. */
  const measure = useCallback(() => {
    const pages = pagesRef.current;
    if (pages.length === 0) return;
    const scroller = scrollerRef.current;
    const view = viewportOf(scroller);

    const top = firstPageBelow(pages, view.top + 1);
    const rect = pages[top].getBoundingClientRect();
    const above = view.top - rect.top;
    scrollAnchorRef.current =
      above >= 0 && rect.height > 0
        ? { index: top, fraction: above / rect.height, gap: 0 }
        : { index: top, fraction: 0, gap: above };

    const element = scroller ?? document.documentElement;
    const scrolled = scroller ? scroller.scrollTop : window.scrollY;
    const isAtEnd = scrolled > 0 && scrolled + view.height >= element.scrollHeight - 2;
    const current = isAtEnd ? pages.length : firstPageBelow(pages, view.top + view.height * 0.4) + 1;
    queue.setFocus(current);
    setCurrentPage(current);
  }, [queue]);

  /** Puts the anchor page back at the same place after the page heights changed. */
  const restoreScroll = useCallback(() => {
    const anchor = scrollAnchorRef.current;
    const page = anchor ? pagesRef.current[anchor.index] : undefined;
    if (!anchor || !page) return;
    const rect = page.getBoundingClientRect();
    const view = viewportOf(scrollerRef.current);
    const delta = rect.top + anchor.fraction * rect.height + anchor.gap - view.top;
    if (Math.abs(delta) > 1) scrollByAmount(scrollerRef.current, delta, 'instant');
  }, []);

  // Observers and scroll tracking. The page elements do not change while this document is open.
  useEffect(() => {
    const root = rootRef.current;
    if (root === null) return;
    const scroller = findScrollParent(root);
    scrollerRef.current = scroller;
    const pages = Array.from(root.querySelectorAll<HTMLElement>('[data-page]'));
    pagesRef.current = pages;

    // Draw a page one screen before it shows. Keep its canvas for some screens more.
    const nearObserver = new IntersectionObserver(trackPages(setNear), { root: scroller, rootMargin: '100% 0px' });
    const keepObserver = new IntersectionObserver(trackPages(setKept), { root: scroller, rootMargin: '250% 0px' });
    for (const page of pages) {
      nearObserver.observe(page);
      keepObserver.observe(page);
    }

    // The browser sends at most one scroll event per frame, so this needs no throttle.
    // A later resize must find a fresh scroll anchor.
    const target: HTMLElement | Window = scroller ?? window;
    target.addEventListener('scroll', measure, { passive: true });
    measure();

    // The CSS layout follows the width at once. The canvases follow after the width settles.
    let width = root.clientWidth;
    let resizeTimer = 0;
    const resizeObserver = new ResizeObserver(() => {
      const next = root.clientWidth;
      if (next === width) return;
      width = next;
      restoreScroll();
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => setRenderKey((key) => key + 1), RESIZE_DELAY);
    });
    resizeObserver.observe(root);

    // Pinch zoom of the browser. A zoomed page gets a sharper canvas.
    const visual = window.visualViewport;
    let zoomTimer = 0;
    const onVisualResize = () => {
      window.clearTimeout(zoomTimer);
      zoomTimer = window.setTimeout(() => setZoom(zoomStep(visual?.scale ?? 1)), ZOOM_DELAY);
    };
    visual?.addEventListener('resize', onVisualResize);

    return () => {
      nearObserver.disconnect();
      keepObserver.disconnect();
      target.removeEventListener('scroll', measure);
      resizeObserver.disconnect();
      window.clearTimeout(resizeTimer);
      visual?.removeEventListener('resize', onVisualResize);
      window.clearTimeout(zoomTimer);
    };
  }, [measure, restoreScroll]);

  // Real page sizes can arrive after the first paint and change the heights above the viewport.
  const isFirstLayout = useRef(true);
  useLayoutEffect(() => {
    if (isFirstLayout.current) {
      isFirstLayout.current = false;
      return;
    }
    restoreScroll();
  }, [sizes, restoreScroll]);

  const pinsByPage = useMemo(() => {
    const map = new Map<number, PagePin[]>();
    const add = (page: number, pin: PagePin) => {
      const list = map.get(page);
      if (list) list.push(pin);
      else map.set(page, [pin]);
    };
    for (const thread of threads) {
      const anchor = thread.anchor;
      if (anchor === null || anchor.type !== 'pdf') continue;
      // A thread of another version can carry another file name. It still points at the PDF of this artifact.
      if (anchor.path !== path && thread.version === version) continue;
      const isSelected = thread.id === selectedThreadId;
      // Resolved pins stay hidden until the user picks the thread.
      if (thread.status === 'resolved' && !isSelected) continue;
      add(anchor.page, {
        key: `thread-${thread.id}`,
        threadId: thread.id,
        label: String(thread.number),
        x: clamp01(anchor.x),
        y: clamp01(anchor.y),
        tone: thread.status === 'resolved' ? 'resolved' : thread.version === version ? 'open' : 'old',
        isSelected,
      });
    }
    if (draftAnchor !== null && draftAnchor.type === 'pdf' && draftAnchor.path === path) {
      add(draftAnchor.page, {
        key: 'draft',
        threadId: null,
        label: '+',
        x: clamp01(draftAnchor.x),
        y: clamp01(draftAnchor.y),
        tone: 'draft',
        isSelected: false,
      });
    }
    return map;
  }, [threads, path, version, selectedThreadId, draftAnchor]);

  // Scroll to the selected pin, or to the draft pin, when the comment panel would cover it.
  const lastSpotRef = useRef<string | null>(null);
  useEffect(() => {
    let spot: { key: string; page: number; y: number } | null = null;
    if (draftAnchor !== null && draftAnchor.type === 'pdf') {
      spot = { key: `draft:${draftAnchor.page}:${draftAnchor.x}:${draftAnchor.y}`, page: draftAnchor.page, y: draftAnchor.y };
    } else if (selectedThreadId !== null) {
      const anchor = threads.find((thread) => thread.id === selectedThreadId)?.anchor;
      if (anchor && anchor.type === 'pdf') spot = { key: `thread:${selectedThreadId}`, page: anchor.page, y: anchor.y };
    }
    if (spot === null) {
      lastSpotRef.current = null;
      return;
    }
    if (lastSpotRef.current === spot.key) return;
    const { key, page, y } = spot;

    const scrollToSpot = () => {
      lastSpotRef.current = key;
      const element = pagesRef.current[page - 1];
      if (!element) return;
      const scroller = scrollerRef.current;
      const view = viewportOf(scroller);
      const rect = element.getBoundingClientRect();
      const offset = rect.top + clamp01(y) * rect.height - view.top;
      // On a phone the bottom sheet covers the lower part of the screen, and the keyboard pushes it up further.
      const isNarrow = !window.matchMedia(WIDE_QUERY).matches;
      const [low, high, aim] = isNarrow ? [0.08, 0.28, 0.18] : [0.1, 0.85, 0.4];
      if (offset >= view.height * low && offset <= view.height * high) return;
      const delta = offset - view.height * aim;
      const isCalm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const isFar = Math.abs(delta) > view.height * 3;
      scrollByAmount(scroller, delta, isCalm || isFar ? 'instant' : 'smooth');
    };

    // Wait a moment. The panel opens in the same update and can change the width of the column.
    const timer = window.setTimeout(scrollToSpot, SPOT_DELAY);
    return () => window.clearTimeout(timer);
  }, [selectedThreadId, draftAnchor, threads]);

  // The parent passes new functions on every render. Stable wrappers keep the page memo useful.
  const createRef = useRef(onCreateAnchor);
  const selectRef = useRef(onSelectThread);
  useEffect(() => {
    createRef.current = onCreateAnchor;
    selectRef.current = onSelectThread;
  });
  const handlePick = useCallback(
    (page: number, x: number, y: number) => {
      createRef.current({ type: 'pdf', path, page, x: round4(x), y: round4(y) });
    },
    [path],
  );
  const handleSelectPin = useCallback((threadId: number) => selectRef.current(threadId), []);

  const pageCount = sizes.length;

  return (
    <VStack ref={rootRef} gap={0} style={{ background: 'var(--color-background-muted)', minHeight: '100%' }}>
      {/* Zero height, so the counter floats over the pages and stays at the top of the scroll area. */}
      <div
        style={{
          position: 'sticky',
          top: 'var(--spacing-2)',
          zIndex: 3,
          height: 0,
          display: 'flex',
          justifyContent: 'center',
          pointerEvents: 'none',
        }}
      >
        <div
          style={{
            height: 'fit-content',
            padding: 'var(--spacing-0-5) var(--spacing-3)',
            borderRadius: 'var(--radius-full)',
            background: 'var(--color-background-popover)',
            border: 'var(--border-width) solid var(--color-border)',
            boxShadow: 'var(--shadow-med)',
            whiteSpace: 'nowrap',
          }}
        >
          <Text type="supporting" color="primary" weight="semibold" hasTabularNumbers>
            {`${currentPage} / ${pageCount}쪽`}
          </Text>
        </div>
      </div>
      <PaperTheme>
        <VStack
          gap={isWide ? 4 : 2}
          hAlign="center"
          paddingInline={isWide ? 4 : 0}
          paddingBlockStart={isWide ? 4 : 0}
          // Room below the last page, so a pin near the end can scroll clear of the bottom sheet.
          style={{ paddingBottom: isWide ? 'var(--spacing-6)' : '45vh' }}
        >
          {sizes.map((size, index) => {
            const pageNumber = index + 1;
            const isNear = near.has(pageNumber);
            return (
              <PdfPage
                key={pageNumber}
                doc={doc}
                queue={queue}
                pageNumber={pageNumber}
                size={size}
                isNear={isNear}
                isKept={isNear || kept.has(pageNumber)}
                renderKey={renderKey}
                zoom={zoom}
                commentMode={commentMode}
                pins={pinsByPage.get(pageNumber) ?? NO_PINS}
                onPick={handlePick}
                onSelectPin={handleSelectPin}
              />
            );
          })}
        </VStack>
      </PaperTheme>
    </VStack>
  );
}
