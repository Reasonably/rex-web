import type { CSSProperties } from 'react';
import type { CommentStatus } from '@artifact-server/shared';
import './pin.css';

interface PinButtonProps {
  /** Pin number of the thread. */
  number: number;
  threadId: number;
  status: CommentStatus;
  isSelected: boolean;
  /** The spot is a guess, because the anchor comes from another version. */
  isApproximate?: boolean;
  /** Where the viewer puts the pin. */
  style: CSSProperties;
  className?: string;
  onSelect: (threadId: number) => void;
}

/** Numbered circle of a thread. A tap selects the thread. */
export function PinButton({
  number,
  threadId,
  status,
  isSelected,
  isApproximate = false,
  style,
  className,
  onSelect,
}: PinButtonProps) {
  const state = status === 'resolved' ? '해결한 댓글' : '댓글';
  const note = isApproximate ? ', 다른 버전에서 남겨서 위치가 다를 수 있어요' : '';
  return (
    <button
      type="button"
      className={className ? `av-pin ${className}` : 'av-pin'}
      style={style}
      data-thread-id={threadId}
      data-status={status}
      data-selected={isSelected ? 'true' : undefined}
      data-approximate={isApproximate ? 'true' : undefined}
      aria-label={`${number}번 핀, ${state} 보기${note}`}
      aria-pressed={isSelected}
      onClick={(event) => {
        event.stopPropagation();
        onSelect(threadId);
      }}
    >
      {number}
    </button>
  );
}

interface DraftPinProps {
  style: CSSProperties;
  className?: string;
}

/** Mark of the comment the user is writing. It is not a button. */
export function DraftPin({ style, className }: DraftPinProps) {
  return (
    <span
      className={className ? `av-pin ${className}` : 'av-pin'}
      style={style}
      data-draft="true"
      role="img"
      aria-label="새 핀"
    >
      +
    </span>
  );
}

/**
 * Room below the content of a viewer. Render it while a thread is selected or a draft is open.
 * It has a height on a phone only, where the comment sheet covers the lower part of the screen.
 */
export function SheetSpace() {
  return <span className="av-sheet-space" aria-hidden="true" />;
}
