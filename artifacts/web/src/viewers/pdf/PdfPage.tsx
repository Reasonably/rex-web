import { memo, useEffect, useRef, useState } from 'react';
import type { CSSProperties, MouseEvent } from 'react';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Text } from '@astryxdesign/core/Text';
import { canvasSize, clamp01, maxPageWidth } from './layout.ts';
import type { PageSize, RenderQueue } from './layout.ts';
import { isCancelled } from './pdfjs.ts';
import type { PDFDocumentProxy, RenderTask } from './pdfjs.ts';
import { PinMark } from './PinMark.tsx';
import type { PagePin } from './PinMark.tsx';

interface PdfPageProps {
  doc: PDFDocumentProxy;
  queue: RenderQueue;
  /** 1-based. */
  pageNumber: number;
  /** Reserves the box before the page is drawn. */
  size: PageSize;
  /** Close to the viewport. The page draws its canvas. */
  isNear: boolean;
  /** Not far from the viewport. The page keeps its canvas. */
  isKept: boolean;
  /** Changes when the container width settles after a resize. */
  renderKey: number;
  /** Pinch zoom step of the browser. */
  zoom: number;
  commentMode: boolean;
  pins: readonly PagePin[];
  onPick: (pageNumber: number, x: number, y: number) => void;
  onSelectPin: (threadId: number) => void;
}

type Status = 'empty' | 'drawn' | 'failed';

const FILL: CSSProperties = { position: 'absolute', inset: 0 };
const CENTERED: CSSProperties = { ...FILL, display: 'grid', placeItems: 'center', pointerEvents: 'none' };
// Pins take taps. The rest of the layer lets taps through to the page.
const PIN_LAYER: CSSProperties = { ...FILL, pointerEvents: 'none' };

/** Setting the size to zero frees the pixel buffer at once. Safari keeps it otherwise until garbage collection. */
function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
  canvas.remove();
}

function PdfPageInner({
  doc,
  queue,
  pageNumber,
  size,
  isNear,
  isKept,
  renderKey,
  zoom,
  commentMode,
  pins,
  onPick,
  onSelectPin,
}: PdfPageProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [status, setStatus] = useState<Status>('empty');

  // Draw. The box keeps the old canvas, stretched by CSS, until the new one is ready.
  useEffect(() => {
    if (!isNear) return;
    const box = boxRef.current;
    const host = hostRef.current;
    if (box === null || host === null) return;
    let isStopped = false;
    let task: RenderTask | null = null;

    const removeJob = queue.add(pageNumber, async () => {
      if (isStopped) return;
      const cssWidth = box.clientWidth;
      const cssHeight = box.clientHeight;
      if (cssWidth === 0 || cssHeight === 0) return;
      const target = canvasSize(cssWidth, cssHeight, zoom);
      const previous = canvasRef.current;
      if (previous !== null && previous.width === target.width && previous.height === target.height) return;

      const canvas = document.createElement('canvas');
      try {
        const page = await doc.getPage(pageNumber);
        if (isStopped) return;
        const viewport = page.getViewport({ scale: cssWidth / page.getViewport({ scale: 1 }).width });
        canvas.width = target.width;
        canvas.height = target.height;
        canvas.style.cssText = 'display:block;width:100%;height:100%';
        task = page.render({
          canvas,
          viewport,
          transform: [target.width / viewport.width, 0, 0, target.height / viewport.height, 0, 0],
        });
        await task.promise;
        if (isStopped) {
          releaseCanvas(canvas);
          return;
        }
        host.replaceChildren(canvas);
        if (previous !== null) releaseCanvas(previous);
        canvasRef.current = canvas;
        setStatus('drawn');
      } catch (error) {
        releaseCanvas(canvas);
        if (isStopped || isCancelled(error)) return;
        if (canvasRef.current === null) setStatus('failed');
      }
    });

    return () => {
      isStopped = true;
      removeJob();
      task?.cancel();
    };
  }, [doc, queue, pageNumber, size.width, size.height, isNear, renderKey, zoom]);

  // Release the canvas when the page is far from the viewport.
  useEffect(() => {
    if (isKept) return;
    const canvas = canvasRef.current;
    if (canvas === null) return;
    canvasRef.current = null;
    releaseCanvas(canvas);
    setStatus('empty');
    doc
      .getPage(pageNumber)
      .then((page) => page.cleanup())
      .catch(() => {});
  }, [doc, pageNumber, isKept]);

  useEffect(
    () => () => {
      if (canvasRef.current !== null) releaseCanvas(canvasRef.current);
      canvasRef.current = null;
    },
    [],
  );

  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!commentMode) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    onPick(
      pageNumber,
      clamp01((event.clientX - rect.left) / rect.width),
      clamp01((event.clientY - rect.top) / rect.height),
    );
  };

  return (
    <div
      ref={boxRef}
      data-page={pageNumber}
      role="group"
      aria-label={`${pageNumber}쪽`}
      onClick={handleClick}
      style={{
        position: 'relative',
        flex: 'none',
        width: `min(100%, ${maxPageWidth(size)}px)`,
        aspectRatio: `${size.width} / ${size.height}`,
        background: 'var(--color-background-surface)',
        boxShadow: 'var(--shadow-low)',
        cursor: commentMode ? 'crosshair' : undefined,
        // Pinch zoom stays. In comment mode this only drops the double-tap zoom, so a tap answers at once.
        touchAction: commentMode ? 'manipulation' : undefined,
      }}
    >
      <div ref={hostRef} style={FILL} />
      {status === 'failed' ? (
        <div style={CENTERED}>
          <Text type="supporting" color="secondary">
            이 쪽을 표시하지 못했어요
          </Text>
        </div>
      ) : status === 'empty' && isNear ? (
        <div style={CENTERED}>
          <Spinner size="lg" aria-label={`${pageNumber}쪽을 표시하는 중`} />
        </div>
      ) : null}
      {pins.length > 0 ? (
        <div style={PIN_LAYER}>
          {pins.map((pin) => (
            <PinMark key={pin.key} pin={pin} onSelect={onSelectPin} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

export const PdfPage = memo(PdfPageInner);
