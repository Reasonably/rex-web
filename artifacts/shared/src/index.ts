// Shared contract between server, web app, toolbar script, and CLI.
// Read docs/CONTRACT.md together with this file.
// Do not change this file without telling the orchestrator. Other agents build against it.

// ---------- Basic types ----------

/** Artifact kind. The server derives it from the entry file. */
export type ArtifactKind = 'markdown' | 'html' | 'image' | 'pdf' | 'apk' | 'other';

export type AuthorKind = 'user' | 'agent';
export type CommentStatus = 'open' | 'resolved';

/** Lowercase letters, digits, dot, underscore, hyphen. Must start with a letter or digit. Max 64 chars. */
export const SLUG_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** Header that every non-GET /api request must carry. Value: 'web' | 'panel' | 'cli'. */
export const CLIENT_HEADER = 'X-Artifact-Client';

// ---------- Files and versions ----------

export interface FileEntry {
  /** POSIX path relative to the version folder. Example: "index.html", "img/a.png". */
  path: string;
  size: number;
  mime: string;
}

export interface ApkInfo {
  packageName?: string;
  versionName?: string;
  versionCode?: string;
  label?: string;
  minSdk?: string;
  targetSdk?: string;
}

export interface SourceInfo {
  /** Working directory of the agent when it published. */
  cwd?: string;
  gitBranch?: string;
  gitCommit?: string;
  /** Absolute path of the file or folder the agent published. */
  originalPath?: string;
}

export interface VersionInfo {
  /** 1-based version number. */
  number: number;
  /** Kind of this version, from its entry file. Versions of one artifact can differ in kind. */
  kind: ArtifactKind;
  /** Entry file path inside the version folder. */
  entry: string;
  /** Optional note from the agent about what changed. */
  note: string | null;
  agent: string | null;
  source: SourceInfo;
  fileCount: number;
  totalSize: number;
  /** Only for kind 'apk', best effort. */
  apk: ApkInfo | null;
  /** True when an HTML file of this version holds the attribute data-artifact-form. */
  hasForm: boolean;
  /** ISO 8601 UTC. */
  createdAt: string;
}

// ---------- Artifacts ----------

export interface ArtifactSummary {
  /** Short random id used in URLs. Example: "k3x9p2aq". */
  id: string;
  project: string;
  slug: string;
  title: string;
  description: string | null;
  /** Kind of the latest version. For another version use VersionInfo.kind. */
  kind: ArtifactKind;
  latestVersion: number;
  /** Latest version details. */
  latest: VersionInfo;
  archived: boolean;
  /** True when the latest version is newer than the version the user last opened. */
  unseen: boolean;
  /** Open threads. Replies are not counted. */
  openCommentCount: number;
  /** All threads, open and resolved. Replies are not counted. */
  commentCount: number;
  /** Submissions on the latest version. */
  submissionCount: number;
  /** True when the latest version has a form and no submission yet. */
  awaitingAnswer: boolean;
  createdAt: string;
  /** Time of the latest publish. Comments and edits do not change it. */
  updatedAt: string;
  /**
   * URL the user opens. App origin, path /a/<id>.
   * The server builds it from the request host. See CONTRACT.md "Origins".
   */
  url: string;
}

export interface ArtifactDetail extends ArtifactSummary {
  /** All versions, newest first. */
  versions: VersionInfo[];
  /** Version whose files are listed below. Defaults to the latest. */
  version: number;
  files: FileEntry[];
  /**
   * Base URL of the version folder on the content origin, with trailing slash.
   * Example: "https://my-mac.tail1234.ts.net:8444/c/k3x9p2aq/3/".
   */
  contentBase: string;
}

export interface ProjectSummary {
  slug: string;
  artifactCount: number;
  openCommentCount: number;
  updatedAt: string;
}

// ---------- Anchors (what a pin points at) ----------

export interface MarkdownAnchor {
  type: 'markdown';
  /** File path inside the version folder. */
  path: string;
  /** 1-based source line range of the block, inclusive. */
  lineStart: number;
  lineEnd: number;
  /** Plain text of the block, trimmed to 200 chars. */
  quote: string;
}

export interface HtmlAnchor {
  type: 'html';
  /** Page path inside the version folder. Example: "index.html", "pages/detail.html". */
  path: string;
  /** CSS selector that resolves to one element in the page. */
  selector: string;
  /** Position inside the element's bounding box, 0..1. */
  relX: number;
  relY: number;
  /** Visible text of the element, trimmed to 120 chars. Used to re-find the element and to tell the agent. */
  text: string;
  /** Tag name in lowercase, plus id and classes if any. Example: "button#submit.primary". */
  element: string;
  /** Viewport width in CSS px when the pin was made. */
  viewportWidth: number;
}

export interface ImageAnchor {
  type: 'image';
  path: string;
  /** Position inside the image, 0..1 from the top-left corner. */
  x: number;
  y: number;
}

