// End-to-end test of the gateway against the real Rex server.
//
// Usage: node tests/e2e.mjs [base-url]
//   base-url defaults to ws://127.0.0.1:8802 (gateway started with REXWEB_DEV=1).
//
// The test creates its own session labeled "rexweb-probe", uses only that
// session, and destroys it at the end. It never touches other sessions.
//
// Checks:
//   1. hello and welcome pass through the gateway.
//   2. A local-only method (server.apple.privacy_status, read-only) is refused with 403.
//   3. A data connection opens and the stream starts with a Ghostty snapshot.
//   4. Korean text sent as key events arrives intact in the terminal output.

const BASE = process.argv[2] ?? 'ws://127.0.0.1:8802';
const KOREAN = '한글 받침 됐 쉬 않는지 밟';

let nextId = 0;
const pending = new Map();
const results = [];
let sessionId = null;

function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
}

const control = new WebSocket(`${BASE}/api/control`, ['rex.control.v1']);
const call = (method, payload) =>
  new Promise((resolve) => {
    const id = String(++nextId);
    pending.set(id, resolve);
    control.send(JSON.stringify({ type: 'request', id, method, payload }));
  });

// A typed character, as the web client will send it after the IME commits.
const textKey = (text) => ({
  key: 'unidentified', mods: '', consumed_mods: '', text,
  unshifted_codepoint: 0, composing: false, action: 'press',
});
const enterKey = {
  key: 'enter', mods: '', consumed_mods: '', text: '\r',
  unshifted_codepoint: 13, composing: false, action: 'press',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function finish() {
  if (sessionId) {
    const r = await call('session.destroy', { session_id: sessionId });
    check('test session destroyed', !r.error, r.error ? JSON.stringify(r.error) : '');
  }
  control.close(1000);
  const failed = results.filter((r) => !r.ok).length;
  console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
  setTimeout(() => process.exit(failed ? 1 : 0), 200);
}

async function run(welcome) {
  check('welcome received', welcome.protocol === 'rex.control.v1', `api_revision ${welcome.api_revision}`);

  const blocked = await call('server.apple.privacy_status', {});
  check('local-only method refused', blocked.error?.status === 403, JSON.stringify(blocked.error ?? blocked.payload));

  const created = await call('session.create', {
    label: 'rexweb-probe',
    initial_windows: [{ window_label: 'probe', layout: { block: { flavor: 'com.superlogical.terminal.shell' } } }],
  });
  if (created.error) {
    check('session created', false, JSON.stringify(created.error));
    return finish();
  }
  sessionId = created.payload.session_id;
  const blockId = created.payload.initial_windows[0].block_ids[0];
  check('session created', true);

  const attached = await call('session.attach', { session_id: sessionId });
  check('session attached', !attached.error, attached.error ? JSON.stringify(attached.error) : '');

  const ticket = await call('data.connect', {
    session_id: sessionId, block_id: blockId, data_ref_id: 'terminal', subprotocol: 'rex.data.terminal.v1',
  });
  if (ticket.error) {
    check('data ticket', false, JSON.stringify(ticket.error));
    return finish();
  }

  const data = new WebSocket(`${BASE}/api/data`, ['rex.data.terminal.v1']);
  data.binaryType = 'arraybuffer';
  const chunks = [];
  let welcomeFrame = null;
  data.onopen = () => data.send(Buffer.concat([Buffer.from([1]), Buffer.from(ticket.payload.ticket, 'base64url')]));
  data.onmessage = (e) => {
    const b = Buffer.from(e.data);
    if (!welcomeFrame) welcomeFrame = b;
    else chunks.push(b);
  };
  await sleep(1500);
  check('data WELCOME', welcomeFrame?.[0] === 0x81 && welcomeFrame.length === 32,
    welcomeFrame ? `first byte 0x${welcomeFrame[0].toString(16)}, ${welcomeFrame.length} bytes` : 'none');
  const head = Buffer.concat(chunks).subarray(0, 8).toString('latin1');
  check('stream starts with Ghostty snapshot', head === 'GHOSTSNP', JSON.stringify(head));

  // Type the command one character at a time, as a phone keyboard would.
  for (const ch of `echo ${KOREAN}`) {
    const r = await call('block.event', { session_id: sessionId, block_id: blockId, event: { type: 'key', payload: textKey(ch) } });
    if (r.error) {
      check('key event accepted', false, JSON.stringify(r.error));
      return finish();
    }
  }
  await call('block.event', { session_id: sessionId, block_id: blockId, event: { type: 'key', payload: enterKey } });
  await sleep(1500);

  const output = Buffer.concat(chunks).toString('utf8');
  // The shell echoes the typed line and then prints it; expect it at least twice.
  const count = output.split(KOREAN).length - 1;
  check('Korean text arrives intact', count >= 2, `found ${count} time(s)`);

  data.close(1000);
  return finish();
}

control.onopen = () =>
  control.send(JSON.stringify({
    type: 'hello', api_revision: 24,
    client: { kind: 'other', platform: 'web', name: 'rexweb-e2e', version: '0' },
  }));
control.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.type === 'welcome') run(m).catch((e) => { check('no exception', false, String(e)); finish(); });
  else if (m.type === 'response' && pending.has(m.id)) {
    pending.get(m.id)(m);
    pending.delete(m.id);
  }
};
control.onerror = () => { check('control connection opens', false); process.exit(1); };
setTimeout(() => { check('finished within 30s', false); finish(); }, 30000);
