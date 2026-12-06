import type { MarkdownAnchor } from '@artifact-server/shared';
import { LINE_END, LINE_START } from './render.ts';
import { SOURCE_ATTR } from './mermaid.ts';

const BLOCK_SELECTOR = `[${LINE_START}]`;
const QUOTE_LENGTH = 200;

export interface LineRange {
  lineStart: number;
  lineEnd: number;
}

export function lineRange(block: Element): LineRange {
  const lineStart = Number(block.getAttribute(LINE_START)) || 1;
  const lineEnd = Number(block.getAttribute(LINE_END)) || lineStart;
  return { lineStart, lineEnd: Math.max(lineStart, lineEnd) };
}

export function allBlocks(root: Element): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(BLOCK_SELECTOR));
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

const textCache = new WeakMap<Element, string>();

/** Plain text of a block on one line. A list item gives its own text, without its nested lists. */
export function blockText(block: Element): string {
  const cached = textCache.get(block);
  if (cached !== undefined) return cached;

  let text: string;
  // A drawn Mermaid diagram keeps the text of its source, so a pin finds it before and after the drawing.
  const source = block.getAttribute(SOURCE_ATTR);
  if (source !== null) {
    text = collapse(source);
  } else if (block.tagName === 'TR') {
    text = Array.from(block.children, (cell) => collapse(cell.textContent ?? '')).join(' | ');
  } else if (block.tagName === 'LI') {
    const copy = block.cloneNode(true) as Element;
    for (const nested of copy.querySelectorAll('ul, ol')) nested.remove();
    text = collapse(copy.textContent ?? '');
  } else {
    text = collapse(block.textContent ?? '');
  }
  if (text === '') text = collapse(block.querySelector('img')?.getAttribute('alt') ?? '');

  textCache.set(block, text);
  return text;
}

/** Quote of an anchor: the block text, cut to 200 characters. */
export function blockQuote(block: Element): string {
  return Array.from(blockText(block)).slice(0, QUOTE_LENGTH).join('').trim();
}

export function anchorOfBlock(block: Element, path: string): MarkdownAnchor {
  return { type: 'markdown', path, ...lineRange(block), quote: blockQuote(block) };
}

function distanceToY(element: Element, y: number): number {
  const rect = element.getBoundingClientRect();
  if (y < rect.top) return rect.top - y;
  if (y > rect.bottom) return y - rect.bottom;
  return 0;
}

/** Nearest block by vertical distance. Later blocks win a tie, because they are the inner ones. */
function nearestByY(blocks: HTMLElement[], y: number): HTMLElement | null {
  let best: HTMLElement | null = null;
  let bestDistance = Infinity;
  for (const block of blocks) {
    const distance = distanceToY(block, y);
    if (distance <= bestDistance) {
      best = block;
      bestDistance = distance;
    }
  }
  return best;
}

const ITEMS_OF_GROUP = `:scope > li${BLOCK_SELECTOR}, :scope > * > tr${BLOCK_SELECTOR}`;

/**
 * Block that a tap picks: the innermost block under the pointer.
 * A tap on the gap between list items or table rows picks the nearest item.
 * A tap between blocks picks the nearest block.
 */
export function blockAtPoint(root: Element, target: EventTarget | null, clientY: number): HTMLElement | null {
  if (!(target instanceof Element) || target.closest('.av-pin') !== null) return null;
  // The gutter around the document counts as a tap between blocks.
  const hit = root.contains(target) ? target.closest<HTMLElement>(BLOCK_SELECTOR) : null;
  if (hit === null || !root.contains(hit)) return nearestByY(allBlocks(root), clientY);

  // The pointer is on a list or a table itself, not on one of its items.
  const group = target.closest('ul, ol, table');
  if (group !== null && hit.contains(group)) {
    const items = Array.from(group.querySelectorAll<HTMLElement>(ITEMS_OF_GROUP));
    return nearestByY(items, clientY) ?? hit;
  }
  return hit;
}