export interface PdfAnchor {
  type: 'pdf';
  path: string;
  /** 1-based page number. */
  page: number;
  /** Position inside the page, 0..1 from the top-left corner. */
  x: number;
  y: number;
}

export type Anchor = MarkdownAnchor | HtmlAnchor | ImageAnchor | PdfAnchor;

// ---------- Comments ----------

export interface Comment {
  id: number;
  artifactId: string;
  /** Version the comment was written on. */
  version: number;
  /** null for a thread root. Replies point at the root. Replies never nest deeper. */
  parentId: number | null;
  authorKind: AuthorKind;
  /** "나" for the user by default. Agent name for agents. */
  authorName: string;
  body: string;
  /** Only roots carry an anchor. null means a general comment. */
  anchor: Anchor | null;
  /** Only meaningful on roots. Replies always have 'open'. */
  status: CommentStatus;
  createdAt: string;
  resolvedAt: string | null;
}

/** A root comment with its replies, oldest reply first. */
export interface Thread extends Comment {
  parentId: null;
  /**
   * Stable pin number within the artifact, 1-based, in creation order of roots.
   * The UI shows this number on the pin and in the list.
   */
  number: number;
  replies: Comment[];
}

/** Thread plus artifact context. Used by the CLI inbox. */
export interface ThreadWithArtifact extends Thread {
  artifact: Pick<ArtifactSummary, 'id' | 'project' | 'slug' | 'title' | 'kind' | 'latestVersion' | 'url'> & {
    /** originalPath of the version the comment was written on, if known. */
    originalPath: string | null;
  };
}

// ---------- Forms ----------
// A published HTML page marks a form with the attribute data-artifact-form="<name>".
// The toolbar takes over its submit event and sends the answers to the panel. The panel saves them.
// See CONTRACT.md section 12.

/** Form name. Letters, digits, dot, underscore, hyphen. Max 64 chars. */
export const FORM_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Name of a form whose data-artifact-form attribute is empty. */
export const DEFAULT_FORM_NAME = 'default';

/**
 * One value for each control name.
 * Radio group: the chosen value, or null when nothing is chosen.
 * Checkbox and multiple select: the chosen values, in page order. Empty when nothing is chosen.
 * Everything else: the text.
 */
export type AnswerValue = string | string[] | null;
export type Answers = Record<string, AnswerValue>;

export interface Submission {
  id: number;
  artifactId: string;
  /** Version the user answered on. */
  version: number;
  form: string;
  /** Page path inside the version folder. */
  path: string;
  answers: Answers;
  createdAt: string;
}

/** POST /api/artifacts/:id/submissions */
export interface CreateSubmissionRequest {
  form: string;
  /** Version the user was looking at. Defaults to the latest. */
  version?: number;
  path: string;
  answers: Answers;
}

// ---------- Events ----------
// The server keeps a log of what the user and the agents do. An agent waits on it with GET /api/events.
// See CONTRACT.md section 13.

/**
 * 'comment': a comment or a reply was written.
 * 'resolved': a thread changed to resolved.
 * 'reopened': a thread changed back to open through its status. A reply that reopens a thread is a 'comment'.
 * 'submission': a form was submitted.
 */
export const EVENT_TYPES = ['comment', 'resolved', 'reopened', 'submission'] as const;
export type EventType = (typeof EVENT_TYPES)[number];

interface EventBase {
  /** Position in the log. It grows by time and is never used again. Pass it as `after` to read on. */
  id: number;
  artifactId: string;
  /** Who did it. Comments: the author. Status changes and submissions: 'agent' for client 'cli', 'user' otherwise. */
  actor: AuthorKind;
  createdAt: string;
  /** originalPath is of the version the comment or the submission was written on. */
  artifact: ThreadWithArtifact['artifact'];
}

export type ArtifactEvent =
  /** commentId is the new comment. It is thread.id for a root and the id of one of thread.replies for a reply. */
  | (EventBase & { type: 'comment'; commentId: number; thread: Thread })
  | (EventBase & { type: 'resolved' | 'reopened'; thread: Thread })
  | (EventBase & { type: 'submission'; submission: Submission });

/** GET /api/events */
export interface EventsResponse {
  /** Oldest first. Events whose comment or submission was deleted are left out. */
  events: ArtifactEvent[];
  /** Pass this as `after` in the next request. No event is skipped and no event comes twice. */
  cursor: number;
}

// ---------- API payloads ----------

/** GET /api/config */
export interface ConfigResponse {
  appOrigin: string;
  contentOrigin: string;
  /** App origin through Tailscale Serve. The same for every request. The CLI prints it. */
  publicAppOrigin: string;
  /** True when the request came directly from this Mac, not through Tailscale Serve. */
  local: boolean;
  /** Absolute path of the inbox folder. Only present when local is true. */
  inboxDir?: string;
  /** Absolute path of the data folder. Only present when local is true. */
  dataDir?: string;
}

/** GET /api/stats */
export interface StatsResponse {
  artifactCount: number;
  versionCount: number;
  totalBytes: number;
}

