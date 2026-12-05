import type { Anchor } from '@artifact-server/shared';
import { fileName } from '../format.ts';

/** One short line that tells where a pin points. */
export function anchorSummary(anchor: Anchor | null): string {
  if (anchor === null) return '일반 댓글';
  switch (anchor.type) {
    case 'markdown':
      return anchor.lineStart === anchor.lineEnd
        ? `${anchor.lineStart}번째 줄`
        : `${anchor.lineStart}번째 줄부터 ${anchor.lineEnd}번째 줄`;
    case 'html':
      return `${anchor.path} 페이지`;
    case 'image':
      return `${fileName(anchor.path)} 이미지`;
    case 'pdf':
      return `${anchor.page}쪽`;
  }
}

/** Text of the place the pin points at, when the anchor carries one. */
export function anchorQuote(anchor: Anchor | null): string | null {
  if (anchor === null) return null;
  if (anchor.type === 'markdown') return anchor.quote.trim() || null;
  if (anchor.type === 'html') return anchor.text.trim() || anchor.element || null;
  return null;
}