export interface ResolvedBlock {
  block: HTMLElement;
  /** True when neither the quote nor the exact line range matched. The block is a guess. */
  isApproximate: boolean;
}

function rangeDistance(block: Element, anchor: MarkdownAnchor): number {
  const range = lineRange(block);
  return Math.abs(range.lineStart - anchor.lineStart) + Math.abs(range.lineEnd - anchor.lineEnd);
}

/** Closest block by line range. Later blocks win a tie, because they are the inner ones. */
function closest(blocks: HTMLElement[], anchor: MarkdownAnchor): HTMLElement | null {
  let best: HTMLElement | null = null;
  let bestDistance = Infinity;
  for (const block of blocks) {
    const distance = rangeDistance(block, anchor);
    if (distance <= bestDistance) {
      best = block;
      bestDistance = distance;
    }
  }
  return best;
}

const bigramCache = new WeakMap<Element, Map<string, number>>();

function bigramsOf(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (let index = 0; index < text.length - 1; index += 1) {
    const pair = text.slice(index, index + 2);
    counts.set(pair, (counts.get(pair) ?? 0) + 1);
  }
  return counts;
}

function blockBigrams(block: Element): Map<string, number> {
  let counts = bigramCache.get(block);
  if (counts === undefined) {
    counts = bigramsOf(blockQuote(block));
    bigramCache.set(block, counts);
  }
  return counts;
}

/** Dice coefficient of two bigram sets, 0..1. */
function similarity(a: Map<string, number>, b: Map<string, number>): number {
  let total = 0;
  let shared = 0;
  for (const count of a.values()) total += count;
  for (const [pair, count] of b) {
    total += count;
    shared += Math.min(count, a.get(pair) ?? 0);
  }
  return total === 0 ? 0 : (2 * shared) / total;
}

/** A block must share this much of its text with the quote to count as the edited block. */
const SIMILAR_ENOUGH = 0.6;

/** The block whose text is most like the quote. An agent usually edits the block a comment points at. */
function mostSimilar(blocks: HTMLElement[], anchor: MarkdownAnchor, quote: string): HTMLElement | null {
  if (quote.length < 8) return null;
  const wanted = bigramsOf(quote);
  let best: HTMLElement[] = [];
  let bestScore = SIMILAR_ENOUGH;
  for (const block of blocks) {
    const score = similarity(wanted, blockBigrams(block));
    if (score > bestScore) {
      best = [block];
      bestScore = score;
    } else if (score === bestScore && best.length > 0) {
      best.push(block);
    }
  }
  return closest(best, anchor);
}

/**
 * Finds the block of an anchor.
 * `sameVersion` anchors trust their line range. An anchor of another version can point at lines that moved,
 * so the quote goes first: the block whose text starts with the quote, nearest to the old lines.
 * Then comes the block with the most similar text, because the text itself can change between versions.
 * The line range is the fallback.
 */
export function resolveAnchor(root: Element, anchor: MarkdownAnchor, sameVersion: boolean): ResolvedBlock | null {
  const blocks = allBlocks(root);
  if (blocks.length === 0) return null;

  const exact = closest(
    blocks.filter((block) => rangeDistance(block, anchor) === 0),
    anchor,
  );
  if (sameVersion && exact !== null) return { block: exact, isApproximate: false };

  const quote = collapse(anchor.quote);
  if (quote !== '') {
    const byQuote = closest(
      blocks.filter((block) => blockText(block).startsWith(quote)),
      anchor,
    );
    if (byQuote !== null) return { block: byQuote, isApproximate: false };
    const similar = sameVersion ? null : mostSimilar(blocks, anchor, quote);
    if (similar !== null) return { block: similar, isApproximate: true };
  }

  if (exact !== null) return { block: exact, isApproximate: !sameVersion };

  const containing = blocks.filter((block) => {
    const range = lineRange(block);
    return range.lineStart <= anchor.lineStart && anchor.lineStart <= range.lineEnd;
  });
  const fallback = closest(containing.length > 0 ? containing : blocks, anchor);
  return fallback === null ? null : { block: fallback, isApproximate: true };
}
