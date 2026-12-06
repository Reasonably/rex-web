import DOMPurify from 'dompurify';
import MarkdownIt from 'markdown-it';
import type { StateCore, Token } from 'markdown-it';
import { highlightCode } from './highlight.ts';
import { contentPathOf, folderUrl, isMarkdownPath, resolveUrl } from './paths.ts';

export const LINE_START = 'data-line-start';
export const LINE_END = 'data-line-end';

/** Class of a code block with a Mermaid diagram. */
export const MERMAID_CLASS = 'md-mermaid';

/** DOMPurify puts this before every id (SANITIZE_NAMED_PROPS), so an id cannot shadow a property of window. */
export const ID_PREFIX = 'user-content-';

export interface RenderContext {
  /** Base URL of the version folder, with a trailing slash. */
  contentBase: string;
  /** Path of the document inside the version folder. */
  path: string;
  /** Markdown files of the version. A link to one of them opens inside the viewer. */
  markdownPaths: ReadonlySet<string>;
  /** App URL that shows a Markdown file of the version. `hash` is empty or starts with "#". */
  fileHref: (path: string, hash: string) => string;
}

const md = new MarkdownIt({ html: true, linkify: true, typographer: false, breaks: false });

// File names such as "PLAN.md" look like domain names. Link only URLs that carry a scheme.
md.linkify.set({ fuzzyLink: false, fuzzyEmail: false });

const escapeHtml = md.utils.escapeHtml;

/** GitHub style heading id: lowercase, punctuation removed, spaces to hyphens. */
function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, '')
    .replace(/ /g, '-');
}

function inlineText(token: Token | undefined): string {
  if (!token) return '';
  if (!token.children) return token.content;
  return token.children
    .filter((child) => child.type === 'text' || child.type === 'code_inline')
    .map((child) => child.content)
    .join('');
}

function isListOpen(token: Token): boolean {
  return token.type === 'bullet_list_open' || token.type === 'ordered_list_open';
}

/** 0-based exclusive end line of the own text of a list item: the line where its first nested list starts. */
function ownEndOfListItem(tokens: Token[], index: number): number | null {
  const item = tokens[index];
  for (let i = index + 1; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.level <= item.level) return null;
    if (isListOpen(token) && token.level === item.level + 1 && token.map) return token.map[0];
  }
  return null;
}

const TASK_MARK = /^\[([ xX])\]\s+/;

/** Turns "- [ ] text" and "- [x] text" into a task item with a read-only checkbox. */
function markTaskItem(state: StateCore, index: number): void {
  const tokens = state.tokens;
  const inline = tokens[index];
  if (index < 2 || tokens[index - 1].type !== 'paragraph_open' || tokens[index - 2].type !== 'list_item_open') return;
  const first = inline.children?.[0];
  if (!first || first.type !== 'text') return;
  const match = TASK_MARK.exec(first.content);
  if (!match) return;

  first.content = first.content.slice(match[0].length);
  const box = new state.Token('html_inline', '', 0);
  box.content = `<input type="checkbox" disabled${match[1] === ' ' ? '' : ' checked'}> `;
  inline.children?.unshift(box);

  const item = tokens[index - 2];
  item.attrJoin('class', 'md-task');
  for (let i = index - 3; i >= 0; i -= 1) {
    if (isListOpen(tokens[i]) && tokens[i].level === item.level - 1) {
      if (!String(tokens[i].attrGet('class') ?? '').includes('md-task-list')) tokens[i].attrJoin('class', 'md-task-list');
      break;
    }
  }
}

// Adds source line ranges, heading ids, and task list marks to the token stream.
md.core.ruler.push('artifact_annotate', (state) => {
  const lines = state.src.split('\n');
  const tokens = state.tokens;
  const usedIds = new Map<string, number>();

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];

    if (token.type === 'heading_open') {
      const base = slugify(inlineText(tokens[i + 1]));
      if (base !== '') {
        const count = usedIds.get(base) ?? 0;
        usedIds.set(base, count + 1);
        token.attrSet('id', count === 0 ? base : `${base}-${count}`);
      }
    }

    if (token.type === 'inline') markTaskItem(state, i);

    // The parser writes column alignment as an inline style. The sanitizer drops inline styles, so use a class.
    if (token.type === 'th_open' || token.type === 'td_open') {
      const align = /text-align:\s*(center|right)/.exec(String(token.attrGet('style') ?? ''));
      token.attrs = (token.attrs ?? []).filter(([name]) => name !== 'style');
      if (align) token.attrJoin('class', `md-align-${align[1]}`);
    }

    if (!token.map || token.nesting === -1) continue;
    const isItem = token.type === 'list_item_open' || token.type === 'tr_open';
    if (token.level !== 0 && !isItem) continue;

    const start = token.map[0];
    let end = token.map[1];
    if (token.type === 'list_item_open') {
      const ownEnd = ownEndOfListItem(tokens, i);
      if (ownEnd !== null && ownEnd > start) end = ownEnd;
    }
    while (end > start + 1 && (lines[end - 1] ?? '').trim() === '') end -= 1;

    // token.map is 0-based with an exclusive end. The attributes are 1-based and inclusive.
    token.attrSet(LINE_START, String(start + 1));
    token.attrSet(LINE_END, String(Math.max(end, start + 1)));
  }
});

