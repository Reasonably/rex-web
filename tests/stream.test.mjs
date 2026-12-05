// Offline test of web/stream.js with a captured Rex stream.
// Usage: node tests/stream.test.mjs <stream.bin>
import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve(import.meta.dirname, '..');
globalThis.fetch = async (p) => new Response(fs.readFileSync(path.join(root, 'web', p)), { headers: { 'content-type': 'application/wasm' } });
const { snapshotLength, decodeSnapshot, ApcFilter } = await import('../web/stream.js');
const bytes = new Uint8Array(fs.readFileSync(process.argv[2]));
const len = snapshotLength(bytes);
console.log('snapshot length', len, 'of', bytes.length);
console.log('partial ->', snapshotLength(bytes.subarray(0, 20)));
const snap = await decodeSnapshot(bytes.subarray(0, len));
console.log('size', snap.cols, 'x', snap.rows, 'vt bytes', snap.vt.length);
const msgs = [];
const nonce = /rex1;(\d+);/.exec(Buffer.from(bytes.subarray(len)).toString('latin1'))?.[1];
const f = new ApcFilter(nonce, (m) => msgs.push(m));
// Feed one byte at a time to test state across chunks.
let out = [];
for (const b of bytes.subarray(len)) out.push(...f.push(Uint8Array.of(b)));
console.log('rex messages', JSON.stringify(msgs));
console.log('rest has APC left:', Buffer.from(out).includes(Buffer.from('\x1b_')));
console.log('rest text:', JSON.stringify(Buffer.from(out).toString('utf8').slice(0, 120)));
