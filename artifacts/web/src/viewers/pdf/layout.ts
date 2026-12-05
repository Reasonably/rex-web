/** Page size in PDF points at scale 1, with the page rotation applied. */
export interface PageSize {
  width: number;
  height: number;
}

// A page fills the container width up to these limits, so a wide window does not blow a page up.
const MAX_PORTRAIT_WIDTH = 900;
const MAX_LANDSCAPE_WIDTH = 1200;

export function maxPageWidth(size: PageSize): number {
  return size.width > size.height ? MAX_LANDSCAPE_WIDTH : MAX_PORTRAIT_WIDTH;
}

// Canvas memory is 4 bytes per pixel. A phone browser drops canvases, or the whole tab, past a few hundred MB.
const MAX_PIXELS_TOUCH = 5_242_880;
const MAX_PIXELS_DESKTOP = 12_000_000;
const MAX_CANVAS_SIDE = 8192;

function maxCanvasPixels(): number {
  const isTouch = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  return isTouch ? MAX_PIXELS_TOUCH : MAX_PIXELS_DESKTOP;
}

/**
 * Canvas pixel size for a page box of the given CSS size.
 * `zoom` is the pinch zoom of the browser, so a zoomed page gets more pixels, up to the cap.
 */
export function canvasSize(cssWidth: number, cssHeight: number, zoom: number): { width: number; height: number } {
  const wanted = (window.devicePixelRatio || 1) * zoom;
  const byArea = Math.sqrt(maxCanvasPixels() / (cssWidth * cssHeight));
  const bySide = Math.min(MAX_CANVAS_SIDE / cssWidth, MAX_CANVAS_SIDE / cssHeight);
  const scale = Math.max(Math.min(wanted, byArea, bySide), 0.1);
  return {
    width: Math.max(1, Math.round(cssWidth * scale)),
    height: Math.max(1, Math.round(cssHeight * scale)),
  };
}

/** Pinch zoom in coarse steps, so a small change does not start a new render. */
export function zoomStep(scale: number): number {
  if (!Number.isFinite(scale) || scale <= 1.1) return 1;
  return Math.min(Math.ceil(scale * 2) / 2, 3);
}

/** Nearest ancestor that scrolls vertically. null means the document scrolls. */
export function findScrollParent(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node !== null; node = node.parentElement) {
    if (node === document.body || node === document.documentElement) return null;
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay') return node;
  }
  return null;
}

/** Visible part of the scroll container, in client coordinates. */
export function viewportOf(scroller: HTMLElement | null): { top: number; height: number } {
  if (scroller === null) return { top: 0, height: window.innerHeight };
  return { top: scroller.getBoundingClientRect().top, height: scroller.clientHeight };
}

export function scrollByAmount(scroller: HTMLElement | null, top: number, behavior: ScrollBehavior): void {
  (scroller ?? window).scrollBy({ top, behavior });
}

export function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** Runs render jobs one at a time. The job of the page nearest to the page on screen runs first. */
export class RenderQueue {
  private focus = 1;
  private pending = new Map<number, () => Promise<void>>();
  private isRunning = false;
  private isScheduled = false;

  /** Tells the queue which page the user looks at. */
  setFocus(page: number): void {
    this.focus = page;
  }

  /** Adds or replaces the job of a page. Returns a function that removes the job when it has not started. */
  add(page: number, job: () => Promise<void>): () => void {
    this.pending.set(page, job);
    // Pages add their jobs in the same tick. Wait for all of them, then pick the nearest.
    if (!this.isScheduled) {
      this.isScheduled = true;
      queueMicrotask(() => {
        this.isScheduled = false;
        this.pump();
      });
    }
    return () => {
      if (this.pending.get(page) === job) this.pending.delete(page);
    };
  }

  private pump(): void {
    if (this.isRunning) return;
    const focus = this.focus;
    let next: number | null = null;
    for (const page of this.pending.keys()) {
      if (next === null || Math.abs(page - focus) < Math.abs(next - focus)) next = page;
    }
    if (next === null) return;
    const job = this.pending.get(next)!;
    this.pending.delete(next);
    this.isRunning = true;
    job()
      .catch(() => {})
      .finally(() => {
        this.isRunning = false;
        this.pump();
      });
  }
}
