import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PANEL_SOURCE, TOOLBAR_SOURCE } from '@artifact-server/shared';
import type { Answers, HtmlAnchor, PanelToToolbarMessage, PinInfo, Thread } from '@artifact-server/shared';
import { Banner } from '@astryxdesign/core/Banner';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { StackItem } from '@astryxdesign/core/Stack';
import { VStack } from '@astryxdesign/core/VStack';
import { errorMessage, panelApi } from '../api/client.ts';
import { CommentPanel } from '../comments/CommentPanel.tsx';
import { LIST_VIEW } from '../comments/types.ts';
import type { PanelView } from '../comments/types.ts';
import { countOpen, useThreads } from '../comments/useThreads.ts';

type PanelMessageBody = PanelToToolbarMessage extends infer M
  ? M extends { source: unknown }
    ? Omit<M, 'source'>
    : never
  : never;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Checks the fields the panel stores. The toolbar page is not trusted. */
function parseHtmlAnchor(value: unknown): HtmlAnchor | null {
  if (!isRecord(value) || value.type !== 'html') return null;
  const { path, selector, relX, relY, text, element, viewportWidth } = value;
  if (typeof path !== 'string' || typeof selector !== 'string') return null;
  if (typeof relX !== 'number' || typeof relY !== 'number') return null;
  return {
    type: 'html',
    path,
    selector,
    relX,
    relY,
    text: typeof text === 'string' ? text : '',
    element: typeof element === 'string' ? element : '',
    viewportWidth: typeof viewportWidth === 'number' ? viewportWidth : 0,
  };
}

/** Answers of a form in the page. The server checks sizes and names. */
function parseAnswers(value: unknown): Answers | null {
  if (!isRecord(value) || Array.isArray(value)) return null;
  const answers: Answers = {};
  for (const [name, item] of Object.entries(value)) {
    const isText = typeof item === 'string';
    const isList = Array.isArray(item) && item.every((one) => typeof one === 'string');
    if (!isText && !isList && item !== null) return null;
    Object.defineProperty(answers, name, { value: item, enumerable: true, writable: true, configurable: true });
  }
  return answers;
}

const SUBMIT_FAILED = '제출하지 못했어요. 다시 시도해요.';

/** Pins of every page. The toolbar draws the ones of its own page and uses the rest for 'locate'. */
function toPins(threads: Thread[]): PinInfo[] {
  const pins: PinInfo[] = [];
  for (const thread of threads) {
    const anchor = thread.anchor;
    if (anchor === null || anchor.type !== 'html') continue;
    pins.push({ id: thread.id, number: thread.number, status: thread.status, version: thread.version, anchor });
  }
  return pins;
}

/**
 * Comment panel inside the toolbar iframe of a published HTML page.
 * It talks to the toolbar with postMessage only. See the message types in shared/src/index.ts.
 */
