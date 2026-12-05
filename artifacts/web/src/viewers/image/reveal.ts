/** Nearest ancestor that scrolls vertically, or null when the page itself scrolls. */
export function scrollParent(element: Element): HTMLElement | null {
  let node = element.parentElement;
  while (node !== null && node !== document.body && node !== document.documentElement) {
    const overflowY = getComputedStyle(node).overflowY;
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) return node;
    node = node.parentElement;
  }
  return null;
}

function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// Same breakpoint as ArtifactPage: below it the comments open in a bottom sheet.
const WIDE_QUERY = '(min-width: 768px)';

/**
 * Scrolls until the element sits in the upper part of its scroll area.
 * On a phone the comment sheet covers the lower part, so only the upper part is safe.
 * On a wide screen the comments sit beside the content, so almost the whole area is safe.
 * It does nothing when the element is already in the safe part.
 */
export function revealInUpperArea(element: Element): void {
  const scroller = scrollParent(element);
  const view = scroller ? scroller.getBoundingClientRect() : new DOMRect(0, 0, window.innerWidth, window.innerHeight);
  const rect = element.getBoundingClientRect();
  const isWide = window.matchMedia(WIDE_QUERY).matches;
  const safeTop = view.top + view.height * 0.02;
  // The sheet with a thread covers about the lower 60% of a phone screen. The top bar takes the first rows.
  const safeBottom = view.top + view.height * (isWide ? 0.85 : 0.25);
  if (rect.top >= safeTop && rect.top <= safeBottom) return;

  const delta = rect.top - (view.top + view.height * 0.15);
  const behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth';
  if (scroller) scroller.scrollBy({ top: delta, behavior });
  else window.scrollBy({ top: delta, behavior });
}

/** Scrolls the scroll area of the element back to the top. */
export function scrollToTop(element: Element): void {
  const scroller = scrollParent(element);
  if (scroller) scroller.scrollTo({ top: 0 });
  else window.scrollTo({ top: 0 });
}