/** POST /api/artifacts (local requests only) */
export interface PublishRequest {
  /** Name of the folder the CLI created inside inboxDir. */
  inbox: string;
  project: string;
  slug: string;
  title: string;
  description?: string;
  /** Entry file path inside the folder. The server picks one when it is missing. */
  entry?: string;
  note?: string;
  agent?: string;
  source?: SourceInfo;
}

export interface PublishResponse {
  artifact: ArtifactSummary;
  version: VersionInfo;
  /** True when this call created the artifact. False when it added a version. */
  created: boolean;
  /** Same as artifact.url, but always the tailnet HTTPS origin. This is what the agent gives the user. */
  url: string;
  /** Position of the event log right after this publish. An agent waits with GET /api/events?after=<cursor>. */
  cursor: number;
}

/** PATCH /api/artifacts/:id */
export interface UpdateArtifactRequest {
  title?: string;
  description?: string | null;
  archived?: boolean;
}

/** POST /api/artifacts/:id/comments */
export interface CreateCommentRequest {
  body: string;
  /** Version the user was looking at. Defaults to the latest. */
  version?: number;
  /** Root comment id when this is a reply. */
  parentId?: number;
  /** Only for roots. */
  anchor?: Anchor | null;
  /** Defaults: 'user' for client 'web' and 'panel', 'agent' for client 'cli'. */
  authorKind?: AuthorKind;
  authorName?: string;
}

/** PATCH /api/comments/:id */
export interface UpdateCommentRequest {
  body?: string;
  status?: CommentStatus;
}

export interface ApiError {
  error: {
    /** Machine code. Example: "not_found", "invalid_request", "local_only", "forbidden_host". */
    code: string;
    /** Korean message for people. */
    message: string;
  };
}

// ---------- Toolbar <-> comment panel messages (postMessage) ----------
// The toolbar runs in the published HTML page on the content origin.
// The panel is the app page /embed/comments inside an iframe on the app origin.
// Each side checks event.origin against the other origin and drops anything else.

export const TOOLBAR_SOURCE = 'artifact-toolbar';
export const PANEL_SOURCE = 'artifact-panel';

/** Minimal thread data the toolbar needs to draw pins. */
export interface PinInfo {
  id: number;
  number: number;
  status: CommentStatus;
  /** Version the comment was written on. */
  version: number;
  anchor: HtmlAnchor;
}

export type ToolbarToPanelMessage =
  /** User tapped a spot in comment mode. The panel opens the composer for this anchor. */
  | { source: typeof TOOLBAR_SOURCE; type: 'new-pin'; anchor: HtmlAnchor }
  /** User tapped an existing pin. The panel shows that thread. */
  | { source: typeof TOOLBAR_SOURCE; type: 'select-thread'; id: number }
  /** The toolbar opened the panel without a selection. The panel shows the list. */
  | { source: typeof TOOLBAR_SOURCE; type: 'show-list' }
  /**
   * User submitted a form. The panel saves the answers and answers with 'form-result'.
   * requestId is a number the toolbar picks. The result carries it back.
   */
  | { source: typeof TOOLBAR_SOURCE; type: 'submit-form'; requestId: number; form: string; answers: Answers };

export type PanelToToolbarMessage =
  /** Panel finished loading and listens for messages. */
  | { source: typeof PANEL_SOURCE; type: 'ready' }
  /**
   * Current pins for this artifact. Sent after 'ready', after every change, and after every refetch.
   * Contains every thread with an html anchor, for all pages of the artifact. The toolbar draws the pins
   * whose anchor.path is its own page. openCount counts all open threads, with or without anchor.
   * There is no "saved" message: a new pin at the spot of the draft tells the toolbar that the draft was saved.
   */
  | { source: typeof PANEL_SOURCE; type: 'threads'; pins: PinInfo[]; openCount: number }
  /** User pressed close in the panel. The toolbar hides the panel and removes the draft pin. */
  | { source: typeof PANEL_SOURCE; type: 'close' }
  /** User discarded the draft. The toolbar removes the draft pin. The panel stays open. */
  | { source: typeof PANEL_SOURCE; type: 'cancel-pin' }
  /**
   * User picked a thread in the list. The toolbar scrolls to its pin and highlights it.
   * For a pin on another page of the artifact, the toolbar goes to that page first.
   */
  | { source: typeof PANEL_SOURCE; type: 'locate'; id: number }
  /**
   * Newest submission of each form on the version of this page. Sent once after 'ready'.
   * The toolbar fills the forms of its page with these answers.
   */
  | { source: typeof PANEL_SOURCE; type: 'submissions'; items: Submission[] }
  /** Result of 'submit-form'. */
  | { source: typeof PANEL_SOURCE; type: 'form-result'; requestId: number; ok: true; submission: Submission }
  | { source: typeof PANEL_SOURCE; type: 'form-result'; requestId: number; ok: false; message: string };
