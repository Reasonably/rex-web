import { Button } from '@astryxdesign/core/Button';
import { Center } from '@astryxdesign/core/Center';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { Spinner } from '@astryxdesign/core/Spinner';
import { contentUrl } from '../format.ts';
import { DownloadIcon } from '../icons.tsx';
import { PdfPages } from './pdf/PdfPages.tsx';
import { isPasswordError } from './pdf/pdfjs.ts';
import { usePdfDocument } from './pdf/usePdfDocument.ts';
import type { ViewerProps } from './types.ts';

/**
 * PDF pages as canvases in one column. pdf.js draws them, because iOS Safari shows only the first page of an embedded PDF.
 * A tap in comment mode makes a PdfAnchor. Pins sit over the pages.
 */
export default function PdfViewer({
  artifact,
  threads,
  commentMode,
  onCreateAnchor,
  onSelectThread,
  selectedThreadId,
  draftAnchor,
}: ViewerProps) {
  const viewed = artifact.versions.find((item) => item.number === artifact.version) ?? artifact.latest;
  const path = viewed.entry;
  const [load, retry] = usePdfDocument(contentUrl(artifact, path));

  if (load.status === 'loading') {
    return (
      <Center height="100%" minHeight={160}>
        <Spinner
          aria-label="PDF를 불러오는 중"
          label={load.percent === null ? 'PDF를 불러오고 있어요' : `PDF를 불러오고 있어요. ${load.percent}%`}
        />
      </Center>
    );
  }

  if (load.status === 'failed') {
    const isLocked = isPasswordError(load.error);
    return (
      <Center minHeight={240} padding={4}>
        <EmptyState
          title={isLocked ? '암호가 걸린 PDF예요' : 'PDF를 열지 못했어요'}
          description={
            isLocked
              ? '암호가 걸린 PDF는 여기서 열 수 없어요. 파일을 내려받아서 확인해요.'
              : '파일이 손상되었거나 연결이 끊겼을 수 있어요. 다시 시도하거나 파일을 내려받아요.'
          }
          actions={
            <>
              {isLocked ? null : <Button label="다시 시도" onClick={retry} />}
              <Button
                label="PDF 내려받기"
                variant="primary"
                icon={<Icon icon={DownloadIcon} />}
                href={contentUrl(artifact, path, { download: true })}
                target="_self"
              />
            </>
          }
        />
      </Center>
    );
  }

  return (
    <PdfPages
      // A new document gets fresh pages, so no canvas of the old one stays.
      key={load.doc.fingerprints[0] ?? 'pdf'}
      doc={load.doc}
      sizes={load.sizes}
      path={path}
      version={artifact.version}
      threads={threads}
      commentMode={commentMode}
      onCreateAnchor={onCreateAnchor}
      onSelectThread={onSelectThread}
      selectedThreadId={selectedThreadId}
      draftAnchor={draftAnchor}
    />
  );
}
