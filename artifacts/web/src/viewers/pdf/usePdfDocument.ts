import { useCallback, useEffect, useState } from 'react';
import type { PageSize } from './layout.ts';
import { openPdf } from './pdfjs.ts';
import type { PDFDocumentProxy, PDFPageProxy } from './pdfjs.ts';

export type PdfLoad =
  | { status: 'loading'; percent: number | null }
  | { status: 'failed'; error: unknown }
  | { status: 'ready'; doc: PDFDocumentProxy; sizes: PageSize[] };

const LOADING: PdfLoad = { status: 'loading', percent: null };

function sizeOf(page: PDFPageProxy): PageSize {
  const viewport = page.getViewport({ scale: 1 });
  return { width: viewport.width, height: viewport.height };
}

function isSameSize(a: PageSize, b: PageSize): boolean {
  return a.width === b.width && a.height === b.height;
}

/**
 * Loads a PDF and the size of every page.
 * The viewer shows up after page 1. Until the other sizes arrive, every page takes the size of page 1.
 */
export function usePdfDocument(url: string): [PdfLoad, () => void] {
  const [attempt, setAttempt] = useState(0);
  // The state carries the key of its request. A new URL or a retry shows the loading state at once.
  const key = `${attempt}:${url}`;
  const [entry, setEntry] = useState<{ key: string; load: PdfLoad }>({ key, load: LOADING });
  const load = entry.key === key ? entry.load : LOADING;

  useEffect(() => {
    let isCurrent = true;
    const task = openPdf(url);
    task.onProgress = ({ loaded, total }: { loaded: number; total: number }) => {
      if (!isCurrent || !(total > 0)) return;
      const percent = Math.min(100, Math.round((loaded / total) * 100));
      setEntry((previous) =>
        previous.key === key && previous.load.status !== 'loading'
          ? previous
          : { key, load: { status: 'loading', percent } },
      );
    };

    const readOtherSizes = async (doc: PDFDocumentProxy, first: PageSize) => {
      const sizes = [first];
      let isMixed = false;
      for (let number = 2; number <= doc.numPages; number += 1) {
        let size = first;
        try {
          size = sizeOf(await doc.getPage(number));
        } catch {
          // A broken page keeps the size of page 1.
        }
        if (!isCurrent) return;
        sizes.push(size);
        if (!isSameSize(size, first)) isMixed = true;
        if (isMixed && (number % 25 === 0 || number === doc.numPages)) {
          const known = sizes.slice();
          setEntry((previous) =>
            previous.key === key && previous.load.status === 'ready'
              ? { key, load: { ...previous.load, sizes: [...known, ...previous.load.sizes.slice(known.length)] } }
              : previous,
          );
        }
      }
    };

    (async () => {
      try {
        const doc = await task.promise;
        const first = sizeOf(await doc.getPage(1));
        if (!isCurrent) return;
        setEntry({ key, load: { status: 'ready', doc, sizes: Array.from({ length: doc.numPages }, () => first) } });
        await readOtherSizes(doc, first);
      } catch (error) {
        if (isCurrent) setEntry({ key, load: { status: 'failed', error } });
      }
    })();

    return () => {
      isCurrent = false;
      void task.destroy();
    };
  }, [url, key]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  return [load, retry];
}
