import { useEffect, useRef } from 'react';
import type { CSSProperties, MouseEvent } from 'react';

export type PinTone = 'open' | 'old' | 'resolved' | 'draft';

export interface PagePin {
  key: string;
  /** Thread id. null for the draft pin. */
  threadId: number | null;
  /** Pin number, or a plus sign for the draft pin. */
  label: string;
  /** Position inside the page, 0..1 from the top-left corner. */
  x: number;
  y: number;
  tone: PinTone;
  isSelected: boolean;
}

// The tap target is larger than the circle, so a finger hits it.
const TARGET = 40;
const CIRCLE = 28;

// The page column sits in a light Theme, because PDF paper is light. So these tokens take their light values.
const TONES: Record<PinTone, CSSProperties> = {
  // The same blue as the pin number in the comment list.
  open: { background: 'var(--color-info)', color: 'var(--color-on-info)', border: '2px solid var(--color-on-info)' },
  // Written on another version. The spot can be off, so the pin looks lighter.
  old: {
    background: 'var(--color-background-surface)',
    color: 'var(--color-text-info)',
    border: '2px dashed var(--color-info)',
  },
  resolved: {
    background: 'var(--color-border-emphasized)',
    color: 'var(--color-text-primary)',
    border: '2px solid var(--color-background-surface)',
  },
  draft: { background: 'var(--color-warning)', color: 'var(--color-on-warning)', border: '2px solid var(--color-on-warning)' },
};

function pinTitle(pin: PagePin): string {
  if (pin.tone === 'draft') return '새 핀';
  if (pin.tone === 'resolved') return `${pin.label}번 핀, 해결한 댓글`;
  return `${pin.label}번 핀`;
}

/** Numbered circle over a page. The center of the circle is the spot of the pin. */
export function PinMark({ pin, onSelect }: { pin: PagePin; onSelect: (threadId: number) => void }) {
  const circleRef = useRef<HTMLSpanElement>(null);
  const isLively = pin.isSelected || pin.tone === 'draft';

  // A short pulse shows where the pin is after a scroll.
  useEffect(() => {
    const circle = circleRef.current;
    if (!isLively || circle === null || typeof circle.animate !== 'function') return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const animation = circle.animate(
      [{ transform: 'scale(1)' }, { transform: 'scale(1.45)' }, { transform: 'scale(1)' }],
      { duration: 520, iterations: 2, easing: 'ease-in-out' },
    );
    return () => animation.cancel();
  }, [isLively]);

  const position: CSSProperties = {
    position: 'absolute',
    // Keep the whole target inside the page, so a pin at the edge does not widen the scroll area.
    left: `clamp(${TARGET / 2}px, ${pin.x * 100}%, calc(100% - ${TARGET / 2}px))`,
    top: `clamp(${TARGET / 2}px, ${pin.y * 100}%, calc(100% - ${TARGET / 2}px))`,
    width: TARGET,
    height: TARGET,
    transform: 'translate(-50%, -50%)',
    zIndex: pin.isSelected ? 2 : 1,
    display: 'grid',
    placeItems: 'center',
    pointerEvents: 'auto',
  };

  const circle = (
    <span
      ref={circleRef}
      style={{
        boxSizing: 'border-box',
        minWidth: CIRCLE,
        height: CIRCLE,
        padding: '0 var(--spacing-1)',
        borderRadius: 'var(--radius-full)',
        display: 'grid',
        placeItems: 'center',
        fontSize: 'var(--text-supporting-size)',
        fontWeight: 'var(--font-weight-bold)',
        lineHeight: 1,
        fontVariantNumeric: 'tabular-nums',
        whiteSpace: 'nowrap',
        boxShadow: pin.isSelected
          ? '0 0 0 3px var(--color-background-surface), 0 0 0 6px var(--color-info), var(--shadow-high)'
          : 'var(--shadow-med)',
        ...TONES[pin.tone],
      }}
    >
      {pin.label}
    </span>
  );

  if (pin.threadId === null) {
    return (
      <span role="img" aria-label={pinTitle(pin)} style={{ ...position, pointerEvents: 'none' }}>
        {circle}
      </span>
    );
  }

  const threadId = pin.threadId;
  const handleClick = (event: MouseEvent) => {
    // The page under the pin must not take this tap as a new spot.
    event.stopPropagation();
    onSelect(threadId);
  };

  return (
    <button
      type="button"
      data-pin={threadId}
      aria-label={pinTitle(pin)}
      aria-pressed={pin.isSelected}
      onClick={handleClick}
      style={{
        ...position,
        padding: 0,
        border: 0,
        background: 'none',
        font: 'inherit',
        cursor: 'pointer',
        touchAction: 'manipulation',
      }}
    >
      {circle}
    </button>
  );
}
