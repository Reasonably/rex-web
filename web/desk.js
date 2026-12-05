// The Mac's screen: video from rexweb-screen, mouse and keys back to it.
//
// Video: H.264 decoded by the browser's WebCodecs VideoDecoder (hardware).
// Touch works like a trackpad:
// - Slide one finger: move the pointer.
// - Tap: click. Tap again soon: double click.
// - Hold, then slide: drag.
// - Tap with two fingers: right click.
// - Slide two fingers: scroll.
// - Pinch: zoom this view in or out. When zoomed, the view follows the pointer.

const PROTOCOL = 'rexweb.screen.v1';
const TAP_MS = 250;
const DOUBLE_MS = 350;
const SLOP = 8;

export function createDesk({ main, canvas, note, prefs, onLink }) {
  const ctx = canvas.getContext('2d');
  let ws = null;
  let decoder = null;
  let config = null;
  let waitKey = true;
  let videoW = 1920;
  let videoH = 1080;
  let inputAllowed = false;
  let cursor = [0.5, 0.5];
  let zoom = 1;
  let pan = { x: 0, y: 0 }; // top-left of the view, in canvas CSS pixels
  let wanted = false;
  let retries = 0;
  let retryTimer = 0;
  let lastMessage = 0; // when the helper last sent anything
  let helperError = false; // the helper said why it cannot show the screen

  const say = (text) => { note.textContent = text; note.hidden = !text; };

  function send(msg) {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }

  // ---- Video -------------------------------------------------------------

  function makeDecoder() {
    decoder?.close?.();
    decoder = new VideoDecoder({
      output: (frame) => {
        if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
          canvas.width = frame.displayWidth;
          canvas.height = frame.displayHeight;
        }
        ctx.drawImage(frame, 0, 0);
        frame.close();
      },
      error: (e) => {
        console.warn('decoder error', e);
        waitKey = true;
        makeDecoder();
        if (config) decoder.configure(config);
        send({ t: 'keyframe' });
      },
    });
  }

  function onText(msg) {
    if (msg.type === 'hello') {
      inputAllowed = msg.input;
      cursor = msg.cursor ?? cursor;
      say(inputAllowed ? '' : '화면은 볼 수 있지만 클릭과 키 입력은 아직 안 돼요. Mac의 시스템 설정에서 개인정보 보호 및 보안, 손쉬운 사용으로 가서 RexWeb Screen을 켜 주세요. 켠 뒤 rexweb screen restart 를 실행하세요.');
      retries = 0;
      helperError = false;
      onLink?.('live');
    } else if (msg.type === 'config') {
      videoW = msg.width;
      videoH = msg.height;
      config = {
        codec: msg.codec,
        codedWidth: msg.width,
        codedHeight: msg.height,
        optimizeForLatency: true,
        hardwareAcceleration: 'prefer-hardware',
      };
      if (!decoder || decoder.state === 'closed') makeDecoder();
      decoder.configure(config);
      waitKey = true;
      layout();
    } else if (msg.type === 'cursor') {
      cursor = [msg.x, msg.y];
      follow();
    } else if (msg.type === 'error') {
      helperError = true;
      say(msg.message);
    }
  }

  function onFrame(buf) {
    if (!decoder || decoder.state !== 'configured') return;
    const b = new Uint8Array(buf);
    const key = b[0] === 1;
    if (waitKey && !key) return;
    // Too far behind: drop to the next keyframe instead of piling up delay.
    if (!key && decoder.decodeQueueSize > 6) {
      waitKey = true;
      send({ t: 'keyframe' });
      return;
    }
    waitKey = false;
    const ts = Number(new DataView(buf, 1, 8).getBigInt64(0, true));
    decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: ts, data: b.subarray(9) }));
  }

  function open() {
    wanted = true;
    if (typeof VideoDecoder === 'undefined') {
      say('이 브라우저는 영상 해독(WebCodecs)을 지원하지 않아요. iOS 17 이상의 Safari나 최신 Chrome에서 열어 주세요.');
      return;
    }
    if (ws) return;
    clearTimeout(retryTimer);
    if (!retries) onLink?.('connecting');
    const url = new URL('api/screen', location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(url, [PROTOCOL]);
    ws.binaryType = 'arraybuffer';
    ws.onmessage = (ev) => {
      lastMessage = performance.now();
      if (typeof ev.data === 'string') {
        try { onText(JSON.parse(ev.data)); } catch { /* ignore */ }
      } else {
        onFrame(ev.data);
      }
    };
    ws.onclose = () => {
      ws = null;
      if (!wanted) return;
      lost();
    };
  }

  /** Tries again soon, waiting longer after each failure. The last picture stays on screen. */
  function lost() {
    onLink?.('lost');
    retries += 1;
    if (retries >= 3 && !helperError) say('Mac 화면에 연결하지 못하고 있어요. 화면 도우미가 켜져 있는지 확인하세요 (rexweb screen status).');
    clearTimeout(retryTimer);
    if (document.hidden) return;
    retryTimer = setTimeout(() => { if (wanted && !ws) open(); }, Math.min(5000, 400 * 2 ** (retries - 1)));
  }

  /** Connects again now: drops a socket that may be dead after the phone slept. */
  function retry() {
    if (!wanted) return;
    if (ws) {
      const dead = ws;
      ws = null;
      dead.onclose = null;
      dead.close();
    }
    retries = Math.max(retries, 1);
    open();
  }

  // When the page shows again, ask for a fresh picture. No answer soon
  // means the socket died while the phone slept.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !wanted) return;
    if (!ws) { retry(); return; }
    const asked = performance.now();
    waitKey = true;
    send({ t: 'keyframe' });
    setTimeout(() => { if (wanted && ws && lastMessage < asked) retry(); }, 2500);
  });

  function close() {
    wanted = false;
    clearTimeout(retryTimer);
    retries = 0;
    ws?.close();
    ws = null;
    if (decoder && decoder.state !== 'closed') decoder.close();
    decoder = null;
    config = null;
  }

  // ---- View: fit, zoom, pan ----------------------------------------------

  function baseWidth() {
    const r = main.getBoundingClientRect();
    return Math.min(r.width, r.height * (videoW / videoH));
  }

  function layout() {
    const r = main.getBoundingClientRect();
    const w = baseWidth() * zoom;
    const h = w * (videoH / videoW);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    // Keep the view inside the picture; center it when smaller.
    pan.x = w <= r.width ? -(r.width - w) / 2 : Math.max(0, Math.min(w - r.width, pan.x));
    pan.y = h <= r.height ? -(r.height - h) / 2 : Math.max(0, Math.min(h - r.height, pan.y));
    canvas.style.transform = `translate(${-pan.x}px, ${-pan.y}px)`;
  }

  /** Moves the view so the pointer stays in sight, with a margin. */
  function follow() {
    if (zoom <= 1) return;
    const r = main.getBoundingClientRect();
    const w = baseWidth() * zoom;
    const h = w * (videoH / videoW);
    const cx = cursor[0] * w;
    const cy = cursor[1] * h;
    const mx = r.width * 0.2;
    const my = r.height * 0.2;
    if (cx < pan.x + mx) pan.x = cx - mx;
    if (cx > pan.x + r.width - mx) pan.x = cx - r.width + mx;
    if (cy < pan.y + my) pan.y = cy - my;
    if (cy > pan.y + r.height - my) pan.y = cy - r.height + my;
    layout();
  }

  function setZoom(z, focusX, focusY) {
    const r = main.getBoundingClientRect();
    const old = zoom;
    zoom = Math.max(1, Math.min(6, z));
    // Keep the point under the fingers where it is.
    const fx = (focusX ?? r.width / 2) - r.left;
    const fy = (focusY ?? r.height / 2) - r.top;
    pan.x = (pan.x + fx) * (zoom / old) - fx;
    pan.y = (pan.y + fy) * (zoom / old) - fy;
    layout();
  }

  new ResizeObserver(() => layout()).observe(main);

  // ---- Touch: trackpad ---------------------------------------------------

  let g = null; // the current gesture
  let lastTap = 0;
  let tapCount = 0;

  /** Screen points per CSS pixel of finger movement. */
  function pointsPerPixel() {
    const w = baseWidth() * zoom;
    // The video may be scaled down from the display, but points and video
    // pixels match on the displays we expect; close enough for a trackpad.
    return (videoW / w) * prefs.deskSpeed;
  }

  function touchesCenter(list) {
    let x = 0;
    let y = 0;
    for (const t of list) { x += t.clientX; y += t.clientY; }
    return { x: x / list.length, y: y / list.length };
  }

  function distance(list) {
    return Math.hypot(list[0].clientX - list[1].clientX, list[0].clientY - list[1].clientY);
  }

  main.addEventListener('touchstart', (e) => {
    e.preventDefault();
    const n = e.touches.length;
    const c = touchesCenter(e.touches);
    if (n === 1) {
      g = { kind: 'one', start: performance.now(), x0: c.x, y0: c.y, x: c.x, y: c.y, moved: false, drag: false };
      g.hold = setTimeout(() => {
        if (g?.kind === 'one' && !g.moved) {
          g.drag = true;
          main.classList.add('dragging');
          send({ t: 'down', b: 'left' });
        }
      }, prefs.holdMs);
    } else if (n === 2) {
      if (g?.hold) clearTimeout(g.hold);
      if (g?.drag) send({ t: 'up', b: 'left' });
      main.classList.remove('dragging');
      g = { kind: 'two', start: performance.now(), x: c.x, y: c.y, d0: distance(e.touches), z0: zoom, moved: false, acc: 0, mode: null };
    }
  }, { passive: false });

  main.addEventListener('touchmove', (e) => {
    e.preventDefault();
    if (!g) return;
    const c = touchesCenter(e.touches);
    if (g.kind === 'one' && e.touches.length === 1) {
      const dx = c.x - g.x;
      const dy = c.y - g.y;
      if (!g.moved && Math.hypot(c.x - g.x0, c.y - g.y0) > SLOP) {
        g.moved = true;
        if (!g.drag) clearTimeout(g.hold);
      }
      if (g.moved || g.drag) {
        const k = pointsPerPixel();
        send({ t: 'rel', dx: dx * k, dy: dy * k });
      }
      g.x = c.x;
      g.y = c.y;
    } else if (g.kind === 'two' && e.touches.length === 2) {
      const d = distance(e.touches);
      const pinch = Math.abs(d - g.d0);
      const slide = Math.hypot(c.x - g.x, c.y - g.y);
      if (!g.mode && (pinch > 24 || slide > SLOP)) g.mode = pinch > 24 && pinch > slide * 1.5 ? 'zoom' : 'scroll';
      if (g.mode === 'zoom') {
        setZoom(g.z0 * (d / g.d0), c.x, c.y);
      } else if (g.mode === 'scroll') {
        // Fingers up shows what is below, like a trackpad with natural scrolling.
        g.acc += -(c.y - g.y) * prefs.deskScroll;
        const lines = Math.trunc(g.acc / 12);
        if (lines) { send({ t: 'scroll', dx: 0, dy: lines }); g.acc -= lines * 12; }
        g.x = c.x;
        g.y = c.y;
      }
      if (g.mode) g.moved = true;
    }
  }, { passive: false });

  main.addEventListener('touchend', (e) => {
    e.preventDefault();
    if (!g) return;
    const quick = performance.now() - g.start < TAP_MS;
    if (g.kind === 'one' && e.touches.length === 0) {
      clearTimeout(g.hold);
      if (g.drag) {
        send({ t: 'up', b: 'left' });
        main.classList.remove('dragging');
      } else if (!g.moved && quick) {
        const now = performance.now();
        tapCount = now - lastTap < DOUBLE_MS ? tapCount + 1 : 1;
        lastTap = now;
        send({ t: 'click', b: 'left', n: Math.min(tapCount, 3) });
      }
      g = null;
    } else if (g.kind === 'two') {
      if (!g.moved && quick) send({ t: 'click', b: 'right', n: 1 });
      if (e.touches.length === 0) g = null;
    }
  }, { passive: false });

  main.addEventListener('touchcancel', () => {
    if (g?.drag) send({ t: 'up', b: 'left' });
    clearTimeout(g?.hold);
    main.classList.remove('dragging');
    g = null;
  });

  // Mouse and wheel on a computer: point and click directly.
  canvas.addEventListener('mousemove', (e) => {
    const r = canvas.getBoundingClientRect();
    send({ t: 'abs', x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height });
  });
  canvas.addEventListener('mousedown', (e) => {
    e.preventDefault();
    send({ t: 'down', b: e.button === 2 ? 'right' : 'left' });
  });
  canvas.addEventListener('mouseup', (e) => send({ t: 'up', b: e.button === 2 ? 'right' : 'left' }));
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  main.addEventListener('wheel', (e) => {
    e.preventDefault();
    send({ t: 'scroll', dx: e.deltaX / 40, dy: e.deltaY / 40 });
  }, { passive: false });

  return {
    open,
    close,
    retry,
    zoomIn: () => setZoom(zoom * 1.5),
    zoomOut: () => setZoom(zoom / 1.5),
    text: (s) => send({ t: 'text', s }),
    key: (k, mods = []) => send({ t: 'key', k, mods }),
    get inputAllowed() { return inputAllowed; },
  };
}
