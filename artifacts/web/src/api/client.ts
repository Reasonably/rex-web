import { CLIENT_HEADER } from '@artifact-server/shared';
import type {
  ApiError,
  ArtifactDetail,
  ArtifactKind,
  ArtifactSummary,
  CommentStatus,
  ConfigResponse,
  CreateCommentRequest,
  CreateSubmissionRequest,
  ProjectSummary,
  PublishRequest,
  PublishResponse,
  StatsResponse,
  Submission,
  Thread,
  ThreadWithArtifact,
  UpdateArtifactRequest,
  UpdateCommentRequest,
} from '@artifact-server/shared';

/** Value of the X-Artifact-Client header. The embed page uses 'panel'. */
export type ApiClientName = 'web' | 'panel';

/** Error thrown by every client call. `code` comes from ApiError when the server sent one. */
export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
  }

  get isNotFound(): boolean {
    return this.status === 404 || this.code === 'not_found';
  }
}

export interface ArtifactListQuery {
  project?: string;
  kind?: ArtifactKind;
  /** '0' hides archived items (default), '1' shows only archived items, 'all' shows both. */
  archived?: '0' | '1' | 'all';
  q?: string;
}

export interface SubmissionQuery {
  /** A version number, or 'latest'. Without it the list holds every version. */
  version?: number | 'latest';
  form?: string;
  /** True gives only the newest submission of each form and version. */
  latestOnly?: boolean;
}

export interface CommentInboxQuery {
  project?: string;
  artifact?: string;
  status?: CommentStatus | 'all';
}

type QueryValue = string | number | undefined | null;

function withQuery(path: string, query?: Record<string, QueryValue>): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `${path}?${text}` : path;
}

function isApiError(value: unknown): value is ApiError {
  if (typeof value !== 'object' || value === null) return false;
  const error = (value as { error?: unknown }).error;
  if (typeof error !== 'object' || error === null) return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return typeof code === 'string' && typeof message === 'string';
}

async function request<T>(
  client: ApiClientName,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<T> {
  const headers: Record<string, string> = { [CLIENT_HEADER]: client, Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiRequestError(0, 'network_error', '서버에 연결하지 못했어요.');
  }

  if (response.status === 204) return undefined as T;

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = undefined;
  }

  if (!response.ok) {
    if (isApiError(payload)) {
      throw new ApiRequestError(response.status, payload.error.code, payload.error.message);
    }
    throw new ApiRequestError(response.status, 'http_error', `요청이 실패했어요. (상태 코드 ${response.status})`);
  }
  if (payload === undefined) {
    throw new ApiRequestError(response.status, 'invalid_response', '서버의 응답을 읽지 못했어요.');
  }
  return payload as T;
}

const seg = encodeURIComponent;

/** Typed client for every endpoint in docs/CONTRACT.md section 4. */
export function createApiClient(client: ApiClientName) {
  const get = <T>(path: string, query?: Record<string, QueryValue>) =>
    request<T>(client, 'GET', withQuery(path, query));

  return {
    client,

    getConfig: () => get<ConfigResponse>('/api/config'),
    getStats: () => get<StatsResponse>('/api/stats'),
    listProjects: () => get<ProjectSummary[]>('/api/projects'),

    listArtifacts: (query: ArtifactListQuery = {}) =>
      get<ArtifactSummary[]>('/api/artifacts', { ...query }),
    getArtifact: (id: string, version?: number) =>
      get<ArtifactDetail>(`/api/artifacts/${seg(id)}`, { version }),
    getArtifactBySlug: (project: string, slug: string) =>
      get<ArtifactDetail>(`/api/artifacts/by-slug/${seg(project)}/${seg(slug)}`),
    /** Local requests only. The CLI is the real caller. */
    publishArtifact: (body: PublishRequest) =>
      request<PublishResponse>(client, 'POST', '/api/artifacts', body),
    updateArtifact: (id: string, body: UpdateArtifactRequest) =>
      request<ArtifactSummary>(client, 'PATCH', `/api/artifacts/${seg(id)}`, body),
    markSeen: (id: string) =>
      request<ArtifactSummary>(client, 'POST', `/api/artifacts/${seg(id)}/seen`),
    deleteArtifact: (id: string) =>
      request<void>(client, 'DELETE', `/api/artifacts/${seg(id)}`),

    listThreads: (artifactId: string, status: CommentStatus | 'all' = 'all') =>
      get<Thread[]>(`/api/artifacts/${seg(artifactId)}/comments`, { status }),
    createComment: (artifactId: string, body: CreateCommentRequest) =>
      request<Thread>(client, 'POST', `/api/artifacts/${seg(artifactId)}/comments`, body),
    listCommentInbox: (query: CommentInboxQuery = {}) =>
      get<ThreadWithArtifact[]>('/api/comments', { ...query }),
    getComment: (id: number) => get<ThreadWithArtifact>(`/api/comments/${id}`),
    updateComment: (id: number, body: UpdateCommentRequest) =>
      request<Thread>(client, 'PATCH', `/api/comments/${id}`, body),
    deleteComment: (id: number) => request<void>(client, 'DELETE', `/api/comments/${id}`),

    listSubmissions: (artifactId: string, query: SubmissionQuery = {}) =>
      get<Submission[]>(`/api/artifacts/${seg(artifactId)}/submissions`, {
        version: query.version,
        form: query.form,
        latest: query.latestOnly ? '1' : undefined,
      }),
    createSubmission: (artifactId: string, body: CreateSubmissionRequest) =>
      request<Submission>(client, 'POST', `/api/artifacts/${seg(artifactId)}/submissions`, body),
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;

/** Client for the app pages. */
export const api = createApiClient('web');
/** Client for /embed/comments. */
export const panelApi = createApiClient('panel');

export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return '알 수 없는 오류가 생겼어요.';
}