md.renderer.rules.fence = (tokens, idx, _options, _env, slf) => {
  const token = tokens[idx];
  const language = md.utils.unescapeAll(token.info).trim().split(/\s+/)[0] ?? '';
  // A Mermaid block shows its source until mermaid.ts draws the diagram in its place.
  if (language.toLowerCase() === 'mermaid') {
    token.attrJoin('class', MERMAID_CLASS);
    return `<pre${slf.renderAttrs(token)}><code>${escapeHtml(token.content)}</code></pre>\n`;
  }
  const html = highlightCode(token.content, language) ?? escapeHtml(token.content);
  const languageAttr = language === '' ? '' : ` data-language="${escapeHtml(language)}"`;
  return `<pre${slf.renderAttrs(token)}><code class="hljs"${languageAttr}>${html}</code></pre>\n`;
};

// A wide table scrolls sideways inside its own box.
md.renderer.rules.table_open = (tokens, idx, options, _env, slf) =>
  `<div class="md-table-wrap">${slf.renderToken(tokens, idx, options)}`;
md.renderer.rules.table_close = () => '</table></div>\n';

// Raw HTML must not carry attributes that the viewer trusts.
function neutralize(html: string): string {
  return html.replace(/\bdata-(line|md)-/gi, 'data-x-$1-');
}

md.renderer.rules.html_inline = (tokens, idx) => neutralize(tokens[idx].content);

md.renderer.rules.html_block = (tokens, idx) => {
  const token = tokens[idx];
  const html = neutralize(token.content);
  const start = token.attrGet(LINE_START);
  const end = token.attrGet(LINE_END);
  if (start === null || end === null) return html;
  // No wrapper element: a block such as <details> can stay open across the next Markdown blocks.
  return html.replace(/^(\s*<[A-Za-z][\w-]*)(?=[\s/>])/, `$1 ${LINE_START}="${start}" ${LINE_END}="${end}"`);
};

const FRONT_MATTER_KEY = /^[A-Za-z0-9_-]+\s*:/;

/**
 * Shows YAML front matter as a code block. Without this, Markdown reads it as a rule and a heading.
 * It swaps only the two delimiter lines, so every line keeps its number.
 */
function fenceFrontMatter(source: string): string {
  const lines = source.split('\n');
  if (lines[0]?.trim() !== '---' || !FRONT_MATTER_KEY.test(lines[1] ?? '')) return source;
  const close = lines.findIndex((line, index) => index > 1 && line.trim() === '---');
  if (close === -1 || lines.slice(1, close).some((line) => line.startsWith('```'))) return source;
  lines[0] = '```yaml';
  lines[close] = '```';
  return lines.join('\n');
}

function setExternal(link: Element, rel: string): void {
  link.setAttribute('target', '_blank');
  link.setAttribute('rel', rel);
}

function rewriteLink(link: Element, base: string, context: RenderContext): void {
  const raw = (link.getAttribute('href') ?? '').trim();
  if (raw === '') return;
  if (raw.startsWith('#')) {
    link.setAttribute('data-md-link', 'hash');
    return;
  }
  const url = resolveUrl(raw, base);
  if (url === null) return;

  const path = contentPathOf(url, context.contentBase);
  if (path !== null && isMarkdownPath(path) && context.markdownPaths.has(path)) {
    link.setAttribute('data-md-link', 'file');
    link.setAttribute('data-md-path', path);
    link.setAttribute('data-md-hash', url.hash);
    link.setAttribute('href', context.fileHref(path, url.hash));
    return;
  }
  link.setAttribute('href', url.href);
  // A file of this artifact is our own content. Any other site gets no referrer.
  setExternal(link, path !== null ? 'noopener' : 'noopener noreferrer');
}

/** Resolves relative URLs and locks down the few interactive elements that pass the sanitizer. */
function finish(fragment: DocumentFragment, context: RenderContext): void {
  const base = folderUrl(context.contentBase, context.path);

  for (const link of fragment.querySelectorAll('a[href]')) rewriteLink(link, base, context);

  for (const media of fragment.querySelectorAll('img[src], video[src], audio[src], source[src]')) {
    const url = resolveUrl(media.getAttribute('src') ?? '', base);
    if (url !== null) media.setAttribute('src', url.href);
  }
  for (const media of fragment.querySelectorAll('[srcset]')) media.removeAttribute('srcset');
  for (const video of fragment.querySelectorAll('video[poster]')) {
    const url = resolveUrl(video.getAttribute('poster') ?? '', base);
    if (url !== null) video.setAttribute('poster', url.href);
  }
  // No lazy loading: an image that loads late moves the blocks under a pin or a heading the user just jumped to.
  for (const image of fragment.querySelectorAll('img')) {
    image.removeAttribute('loading');
    image.setAttribute('decoding', 'async');
  }

  for (const input of fragment.querySelectorAll('input')) {
    if (input.getAttribute('type') === 'checkbox') input.setAttribute('disabled', '');
    else input.remove();
  }
}

/**
 * Renders Markdown to sanitized DOM.
 * The fragment belongs to an inert document, so no image loads before the URLs are final.
 * Mount it with `document.importNode(fragment, true)`.
 */
export function renderMarkdown(source: string, context: RenderContext): DocumentFragment {
  const html = md.render(fenceFrontMatter(source.replace(/^﻿/, '')));
  const fragment = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    USE_PROFILES: { html: true },
    SANITIZE_NAMED_PROPS: true,
    FORBID_TAGS: ['style', 'form', 'button', 'select', 'textarea', 'dialog'],
    // An inline style could draw over the app, outside the document box.
    FORBID_ATTR: ['style'],
  });
  finish(fragment, context);
  return fragment;
}
