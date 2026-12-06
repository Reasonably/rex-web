import { LINE_END, LINE_START, MERMAID_CLASS } from './render.ts';

/**
 * A drawn diagram keeps its Mermaid source in this attribute. Raw HTML in a
 * document cannot set it: render.ts renames every data-md- attribute there.
 */
export const SOURCE_ATTR = 'data-md-source';

type Mermaid = typeof import('mermaid').default;

let loading: Promise<Mermaid> | null = null;
let theme = '';
let count = 0;

/** Loads Mermaid on first use. It is large, so documents without a diagram never load it. */
function loadMermaid(): Promise<Mermaid> {
  loading ??= import('mermaid').then((module) => module.default);
  return loading;
}

/**
 * Draws every Mermaid block in `body`. A block that does not parse keeps its
 * source and gets a short note. `isCurrent` turns false when the viewer shows
 * another document, so a late drawing goes nowhere.
 */
export async function drawMermaid(body: HTMLElement, isCurrent: () => boolean): Promise<void> {
  const blocks = Array.from(body.querySelectorAll<HTMLElement>(`pre.${MERMAID_CLASS}`));
  if (blocks.length === 0) return;
  const mermaid = await loadMermaid();
  // Mermaid measures each label to size its box. With a font that is not loaded yet, or another
  // font or size than the one drawn, the text comes out wider than its box and is cut.
  await document.fonts.ready;
  const fontFamily = getComputedStyle(body).fontFamily;
  const dark = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'default';
  const wanted = `${dark} ${fontFamily}`;
  if (theme !== wanted) {
    mermaid.initialize({
      startOnLoad: false,
      // strict: labels are plain text, and diagrams cannot run scripts or open links with code.
      securityLevel: 'strict',
      theme: dark,
      fontFamily,
      themeVariables: { fontFamily },
    });
    theme = wanted;
  }
  // Mermaid draws in a scratch box inside the document, so the labels are measured with the
  // size of the document text. It empties the box it gets, so the box holds nothing else.
  const scratch = document.createElement('div');
  scratch.className = 'md-mermaid-scratch';
  scratch.setAttribute('aria-hidden', 'true');
  body.append(scratch);
  try {
    await drawEach(mermaid, blocks, scratch, isCurrent);
  } finally {
    scratch.remove();
  }
}

async function drawEach(mermaid: Mermaid, blocks: HTMLElement[], scratch: HTMLElement, isCurrent: () => boolean) {
  for (const block of blocks) {
    if (!isCurrent() || !block.isConnected) return;
    const source = block.textContent ?? '';
    count += 1;
    const id = `md-mermaid-${count}`;
    let svg: string;
    try {
      ({ svg } = await mermaid.render(id, source, scratch));
    } catch {
      // Mermaid can leave its scratch element behind after an error.
      document.getElementById(id)?.remove();
      document.getElementById(`d${id}`)?.remove();
      if (!block.nextElementSibling?.classList.contains('md-mermaid-note')) {
        const note = document.createElement('p');
        note.className = 'md-mermaid-note';
        note.textContent = 'Mermaid 그림을 그리지 못해서 원문을 보여요.';
        block.after(note);
      }
      continue;
    }
    if (!isCurrent() || !block.isConnected) return;
    const figure = document.createElement('figure');
    figure.className = 'md-mermaid-figure';
    for (const name of [LINE_START, LINE_END]) {
      const value = block.getAttribute(name);
      if (value !== null) figure.setAttribute(name, value);
    }
    figure.setAttribute(SOURCE_ATTR, source);
    figure.setAttribute('role', 'img');
    figure.setAttribute('aria-label', 'Mermaid 그림');
    figure.innerHTML = svg;
    showAtFullSize(figure.querySelector('svg'));
    block.replaceWith(figure);
  }
}

/**
 * Mermaid shrinks a diagram to the width of the page. On a phone that makes
 * the labels too small to read, so the diagram keeps its own size and the
 * figure scrolls sideways.
 */
function showAtFullSize(svg: SVGSVGElement | null): void {
  const width = svg?.viewBox.baseVal?.width;
  if (!svg || !width) return;
  svg.style.maxWidth = 'none';
  svg.setAttribute('width', String(Math.ceil(width)));
}
