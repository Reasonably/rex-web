// Rex control and data connections, as described in the server's /llms.txt.
// The gateway serves this page and relays both WebSockets on the same origin.

const API_REVISION = 24;
const wsBase = () => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;

export class Control {
  constructor({ onEvent, onClose }) {
    this.onEvent = onEvent;
    this.onClose = onClose;
    this.nextId = 0;
    this.pending = new Map();
    this.ws = null;
  }

  /** True while the connection is open. */
  get alive() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  /**
   * Opens the control connection and resolves with the welcome message.
   * Gives up after timeoutMs: a phone that just woke up can hang on a
   * connection for a long time before the browser reports it.
   */
  open(timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`${wsBase()}/api/control`, ['rex.control.v1']);
      this.ws = ws;
      let welcomed = false;
      const timer = setTimeout(() => {
        if (welcomed) return;
        reject(new Error('control connection timed out'));
        this.close();
      }, timeoutMs);
      ws.onopen = () => {
        ws.send(JSON.stringify({
          type: 'hello',
          api_revision: API_REVISION,
          client: { kind: 'other', platform: 'web', name: 'rex-web', version: '0.1.0' },
        }));
      };
      ws.onmessage = (ev) => {
        const m = JSON.parse(ev.data);
        if (m.type === 'welcome') {
          welcomed = true;
          clearTimeout(timer);
          resolve(m);
        } else if (m.type === 'response') {
          const p = this.pending.get(m.id);
          if (p) {
            this.pending.delete(m.id);
            if (m.error) p.reject(Object.assign(new Error(m.error.message), m.error));
            else p.resolve(m.payload);
          }
        } else if (m.type === 'event') {
          this.handleEvent(m.payload);
        }
      };
      ws.onclose = (ev) => {
        clearTimeout(timer);
        this.failPending();
        if (!welcomed) reject(new Error(`control connection closed (${ev.code})`));
        else this.onClose?.(ev);
      };
    });
  }

  failPending() {
    for (const p of this.pending.values()) p.reject(new Error('connection closed'));
    this.pending.clear();
  }

  /** Sends a request. Rejects after timeoutMs, if given, with no answer. */
  call(method, payload = {}, timeoutMs = 0) {
    return new Promise((resolve, reject) => {
      if (!this.alive) { reject(new Error('connection closed')); return; }
      const id = String(++this.nextId);
      if (timeoutMs) {
        setTimeout(() => {
          if (this.pending.delete(id)) reject(new Error(`${method} timed out`));
        }, timeoutMs);
      }
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ type: 'request', id, method, payload }));
    });
  }

  handleEvent(ev) {
    // Requests addressed to this client must get an answer, or later
    // requests to it wait behind them. This client supports none of them.
    if (ev?.type === 'client_perform_requested' || ev?.type === 'client_call_requested' ||
        ev?.type === 'client_prompt_requested') {
      const callId = ev.payload?.call_id;
      if (callId) {
        this.call('client.reply', {
          call_id: callId,
          error: { code: 'not_supported', message: 'rex-web does not support this request' },
        }).catch(() => {});
      }
      return;
    }
    this.onEvent?.(ev);
  }

  /** Closes the connection. onClose is not called for a close we asked for. */
  close() {
    this.onClose = null;
    this.failPending();
    this.ws?.close(1000);
  }
}

/**
 * Opens a data connection for a block. Calls onWelcome with the WELCOME
 * fields, then onData with each chunk of the stream.
 */
export function openData(ticket, { onWelcome, onData, onClose }) {
  const ws = new WebSocket(`${wsBase()}/api/data`, ['rex.data.terminal.v1']);
  ws.binaryType = 'arraybuffer';
  let welcomed = false;
  ws.onopen = () => {
    const raw = base64urlToBytes(ticket);
    const hello = new Uint8Array(1 + raw.length);
    hello[0] = 0x01;
    hello.set(raw, 1);
    ws.send(hello);
  };
  ws.onmessage = (ev) => {
    const b = new Uint8Array(ev.data);
    if (!welcomed) {
      welcomed = true;
      if (b[0] !== 0x81 || b.length < 32) {
        onClose?.({ code: 0, reason: `data handshake rejected (0x${b[0]?.toString(16)})` });
        ws.close();
        return;
      }
      const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
      onWelcome?.({
        resumeToken: b.slice(1, 17),
        keepMs: view.getUint32(20, true),
        nonce: view.getBigUint64(24, true).toString(),
      });
      return;
    }
    onData(b);
  };
  ws.onclose = (ev) => onClose?.(ev);
  return ws;
}

function base64urlToBytes(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

// Key events for block.event. Typed text goes as committed text, one
// character per event, the way a keyboard sends it.
const key = (name, { text = '', mods = '', cp = 0 } = {}) => ({
  key: name, mods, consumed_mods: '', text, unshifted_codepoint: cp, composing: false, action: 'press',
});

export const Keys = {
  text: (ch) => key('unidentified', { text: ch }),
  enter: () => key('enter', { text: '\r', cp: 13 }),
  backspace: () => key('backspace', { cp: 8 }),
  escape: () => key('escape', { cp: 27 }),
  tab: () => key('tab', { text: '\t', cp: 9 }),
  up: () => key('arrow_up'),
  down: () => key('arrow_down'),
  left: () => key('arrow_left'),
  right: () => key('arrow_right'),
  ctrl: (letter) => key(`key_${letter}`, { mods: 'ctrl', cp: letter.charCodeAt(0) }),
  alt: (letter) => key(`key_${letter}`, { mods: 'alt', cp: letter.charCodeAt(0) }),
  shiftTab: () => key('tab', { mods: 'shift', cp: 9 }),
  ctrlEnter: () => key('enter', { mods: 'ctrl', text: '\r', cp: 13 }),
  home: () => key('home'),
  end: () => key('end'),
  pageUp: () => key('page_up'),
  pageDown: () => key('page_down'),
  del: () => key('delete'),
  f: (n) => key(`f${n}`),
};
