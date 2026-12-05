// Turns the rex.data.terminal.v1 byte stream into terminal output.
//
// The stream starts with a Ghostty snapshot ("GHOSTSNP") that holds the
// terminal's current state. We decode it with Ghostty's official
// libghostty-vt wasm, turn the state into VT bytes, and write those first.
// After the snapshot come plain VT bytes with Rex messages mixed in as APC
// sequences (ESC _ rex1;<nonce>;<json> ESC \). Those are taken out here.

const MAGIC = 'GHOSTSNP';
const HEADER_LEN = 10; // magic (8) + u16 format version
const RECORD_HEAD = 10; // u16 type + u32 length + u32 checksum
const END_RECORD = 6;

let wasmPromise = null;

function loadWasm() {
  wasmPromise ??= WebAssembly.instantiateStreaming(fetch('vendor/ghostty-vt-1.0.2-small.wasm'), {})
    .then(({ instance }) => instance.exports)
    .catch((e) => { wasmPromise = null; throw e; }); // try again next time
  return wasmPromise;
}

/** Starts loading the decoder now, while the connection opens. */
export function preloadDecoder() {
  loadWasm().catch(() => {});
}

/** Returns the length of the snapshot at the start of b, 0 if b has no snapshot, or -1 if more bytes are needed. */
export function snapshotLength(b) {
  if (b.length < MAGIC.length) return -1;
  for (let i = 0; i < MAGIC.length; i++) if (b[i] !== MAGIC.charCodeAt(i)) return 0;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let off = HEADER_LEN;
  while (true) {
    if (off + RECORD_HEAD > b.length) return -1;
    const type = view.getUint16(off, true);
    const len = view.getUint32(off + 2, true);
    off += RECORD_HEAD + len;
    if (off > b.length) return -1;
    if (type === END_RECORD) return off;
  }
}

/** Decodes a snapshot and returns { vt, cols, rows }, where vt is a string that redraws the state. */
export async function decodeSnapshot(bytes) {
  const ex = await loadWasm();
  const mem = () => new DataView(ex.memory.buffer);
  const u8 = () => new Uint8Array(ex.memory.buffer);
  const check = (name, r) => { if (r !== 0) throw new Error(`${name} failed (${r})`); };

  const src = ex.ghostty_wasm_alloc(bytes.length);
  u8().set(bytes, src);
  const slot = ex.ghostty_wasm_alloc(8);
  let dec = 0;
  let term = 0;
  try {
    check('snapshot decoder', ex.ghostty_snapshot_decoder_new_buf(0, slot, src, bytes.length));
    dec = mem().getUint32(slot, true);
    check('snapshot decode', ex.ghostty_snapshot_decoder_decode(dec, slot));
    term = mem().getUint32(slot, true);

    const getU16 = (k) => { check('terminal get', ex.ghostty_terminal_get(term, k, slot)); return mem().getUint16(slot, true); };
    const cols = getU16(1);
    const rows = getU16(2);

    check('formatter', ex.ghostty_formatter_terminal_new(0, slot, term));
    const f = mem().getUint32(slot, true);
    try {
      mem().setInt32(slot, 1, true); // emit VT
      check('formatter emit', ex.ghostty_formatter_set(f, 1, slot));
      mem().setUint32(slot, 0xfff, true); // every extra: palette, modes, cursor, tabs
      check('formatter extras', ex.ghostty_formatter_set(f, 5, slot));
      check('format', ex.ghostty_formatter_format_alloc(f, 0, slot, slot + 4));
      const p = mem().getUint32(slot, true);
      const n = mem().getUint32(slot + 4, true);
      // Ghostty adds a NUL after OSC 7; terminals ignore it, but drop it anyway.
      const vt = new TextDecoder().decode(u8().slice(p, p + n)).replaceAll('\0', '');
      return { vt, cols, rows };
    } finally {
      ex.ghostty_formatter_free(f);
    }
  } finally {
    if (dec) ex.ghostty_snapshot_decoder_free(dec);
    if (term && ex.ghostty_terminal_free) ex.ghostty_terminal_free(term);
    ex.ghostty_wasm_free(slot, 8);
    ex.ghostty_wasm_free(src, bytes.length);
  }
}

/**
 * Removes APC sequences from a byte stream, keeping state across chunks.
 * Calls onRex(json) for each Rex message whose nonce matches.
 */
export class ApcFilter {
  constructor(nonce, onRex) {
    this.nonce = nonce;
    this.onRex = onRex;
    this.state = 0; // 0 normal, 1 saw ESC, 2 inside APC, 3 saw ESC inside APC
    this.apc = [];
  }

  /** Returns the chunk without APC sequences. */
  push(chunk) {
    const out = new Uint8Array(chunk.length + 1);
    let n = 0;
    for (const c of chunk) {
      switch (this.state) {
        case 0:
          if (c === 0x1b) this.state = 1;
          else out[n++] = c;
          break;
        case 1:
          if (c === 0x5f) { this.state = 2; this.apc = []; }
          else if (c === 0x1b) out[n++] = 0x1b; // emit the earlier ESC, hold this one
          else { out[n++] = 0x1b; out[n++] = c; this.state = 0; }
          break;
        case 2:
          if (c === 0x1b) this.state = 3;
          else this.apc.push(c);
          break;
        case 3:
          if (c === 0x5c) { this.state = 0; this.finish(); }
          else { this.apc.push(0x1b, c); this.state = 2; }
          break;
      }
    }
    return out.subarray(0, n);
  }

  finish() {
    const s = new TextDecoder().decode(new Uint8Array(this.apc));
    this.apc = [];
    const m = /^rex1;(\d+);(.*)$/s.exec(s);
    if (!m || m[1] !== this.nonce) return;
    try { this.onRex(JSON.parse(m[2])); } catch { /* ignore a malformed message */ }
  }
}
