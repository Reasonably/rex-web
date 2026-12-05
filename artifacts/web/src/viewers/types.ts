import type { Anchor, ArtifactDetail, Thread } from '@artifact-server/shared';

/** Contract between ArtifactPage and every viewer. See docs/CONTRACT.md section 8. */
export interface ViewerProps {
  artifact: ArtifactDetail;
  /** Threads of this artifact. Viewers draw pins for threads whose anchor they understand. */
  threads: Thread[];
  /** True while the user picks a spot for a new comment. */
  commentMode: boolean;
  /** The viewer calls this when the user picks a spot in comment mode. */
  onCreateAnchor: (anchor: Anchor) => void;
  /** The viewer calls this when the user taps a pin. */
  onSelectThread: (id: number) => void;
  /** Thread to highlight and scroll to. */
  selectedThreadId: number | null;
  /** Anchor of the draft comment, when the composer is open. The viewer draws a draft pin for it. */
  draftAnchor: Anchor | null;
}
