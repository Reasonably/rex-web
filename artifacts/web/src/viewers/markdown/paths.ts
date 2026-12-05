import { encodePath } from '../../format.ts';

const MARKDOWN_EXTENSION = /\.(md|markdown)$/i;

export function isMarkdownPath(path: string): boolean {
  return MARKDOWN_EXTENSION.test(path);
}

/** URL of the folder that holds `path`, with a trailing slash. Relative URLs of the document resolve against it. */
export function folderUrl(contentBase: string, path: string): string {
  const index = path.lastIndexOf('/');
  return index === -1 ? contentBase : `${contentBase}${encodePath(path.slice(0, index))}/`;
}

/** Resolves a URL of the document. Returns null when the URL is malformed. */
export function resolveUrl(raw: string, base: string): URL | null {
  try {
    return new URL(raw, base);
  } catch {
    return null;
  }
}

/**
 * Path inside the version folder that a resolved URL points at.
 * Returns null when the URL leaves the version folder.
 */
export function contentPathOf(url: URL, contentBase: string): string | null {
  const base = resolveUrl(contentBase, window.location.href);
  if (base === null || url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return null;
  const rest = url.pathname.slice(base.pathname.length);
  if (rest === '') return null;
  try {
    return rest.split('/').map(decodeURIComponent).join('/');
  } catch {
    return null;
  }
}
