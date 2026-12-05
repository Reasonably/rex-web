import type { ArtifactDetail, ArtifactKind } from '@artifact-server/shared';

const KIND_LABELS: Record<ArtifactKind, string> = {
  markdown: 'Markdown',
  html: 'HTML',
  image: '이미지',
  pdf: 'PDF',
  apk: 'APK',
  other: '그 밖의 파일',
};

export const ARTIFACT_KINDS: ArtifactKind[] = ['markdown', 'html', 'image', 'pdf', 'apk', 'other'];

export function kindLabel(kind: ArtifactKind): string {
  return KIND_LABELS[kind] ?? kind;
}

export function isArtifactKind(value: string | null): value is ArtifactKind {
  return value !== null && (ARTIFACT_KINDS as string[]).includes(value);
}

/** 1536 -> "1.5KB". Uses 1024 steps, like Finder shows for small files. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const text = unit === 0 || value >= 100 ? String(Math.round(value)) : value.toFixed(1).replace(/\.0$/, '');
  return `${text}${units[unit]}`;
}

/** Encodes each path segment and keeps the slashes. */
export function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

/** URL of a file of the viewed version on the content origin. */
export function contentUrl(
  artifact: Pick<ArtifactDetail, 'contentBase'>,
  path: string,
  options: { download?: boolean } = {},
): string {
  const url = `${artifact.contentBase}${encodePath(path)}`;
  return options.download ? `${url}?download=1` : url;
}

/** Last segment of a POSIX path. */
export function fileName(path: string): string {
  const index = path.lastIndexOf('/');
  return index === -1 ? path : path.slice(index + 1);
}

/**
 * App route of an artifact. Without a version it follows the latest version.
 * `info` adds ?info=1. Kind html needs it: without it the server redirects the route to the content origin.
 */
export function artifactPath(id: string, version?: number, options: { info?: boolean } = {}): string {
  const base = `/a/${encodeURIComponent(id)}`;
  const path = version === undefined ? base : `${base}/v/${version}`;
  return options.info ? `${path}?info=1` : path;
}
