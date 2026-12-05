// The legacy build carries polyfills. The modern build needs very new JavaScript features,
// and a phone browser that is one release behind fails on them.
import { GlobalWorkerOptions, PasswordException, RenderingCancelledException, getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

export type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, RenderTask };
export { PasswordException, RenderingCancelledException };

GlobalWorkerOptions.workerSrc = workerUrl;

// Data files that pdf.js loads on demand. Vite gives each file a hashed URL, so pdf.js cannot
// build the URL from a folder and a name. The factory below maps the name to the URL.
// Vite reads the options of import.meta.glob from the source text, so each call spells them out.
// `no-inline` keeps the small files out of the script. The browser fetches only the files that a PDF needs.
const CMAPS = import.meta.glob<string>('../../../node_modules/pdfjs-dist/cmaps/*.bcmap', {
  query: '?url&no-inline',
  import: 'default',
  eager: true,
});
const FONTS = import.meta.glob<string>('../../../node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}', {
  query: '?url&no-inline',
  import: 'default',
  eager: true,
});
const WASM = import.meta.glob<string>('../../../node_modules/pdfjs-dist/wasm/{openjpeg,jbig2}.wasm', {
  query: '?url&no-inline',
  import: 'default',
  eager: true,
});

function byFileName(found: Record<string, string>): Map<string, string> {
  const map = new Map<string, string>();
  for (const [path, url] of Object.entries(found)) map.set(path.slice(path.lastIndexOf('/') + 1), url);
  return map;
}

const DATA_FILES: Record<string, Map<string, string>> = {
  // Predefined CMaps. Korean, Japanese, and Chinese PDFs without embedded CMaps need them.
  cMapUrl: byFileName(CMAPS),
  // Substitutes for the 14 standard fonts, for PDFs that do not embed them.
  standardFontDataUrl: byFileName(FONTS),
  // Decoders for JPEG 2000 and JBIG2 images.
  wasmUrl: byFileName(WASM),
};

/** pdf.js calls `fetch` on the main thread when its worker needs a data file. */
class BundledDataFactory {
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const url = DATA_FILES[kind]?.get(filename);
    if (url === undefined) throw new Error(`No bundled pdf.js data file: ${kind} ${filename}`);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Unable to load pdf.js data file: ${filename}`);
    return new Uint8Array(await response.arrayBuffer());
  }
}

/** Starts loading a PDF. The content origin supports Range, so pdf.js fetches a large file in parts. */
export function openPdf(url: string): PDFDocumentLoadingTask {
  return getDocument({
    url,
    BinaryDataFactory: BundledDataFactory,
    useWorkerFetch: false,
    // PDF scripts and forms are not part of a review screen.
    enableXfa: false,
  });
}

export function isCancelled(error: unknown): boolean {
  return error instanceof RenderingCancelledException;
}

export function isPasswordError(error: unknown): boolean {
  return error instanceof PasswordException;
}