export default function EmbedCommentsPage() {
  const [params] = useSearchParams();
  const artifactId = params.get('artifact');
  const versionText = params.get('version') ?? '';
  const version = /^\d+$/.test(versionText) ? Number(versionText) : null;
  const pagePath = params.get('path') ?? '';

  const [contentOrigin, setContentOrigin] = useState<string | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [view, setView] = useState<PanelView>(LIST_VIEW);

  const { threads, isLoading, error, fetchCount, actions } = useThreads(panelApi, artifactId, version ?? undefined);

  useEffect(() => {
    let isCurrent = true;
    panelApi
      .getConfig()
      .then((config) => {
        if (isCurrent) setContentOrigin(config.contentOrigin);
      })
      .catch((cause: unknown) => {
        if (isCurrent) setConfigError(errorMessage(cause));
      });
    return () => {
      isCurrent = false;
    };
  }, []);

  // Messages go only to the content origin. Outside an iframe there is nobody to tell.
  const post = useCallback(
    (body: PanelMessageBody) => {
      if (contentOrigin === null || window.parent === window) return;
      const message = { source: PANEL_SOURCE, ...body } as PanelToToolbarMessage;
      window.parent.postMessage(message, contentOrigin);
    },
    [contentOrigin],
  );

  useEffect(() => {
    if (contentOrigin === null) return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== contentOrigin) return;
      if (event.source !== window.parent) return;
      const data: unknown = event.data;
      if (!isRecord(data) || data.source !== TOOLBAR_SOURCE) return;
      if (data.type === 'new-pin') {
        const anchor = parseHtmlAnchor(data.anchor);
        if (anchor !== null) setView({ type: 'compose', anchor });
      } else if (data.type === 'select-thread') {
        if (typeof data.id === 'number') setView({ type: 'thread', id: data.id });
      } else if (data.type === 'show-list') {
        setView(LIST_VIEW);
      } else if (data.type === 'submit-form') {
        const { requestId, form } = data;
        if (typeof requestId !== 'number') return;
        const answers = parseAnswers(data.answers);
        if (artifactId === null || typeof form !== 'string' || answers === null) {
          post({ type: 'form-result', requestId, ok: false, message: SUBMIT_FAILED });
          return;
        }
        panelApi
          .createSubmission(artifactId, { form, version: version ?? undefined, path: pagePath, answers })
          .then((submission) => {
            post({ type: 'form-result', requestId, ok: true, submission });
          })
          .catch((cause: unknown) => {
            post({ type: 'form-result', requestId, ok: false, message: errorMessage(cause) });
          });
      }
    };
    window.addEventListener('message', onMessage);
    post({ type: 'ready' });
    return () => {
      window.removeEventListener('message', onMessage);
    };
  }, [contentOrigin, post, artifactId, version, pagePath]);

  // Answers the user sent before. The toolbar fills the forms of the page with them.
  // The fetch ends after the 'ready' message above.
  useEffect(() => {
    if (contentOrigin === null || artifactId === null || artifactId === '') return;
    let isCurrent = true;
    panelApi
      .listSubmissions(artifactId, { version: version ?? 'latest', latestOnly: true })
      .then((items) => {
        if (isCurrent) post({ type: 'submissions', items });
      })
      .catch(() => {
        // The page works without the old answers.
      });
    return () => {
      isCurrent = false;
    };
  }, [contentOrigin, artifactId, version, post]);

  // After ready, after every change, and after every refetch.
  // React runs effects in the order they are written, so 'ready' above always goes first.
  useEffect(() => {
    if (contentOrigin === null || fetchCount === 0) return;
    post({ type: 'threads', pins: toPins(threads), openCount: countOpen(threads) });
  }, [contentOrigin, fetchCount, threads, post]);

  if (artifactId === null || artifactId === '') {
    return (
      <VStack height="100dvh" vAlign="center">
        <EmptyState
          headingLevel={1}
          title="댓글을 보여 줄 아티팩트가 없어요"
          description="이 화면은 올린 HTML 페이지 안에서 열려요."
        />
      </VStack>
    );
  }

  return (
    <VStack gap={0} height="100dvh">
      {configError !== null ? (
        <Banner
          status="error"
          container="section"
          title="페이지와 연결하지 못했어요"
          description={configError}
        />
      ) : null}
      <StackItem size="fill">
        <CommentPanel
          threads={threads}
          isLoading={isLoading}
          error={error}
          actions={actions}
          viewedVersion={version}
          view={view}
          onViewChange={setView}
          onPickThread={(thread) => {
            // For a pin on another page the toolbar goes to that page first.
            if (thread.anchor?.type === 'html') post({ type: 'locate', id: thread.id });
          }}
          onCancelCompose={(anchor) => {
            if (anchor !== null) post({ type: 'cancel-pin' });
          }}
          onClose={() => {
            post({ type: 'close' });
          }}
          emptyHint="둥근 버튼에서 댓글 남기기를 누르고 원하는 위치를 눌러요."
        />
      </StackItem>
    </VStack>
  );
}
