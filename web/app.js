import { Terminal } from './vendor/xterm.mjs';
import { Unicode11Addon } from './vendor/addon-unicode11.mjs';
import { Control, openData, Keys } from './rex.js';
import { createDesk } from './desk.js';
import { snapshotLength, decodeSnapshot, ApcFilter, preloadDecoder } from './stream.js';

preloadDecoder();

const $ = (id) => document.getElementById(id);
const ui = {
  titleSession: $('title-session'), titleWindow: $('title-window'), status: $('status'),
  screen: $('screen'), term: $('term'), input: $('input'), form: $('input-row'), keys: $('keys'),
  send: $('send'),
};

const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

// Settings the user can change in the drawer. Kept in localStorage.
const PREF_DEFAULTS = { holdMs: 350, joySpeed: 3, scrollSpeed: 1, haptics: true, liveWait: 700, deskSpeed: 1.5, deskScroll: 1 };
const prefs = { ...PREF_DEFAULTS };
try { Object.assign(prefs, JSON.parse(store.get('prefs') || '{}')); } catch { /* keep defaults */ }
function setPref(key, value) {
  prefs[key] = value;
  store.set('prefs', JSON.stringify(prefs));
}

// ---- Terminal ----------------------------------------------------------

const term = new Terminal({
  disableStdin: true, // input comes from our own text field, see below
  allowProposedApi: true,
  cursorBlink: false,
  // Focus stays in our text field, so xterm.js treats the terminal as
  // unfocused. Its default unfocused cursor is a thin outline that is hard
  // to see on a phone; draw a solid block instead.
  cursorStyle: 'block',
  cursorInactiveStyle: 'block',
  scrollback: 5000,
  fontFamily: 'Menlo, "SF Mono", "D2Coding", monospace',
  fontSize: 12,
  theme: { background: '#000000', cursor: '#7fb4ff', cursorAccent: '#000000' },
});
term.loadAddon(new Unicode11Addon());
term.unicode.activeVersion = '11';
term.open(ui.term);
// xterm.js draws the cursor only after its own input gets focus or a key.
// Our input comes from a separate field, so that never happens: mark the
// cursor as ready for good (also after a terminal reset).
// This uses a private field of the vendored xterm.js 5.5.
if (term._core?.coreService) {
  Object.defineProperty(term._core.coreService, 'isCursorInitialized', { get: () => true, set() {} });
}
// The DOM renderer is the default. The WebGL renderer drew text three times
// too large at devicePixelRatio 3 (iPhone) in testing; ?renderer=webgl turns it on.
if (new URLSearchParams(location.search).get('renderer') === 'webgl') {
  import('./vendor/addon-webgl.mjs').then(({ WebglAddon }) => term.loadAddon(new WebglAddon()))
    .catch(() => { /* the DOM renderer still works */ });
}
window.rexweb = { term }; // for debugging from the console

// Two size modes:
// - Phone size (default): this client takes the block and sets the terminal
//   to as many columns and rows as fit the phone at a readable font size.
//   Rex then uses that size everywhere, so the Mac shows it too, the same
//   as with the official app.
// - Original size: keep the size the block has and shrink the font to fit.
let fontSize = Number(store.get('fontSize')) || 13;
let fitPhone = store.get('fit') !== '0';

function cellSize() {
  const s = ui.term.querySelector('.xterm-screen');
  return { w: s.offsetWidth / term.cols, h: s.offsetHeight / term.rows };
}

/** In original-size mode, picks a font size so that the columns fit the screen width. */
function fitFont() {
  if (fitPhone) {
    if (term.options.fontSize !== fontSize) term.options.fontSize = fontSize;
    return;
  }
  const width = ui.screen.clientWidth - 8;
  const size = Math.max(7, Math.min(14, Math.floor(width / (term.cols * 0.6))));
  if (term.options.fontSize !== size) term.options.fontSize = size;
}

let lastAsked = '';
/** In phone-size mode, asks Rex to size the terminal to the screen. */
async function fitToPhone() {
  if (!fitPhone || !current.blockId || !control.alive) return;
  // While the Mac screen shows, the terminal area is hidden and has no size.
  if (ui.screen.hidden || ui.screen.clientWidth === 0) return;
  fitFont();
  const { w, h } = cellSize();
  if (!w || !h) return;
  const cols = Math.max(20, Math.floor((ui.screen.clientWidth - 8) / w));
  const rows = Math.max(5, Math.floor((ui.screen.clientHeight - 8) / h));
  const key = `${current.blockId}:${cols}x${rows}`;
  if (key === lastAsked) return;
  lastAsked = key;
  term.resize(cols, rows);
  try {
    await control.call('com.superlogical.terminal.resize', {
      session_id: current.sessionId, block_id: current.blockId,
      args: { columns: cols, rows, cell_width_px: Math.round(w), cell_height_px: Math.round(h) },
    });
  } catch (e) {
    lastAsked = '';
    setStatus(`크기를 바꾸지 못했어요: ${e.message}`, true);
  }
}

/** Takes the block so its size follows this phone. */
async function takeBlock() {
  if (!fitPhone || !current.blockId) return;
  await control.call('session.own_block', {
    session_id: current.sessionId, block_ids: [current.blockId], mode: 'take',
  });
  lastAsked = '';
  await fitToPhone();
}

/**
 * Gives the block back, so the Mac sizes it to its own window again.
 * Called when the phone leaves a window, and when the page goes to the
 * background. Without this the Mac kept the phone's size.
 */
function releaseBlock(sessionId = current.sessionId, blockId = current.blockId) {
  if (!fitPhone || !blockId || !control.alive) return;
  lastAsked = '';
  control.call('session.disown_block', { session_id: sessionId, block_ids: [blockId] }).catch(() => {});
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) releaseBlock();
  else if (control.alive && current.blockId) takeBlock().catch(() => {});
});

let resizeTimer = 0;
new ResizeObserver(() => {
  clearTimeout(resizeTimer);
  // Wait until the phone keyboard has finished sliding: one resize instead
  // of several. Each resize makes programs such as Claude Code redraw, and
  // quick resizes in a row can leave pieces of old screens behind.
  resizeTimer = setTimeout(() => (fitPhone ? fitToPhone() : fitFont()), 400);
}).observe(ui.screen);

async function setFitPhone(on) {
  fitPhone = on;
  store.set('fit', on ? '1' : '0');
  if (on) {
    await takeBlock().catch((e) => setStatus(`크기를 바꾸지 못했어요: ${e.message}`, true));
  } else if (current.blockId) {
    // Give the block back so the Mac can size it again.
    await control.call('session.disown_block', {
      session_id: current.sessionId, block_ids: [current.blockId],
    }).catch(() => {});
    fitFont();
  }
}

function setFontSize(size) {
  fontSize = Math.max(8, Math.min(20, size));
  store.set('fontSize', String(fontSize));
  if (fitPhone) {
    term.options.fontSize = fontSize;
    lastAsked = '';
    // Wait one frame so the new cell size is measured.
    requestAnimationFrame(() => fitToPhone());
  }
}

// ---- State -------------------------------------------------------------

// Stands in for the control connection while there is none, so callers
// get a rejected promise instead of an exception.
const OFFLINE = {
  alive: false,
  call: () => Promise.reject(new Error('연결이 끊겼어요')),
  close() {},
};
let control = OFFLINE;
let blockSession = null; // the session of current.blockId
let everConnected = false;
let current = { sessionId: null, windowId: null, blockId: null, data: null };
let views = new Map(); // session id -> last session.view

// ---- Connection state ----------------------------------------------------
//
// Each view (terminal, Mac screen) has a link state: 'connecting', 'live',
// or 'lost'. The header shows the state of the view on screen: a dot in the
// status button, a moving line under the header, and a dimmed screen while
// the link is lost. Short messages from setStatus show over it for a while.

const links = { term: 'connecting', desk: 'connecting' };
let onDesk = false; // true while the Mac screen is on show
let message = null; // { text, bad }
let messageTimer = 0;

function viewName() {
  return onDesk ? 'desk' : 'term';
}

function setLink(view, state) {
  if (links[view] === state) return;
  links[view] = state;
  if (view === 'term' && state === 'live') queueMicrotask(flushOutbox);
  // A new link state replaces an error about the old one.
  if (message?.bad && state !== 'live') message = null;
  showStatus();
}

const LINK_TEXT = { connecting: '연결 중', lost: '다시 연결 중', live: '' };

function showStatus() {
  const state = links[viewName()];
  document.body.dataset.link = state;
  ui.status.dataset.link = state;
  ui.status.textContent = message?.text ?? LINK_TEXT[state];
  ui.status.classList.toggle('bad', !!message?.bad);
  ui.status.setAttribute('aria-label', message?.text || { connecting: '연결 중', lost: '연결이 끊겨 다시 연결하는 중', live: '연결됨' }[state]);
}

/** Shows a short message in the header. Plain messages go away after 3 seconds. */
function setStatus(text, bad = false) {
  clearTimeout(messageTimer);
  message = text ? { text, bad } : null;
  if (message && !bad) messageTimer = setTimeout(() => { message = null; showStatus(); }, 3000);
  showStatus();
}

// ---- Connection --------------------------------------------------------
//
// The page reconnects by itself. iOS closes or freezes connections when the
// phone sleeps or the page goes to the background, so the page also checks
// the connection when it comes back and reconnects at once if needed. The
// terminal keeps showing the old screen until the new one arrives.

let connecting = false;
let retryTimer = 0;
let retries = 0;

async function connect() {
  if (connecting) return;
  connecting = true;
  clearTimeout(retryTimer);
  const old = control;
  control = OFFLINE;
  old.close();
  setLink('term', everConnected ? 'lost' : 'connecting');
  try {
    const c = new Control({ onEvent, onClose: () => { if (control === c) linkLost(); } });
    await c.open();
    control = c;
    // attach_all lets this connection read every session's windows and blocks
    // for the drawer. Opening a terminal still needs session.attach.
    const { sessions } = await c.call('session.attach_all', { event_scope: 'session' }, 8000);
    sessionList = sessions;
    const keep = current.sessionId;
    current.sessionId = null;
    const saved = keep ?? store.get('session');
    const first = sessions.find((s) => s.session_id === saved) ?? sessions[0];
    if (!first) { setLink('term', 'live'); setStatus('세션이 없어요', true); return; }
    await openSession(first.session_id, current.windowId ?? store.get(`window:${first.session_id}`),
      current.blockId ?? store.get('pane'));
    everConnected = true;
    retries = 0;
  } catch (e) {
    console.warn('connect failed', e);
    linkLost();
  } finally {
    connecting = false;
  }
}

/** Marks the terminal link as lost and tries again soon, waiting longer after each failure. */
function linkLost() {
  setLink('term', 'lost');
  clearTimeout(retryTimer);
  if (document.hidden) return; // try when the page shows again
  const delay = Math.min(8000, 400 * 2 ** retries);
  retries += 1;
  retryTimer = setTimeout(connect, delay);
}

/** Called when the page shows again or the network comes back. */
async function checkLink() {
  if (connecting) return;
  if (!control.alive) { retries = 0; connect(); return; }
  // The socket can look open after the phone slept but be dead. Ask a
  // small question; no answer soon means the link is gone.
  try {
    await control.call('session.list', {}, 2500);
    if (current.blockId && !current.data) openBlock(current.blockId).catch(linkLost);
  } catch {
    retries = 0;
    connect();
  }
}

document.addEventListener('visibilitychange', () => { if (!document.hidden) checkLink(); });
window.addEventListener('online', checkLink);
window.addEventListener('pageshow', (e) => { if (e.persisted) checkLink(); });

ui.status.addEventListener('click', () => {
  if (viewName() === 'desk') { desk.retry(); return; }
  if (message) setStatus('');
  if (links.term !== 'live') { retries = 0; connect(); }
});

function onEvent(ev) {
  const type = ev?.type;
  if (type === 'session_view_changed' && ev.payload?.session_id === current.sessionId) {
    loadView(current.sessionId).then((view) => {
      // The pane on show was closed, or its window was: open another one.
      const w = view.windows.find((x) => x.window_id === current.windowId);
      if (!connecting && (!w || !windowBlocks(w).includes(current.blockId))) {
        openSession(current.sessionId, current.windowId).catch(() => {});
      }
      showTitle();
    }).catch(() => {});
  }
  if (type === 'session_created' || type === 'session_destroyed' || type === 'session_label_changed') {
    control.call('session.list').then((r) => { sessionList = r.sessions; if (drawerOpen) renderDrawer(); }).catch(() => {});
  }
}

let sessionList = [];

async function loadView(sessionId) {
  const view = await control.call('session.view', { session_id: sessionId });
  views.set(sessionId, view);
  return view;
}

/**
 * The terminal panes of a window, in reading order: left to right and top
 * to bottom. A window that is not split has one pane.
 */
function windowBlocks(w) {
  const ids = [];
  const walk = (node) => {
    if (!node) return;
    if (node.block_id) ids.push(node.block_id);
    else if (node.split) { walk(node.split.before); walk(node.split.after); }
  };
  const other = new Set(); // blocks that are not terminals cannot show here
  for (const layer of w.layers ?? []) {
    walk(layer.layout);
    for (const b of layer.blocks ?? []) {
      if (!ids.includes(b.block_id)) ids.push(b.block_id);
      if (b.creator_name && b.creator_name !== 'com.superlogical.terminal') other.add(b.block_id);
    }
  }
  const terms = ids.filter((id) => !other.has(id));
  return terms.length ? terms : [w.focused_block_id];
}

/** Opens a session, one of its windows, and one pane of that window. */
async function openSession(sessionId, windowId, blockId) {
  // attach_all already lets us read the view, so ask for both at once.
  const [, view] = await Promise.all([
    current.sessionId !== sessionId ? control.call('session.attach', { session_id: sessionId }, 8000) : null,
    loadView(sessionId),
  ]);
  current.sessionId = sessionId;
  store.set('session', sessionId);
  const win = view.windows.find((w) => w.window_id === windowId)
    ?? view.windows.find((w) => w.window_id === view.active_window_id) ?? view.windows[0];
  if (!win) { setLink('term', 'live'); setStatus('창이 없어요', true); return; }
  current.windowId = win.window_id;
  store.set(`window:${sessionId}`, win.window_id);
  // The pane asked for, else the pane the Mac has in focus.
  const panes = windowBlocks(win);
  const pane = panes.includes(blockId) ? blockId
    : panes.includes(win.focused_block_id) ? win.focused_block_id : panes[0];
  store.set('pane', pane);
  showTitle();
  await openBlock(pane);
  describeBlock(sessionId, pane).then(showTitle).catch(() => {});
}

function sessionName(sessionId) {
  const s = sessionList.find((x) => x.session_id === sessionId);
  return s?.label || sessionId.slice(-6);
}

function windowName(sessionId, w, i) {
  const info = blockInfo.get(w.focused_block_id);
  if (info?.name) return info.name;
  return /^Window [0-9a-f]{8}$/.test(w.label || '') || !w.label ? `창 ${i + 1}` : w.label;
}

function showTitle() {
  const view = views.get(current.sessionId);
  const i = view?.windows.findIndex((w) => w.window_id === current.windowId) ?? -1;
  const win = i >= 0 ? view.windows[i] : null;
  const panes = win ? windowBlocks(win) : [];
  const p = panes.indexOf(current.blockId);
  ui.titleSession.textContent = current.sessionId ? sessionName(current.sessionId) : '';
  // In a split window the title names the pane on show.
  const paneName = panes.length > 1 ? blockInfo.get(current.blockId)?.name : '';
  ui.titleWindow.textContent = paneName || (win ? windowName(current.sessionId, win, i) : '');
  paneButton.hidden = panes.length < 2;
  if (panes.length > 1) {
    paneButton.textContent = `${p + 1}/${panes.length}`;
    paneButton.setAttribute('aria-label', `페인 ${panes.length}개 중 ${p + 1}번째. 누르면 다음 페인을 보여요`);
  }
}

// In a split window this button shows the next pane.
const paneButton = document.getElementById('pane');
paneButton.addEventListener('click', () => {
  const win = views.get(current.sessionId)?.windows.find((w) => w.window_id === current.windowId);
  if (!win) return;
  const panes = windowBlocks(win);
  const next = panes[(panes.indexOf(current.blockId) + 1) % panes.length];
  openSession(current.sessionId, current.windowId, next).catch(linkLost);
});

// ---- What runs in a block ----------------------------------------------
//
// Rex labels windows like "Window 1a2b3c4d". Like the official app, we name
// a window by what runs in its focused block: the agent or program, its
// state, and the terminal title.

const blockInfo = new Map(); // block id -> { name, app, state, msg, updatedAt }
const STATES = { working: '작업 중', blocked: '입력 기다림', done: '끝남', error: '오류', idle: '쉬는 중' };

async function describeBlock(sessionId, blockId) {
  const ask = (m) => control.call(`com.superlogical.terminal.${m}`, {
    session_id: sessionId, block_id: blockId, args: {},
  }).catch(() => null);
  const [status, proc, title] = await Promise.all([ask('program_status'), ask('process'), ask('title')]);

  const records = status?.records ?? [];
  const latest = records.reduce((a, r) => (!a || r.updated_at > a.updated_at ? r : a), null);
  const record = records.find((r) => r.effective_app) ?? latest;
  const fg = proc?.foreground;
  const fgName = fg?.script ? fg.script.split('/').pop() : (fg?.argv0 || fg?.name || '').replace(/^-/, '');
  const app = record?.effective_app || fgName;
  const state = latest?.state;
  const text = (title?.title || '').trim();

  const parts = [];
  if (app) parts.push(app);
  if (text && text !== app) parts.push(text.length > 40 ? `${text.slice(0, 40)}...` : text);
  const info = {
    name: parts.join(' - '), app, state, title: text,
    msg: latest?.msg || '', updatedAt: latest?.updated_at || '', sessionId, blockId,
  };
  blockInfo.set(blockId, info);
  return info;
}

// ---- Drawer: sessions and activity -------------------------------------

const drawer = document.getElementById('drawer');
const drawerBody = document.getElementById('drawer-body');
const shade = document.getElementById('shade');
let drawerOpen = false;
let drawerTab = store.get('drawerTab') || 'sessions';
if (drawerTab === 'artifacts') drawerTab = 'sessions'; // until we know artifacts are on
let drawerTimer = 0;

function setDrawer(open) {
  drawerOpen = open;
  drawer.classList.toggle('open', open);
  shade.hidden = !open;
  drawer.setAttribute('aria-hidden', String(!open));
  clearInterval(drawerTimer);
  if (open) {
    renderDrawer();
    refreshDrawer();
    drawerTimer = setInterval(refreshDrawer, 5000);
  }
}

document.getElementById('menu').addEventListener('click', () => setDrawer(!drawerOpen));
shade.addEventListener('click', () => setDrawer(false));
for (const tab of document.querySelectorAll('#drawer [role="tab"]')) {
  tab.addEventListener('click', () => {
    drawerTab = tab.dataset.tab;
    store.set('drawerTab', drawerTab);
    renderDrawer();
  });
}

/** Loads every session's windows and what runs in them. */
async function refreshDrawer() {
  if (!control || document.hidden) return;
  await Promise.all(sessionList.map(async (s) => {
    const view = await loadView(s.session_id).catch(() => null);
    if (!view) return;
    await Promise.all(view.windows.flatMap((w) => windowBlocks(w)).map((b) => describeBlock(s.session_id, b)));
  }));
  await loadArtifacts();
  // Only the lists change; redrawing the other tabs would reset what you type there.
  if (drawerOpen && ['sessions', 'activity', 'artifacts'].includes(drawerTab)) renderDrawer();
  showTitle();
}

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

function stateChip(state) {
  if (!state || !STATES[state]) return null;
  return el('span', `chip ${state}`, STATES[state]);
}

function ago(iso) {
  if (!iso) return '';
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return '방금';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  return `${Math.floor(s / 86400)}일 전`;
}

function renderDrawer() {
  for (const tab of document.querySelectorAll('#drawer [role="tab"]')) {
    tab.setAttribute('aria-selected', String(tab.dataset.tab === drawerTab));
  }
  drawerBody.replaceChildren(
    drawerTab === 'activity' ? renderActivity()
      : drawerTab === 'settings' ? renderSettings()
        : drawerTab === 'keys' ? renderKeyEditor()
          : drawerTab === 'artifacts' ? renderArtifacts() : renderSessions());
}

// ---- Drawer: artifacts ------------------------------------------------------
//
// The gateway serves artifacts (documents, designs and forms that agents
// publish for review) when they are turned on. The tab stays hidden otherwise.

const artifactsTab = document.querySelector('#drawer [data-tab="artifacts"]');
let artifacts = null; // null: not loaded yet or turned off

async function loadArtifacts() {
  try {
    const r = await fetch('/api/artifacts', { cache: 'no-store' });
    if (r.status === 404) { artifacts = null; artifactsTab.hidden = true; return; }
    if (!r.ok) return;
    artifacts = await r.json();
  } catch { return; }
  artifactsTab.hidden = false;
  const waiting = artifacts.filter((a) => a.awaitingAnswer || a.unseen || a.openCommentCount > 0).length;
  artifactsTab.textContent = '아티팩트';
  if (waiting) artifactsTab.append(el('span', 'tab-count', String(waiting)));
  artifactsTab.setAttribute('aria-label', waiting ? `아티팩트, 새 소식 ${waiting}개` : '아티팩트');
  if (store.get('drawerTab') === 'artifacts' && drawerTab === 'sessions' && !drawerOpen) drawerTab = 'artifacts';
}

function artifactButton(a) {
  const b = el('a', 'item');
  b.href = a.url;
  b.target = '_blank';
  b.rel = 'noopener';
  const top = el('span', 'item-top');
  top.append(el('span', 'item-name', a.title || a.slug));
  if (a.awaitingAnswer) top.append(el('span', 'chip blocked', '답 기다림'));
  else if (a.openCommentCount > 0) top.append(el('span', 'chip working', `댓글 ${a.openCommentCount}`));
  if (a.unseen) top.append(el('span', 'chip done', '새 버전'));
  b.append(top);
  if (a.latest?.note) b.append(el('span', 'item-msg', a.latest.note));
  b.append(el('span', 'item-meta', `${a.project} | v${a.latestVersion} | ${ago(a.updatedAt)}`));
  return b;
}

function renderArtifacts() {
  const list = el('div', 'list');
  if (!artifacts) {
    list.append(el('p', 'empty', '불러오는 중'));
    return list;
  }
  const first = artifacts[0]?.url;
  if (first) {
    const all = el('a', 'item item-link', '아티팩트 화면 열기');
    all.href = new URL(first).origin + '/';
    all.target = '_blank';
    all.rel = 'noopener';
    list.append(all);
  }
  if (!artifacts.length) {
    list.append(el('p', 'empty', '아직 올린 아티팩트가 없어요. 에이전트가 artifact 명령으로 문서나 시안을 올리면 여기에 나와요.'));
    return list;
  }
  for (const a of artifacts.slice(0, 40)) list.append(artifactButton(a));
  return list;
}

loadArtifacts();

/**
 * A button that opens one pane. With no pane given, it opens the window and
 * shows the window's name. With a pane, it shows the name of that pane.
 */
function windowButton(sessionId, w, i, blockId) {
  const split = windowBlocks(w).length > 1;
  const info = blockInfo.get(blockId ?? w.focused_block_id);
  const b = el('button', blockId && split ? 'item pane' : 'item');
  b.type = 'button';
  const here = sessionId === current.sessionId && w.window_id === current.windowId;
  if (here && (!blockId || !split || blockId === current.blockId)) b.classList.add('current');
  const top = el('span', 'item-top');
  const name = blockId && split ? (info?.name || `페인 ${windowBlocks(w).indexOf(blockId) + 1}`) : windowName(sessionId, w, i);
  top.append(el('span', 'item-name', name));
  const chip = stateChip(info?.state);
  if (chip) top.append(chip);
  b.append(top);
  if (info?.msg) b.append(el('span', 'item-msg', info.msg));
  b.addEventListener('click', () => { setDrawer(false); openSession(sessionId, w.window_id, blockId); });
  return b;
}

/** A window that is not split is one button. A split window lists its panes below its name. */
function windowItems(sessionId, w, i) {
  const panes = windowBlocks(w);
  if (panes.length < 2) return [windowButton(sessionId, w, i)];
  const head = el('div', 'item-head', windowName(sessionId, w, i));
  return [head, ...panes.map((b) => windowButton(sessionId, w, i, b))];
}

function renderSessions() {
  const list = el('div', 'list');
  for (const s of sessionList) {
    const group = el('section', 'group');
    group.append(el('h3', '', s.label || s.session_id.slice(-6)));
    const view = views.get(s.session_id);
    if (!view) group.append(el('p', 'empty', '불러오는 중'));
    else view.windows.forEach((w, i) => group.append(...windowItems(s.session_id, w, i)));
    list.append(group);
  }
  return list;
}

/** Every block that an agent or program reported a status for, newest report first. */
function renderActivity() {
  const rows = [];
  for (const s of sessionList) {
    const view = views.get(s.session_id);
    view?.windows.forEach((w, i) => {
      for (const blockId of windowBlocks(w)) {
        const info = blockInfo.get(blockId);
        if (info?.updatedAt) rows.push({ s, w, i, info, blockId });
      }
    });
  }
  rows.sort((a, b) => (a.info.updatedAt < b.info.updatedAt ? 1 : -1));
  const list = el('div', 'list');
  if (!rows.length) {
    list.append(el('p', 'empty', '아직 상태를 알린 에이전트가 없어요. Claude Code 같은 에이전트가 일하면 여기에 나와요.'));
    return list;
  }
  for (const { s, w, i, info, blockId } of rows) {
    const b = windowButton(s.session_id, w, i, blockId);
    b.append(el('span', 'item-meta', `${s.label || s.session_id.slice(-6)} | ${ago(info.updatedAt)}`));
    list.append(b);
  }
  return list;
}

function stepper(label, value, format, onStep) {
  const row = el('div', 'setting');
  row.append(el('span', 'setting-label', label));
  const minus = el('button', 'step', '-');
  const shown = el('span', 'setting-value', format(value));
  const plus = el('button', 'step', '+');
  minus.setAttribute('aria-label', `${label} 줄이기`);
  plus.setAttribute('aria-label', `${label} 늘리기`);
  for (const [b, d] of [[minus, -1], [plus, 1]]) {
    b.type = 'button';
    b.addEventListener('click', () => { shown.textContent = format(onStep(d)); });
  }
  const controls = el('span', 'setting-controls');
  controls.append(minus, shown, plus);
  row.append(controls);
  return row;
}

function toggle(label, checked, onChange) {
  const row = el('label', 'setting');
  row.append(el('span', 'setting-label', label));
  const check = el('input');
  check.type = 'checkbox';
  check.checked = checked;
  check.addEventListener('change', () => onChange(check.checked));
  row.append(check);
  return row;
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round2 = (v) => Math.round(v * 100) / 100;

function renderSettings() {
  const box = el('div', 'settings');
  const heading = (text) => box.append(el('h3', 'settings-head', text));
  const hint = (text) => box.append(el('p', 'hint', text));

  heading('화면');
  box.append(stepper('글자 크기', fontSize, String, (d) => { setFontSize(fontSize + d); return fontSize; }));
  if (!fitPhone) hint('폰 크기 맞추기를 끄면 글자 크기를 화면 폭에 맞춰 자동으로 정해요.');
  box.append(toggle('터미널을 폰 크기로 맞추기', fitPhone, (on) => setFitPhone(on).then(renderDrawer)));
  hint('켜면 이 폰이 터미널 크기를 정해요. 그동안 Mac 화면도 같은 크기가 돼요.');

  heading('터치');
  box.append(stepper('스크롤 속도', prefs.scrollSpeed, (v) => `${v}배`, (d) => {
    setPref('scrollSpeed', round2(clamp(prefs.scrollSpeed + d * 0.25, 0.25, 4)));
    return prefs.scrollSpeed;
  }));
  hint('손가락을 움직인 거리에 비해 몇 줄을 넘길지 정해요.');
  box.append(stepper('조이스틱 누르는 시간', prefs.holdMs, (v) => `${(v / 1000).toFixed(2)}초`, (d) => {
    setPref('holdMs', clamp(prefs.holdMs + d * 50, 150, 1000));
    return prefs.holdMs;
  }));
  hint('이만큼 누르고 있으면 조이스틱이 나와요.');
  box.append(stepper('화살표 반복 속도', prefs.joySpeed, (v) => `${v}단계`, (d) => {
    setPref('joySpeed', clamp(prefs.joySpeed + d, 1, 7));
    return prefs.joySpeed;
  }));
  hint('조이스틱을 밀 때 방향키가 반복되는 빠르기예요. 멀리 밀면 더 빨라져요.');
  box.append(toggle('진동', prefs.haptics, (on) => setPref('haptics', on)));
  hint('조이스틱이 키를 보낼 때 짧게 진동해요. iPhone은 iOS 18 이상에서만 돼요.');

  heading('Mac 화면');
  box.append(stepper('포인터 속도', prefs.deskSpeed, (v) => `${v}배`, (d) => {
    setPref('deskSpeed', round2(clamp(prefs.deskSpeed + d * 0.25, 0.5, 5)));
    return prefs.deskSpeed;
  }));
  hint('한 손가락으로 밀 때 Mac의 포인터가 움직이는 빠르기예요.');
  box.append(stepper('두 손가락 스크롤 속도', prefs.deskScroll, (v) => `${v}배`, (d) => {
    setPref('deskScroll', round2(clamp(prefs.deskScroll + d * 0.25, 0.25, 4)));
    return prefs.deskScroll;
  }));

  heading('입력');
  box.append(toggle('실시간 입력', live, (on) => setLive(on)));
  hint('켜면 치는 글자가 바로 터미널로 가요. Tab 자동 완성이나 y/n 질문에 편해요. 끄면 다 쓴 뒤 보내기로 한꺼번에 보내요.');
  box.append(stepper('한글 기다리는 시간', prefs.liveWait, (v) => `${(v / 1000).toFixed(1)}초`, (d) => {
    setPref('liveWait', clamp(prefs.liveWait + d * 100, 200, 2000));
    return prefs.liveWait;
  }));
  hint('실시간 입력에서 마지막 한글 글자는 조합이 끝날 때까지 이만큼 기다렸다가 보내요.');

  const reset = el('button', 'step wide', '터치와 입력 설정을 처음 값으로');
  reset.type = 'button';
  reset.addEventListener('click', () => {
    Object.assign(prefs, PREF_DEFAULTS);
    store.set('prefs', JSON.stringify(prefs));
    renderDrawer();
  });
  box.append(reset);
  return box;
}

// Keep the title fresh: titles and agent states change without a view change.
setInterval(() => {
  if (control && current.blockId && !document.hidden) {
    describeBlock(current.sessionId, current.blockId).then(showTitle).catch(() => {});
  }
}, 5000);

// ---- Terminal stream ---------------------------------------------------

async function openBlock(blockId) {
  const old = current.data;
  current.data = null;
  old?.close();
  // The old block may be in another session: openSession already moved on.
  if (current.blockId && current.blockId !== blockId) releaseBlock(blockSession, current.blockId);
  blockSession = current.sessionId;
  current.blockId = blockId;
  // The old screen stays until the new one is ready, so a reconnect or a
  // window switch does not flash an empty terminal.
  if (links.term === 'live') setLink('term', 'connecting');

  const { ticket } = await control.call('data.connect', {
    session_id: current.sessionId, block_id: blockId,
    data_ref_id: 'terminal', subprotocol: 'rex.data.terminal.v1',
  }, 8000);
  if (current.blockId !== blockId) return; // the user switched again meanwhile

  let filter = null;
  let exited = false;
  let head = new Uint8Array(0); // bytes before the snapshot is complete
  let phase = 'head'; // head -> decoding -> live
  const queued = [];

  const feed = (bytes) => {
    const vt = filter.push(bytes);
    if (!vt.length) return;
    noteRedraw(vt);
    term.write(vt);
  };

  const onRex = (msg) => {
    if (msg.type === 'resize' && msg.cols && msg.rows) {
      // A program may print its whole history again for the new size.
      if (msg.cols !== term.cols || msg.rows !== term.rows) startRedraw();
      term.resize(msg.cols, msg.rows);
      fitFont();
    } else if (msg.type === 'child_exited') {
      exited = true;
      setLink('term', 'live');
      setStatus('프로그램이 끝났어요', true);
    }
  };

  const ws = openData(ticket, {
    onWelcome: ({ nonce }) => {
      filter = new ApcFilter(nonce, onRex);
    },
    onData: async (chunk) => {
      if (current.data !== ws) return;
      if (phase === 'live') return feed(chunk);
      if (phase === 'decoding') return queued.push(chunk);

      const joined = new Uint8Array(head.length + chunk.length);
      joined.set(head);
      joined.set(chunk, head.length);
      head = joined;
      const len = snapshotLength(head);
      if (len === -1) return; // wait for more bytes
      // Taking the block may have set a new size, and a program may now print
      // its whole history again. So the terminal stays hidden from the first
      // screen until the output pauses.
      if (len === 0) { // a stream without a snapshot
        phase = 'live';
        startRedraw();
        term.reset();
        setLink('term', 'live');
        return feed(head);
      }

      phase = 'decoding';
      let snap = null;
      try {
        snap = await decodeSnapshot(head.subarray(0, len));
      } catch { /* drawn by the server below */ }
      if (current.data !== ws) return;
      startRedraw();
      term.reset();
      if (snap) {
        term.resize(snap.cols, snap.rows);
        fitFont();
        term.write(snap.vt);
      } else {
        await drawFromServer();
      }
      phase = 'live';
      setLink('term', 'live');
      feed(head.subarray(len));
      for (const c of queued.splice(0)) feed(c);
    },
    onClose: () => {
      if (current.data !== ws) return;
      current.data = null;
      // Only this stream closed: open it again. If the whole link is gone,
      // the control connection reports that and connect() takes over.
      setLink('term', 'lost');
      setTimeout(() => {
        if (current.data || connecting) return;
        if (exited) return; // the program ended; nothing to reconnect to
        if (control.alive) openBlock(blockId).catch(linkLost);
        else linkLost();
      }, 300);
    },
  });
  current.data = ws;
  takeBlock().catch((e) => setStatus(`크기를 바꾸지 못했어요: ${e.message}`, true));
}

// ---- Full redraws --------------------------------------------------------
//
// Some programs, such as agy, answer a size change by clearing the screen
// and the scrollback and printing their whole history again. That happens
// each time this page takes a block and sets its size. Shown as it arrives,
// the history runs past from the top, which is slow to watch. So when a
// block opens, after a size change, or when the output clears the
// scrollback, the terminal is hidden. It shows again at the bottom when the
// output pauses.

const REDRAW_QUIET_MS = 150;
const REDRAW_MAX_MS = 4000;
let redraw = null; // { until, timer }

/** True if the bytes clear the scrollback (ESC [ 3 J). */
function clearsScrollback(vt) {
  for (let i = 0; i + 3 < vt.length; i++) {
    if (vt[i] === 0x1b && vt[i + 1] === 0x5b && vt[i + 2] === 0x33 && vt[i + 3] === 0x4a) return true;
  }
  return false;
}

function startRedraw() {
  if (!redraw) {
    redraw = { until: performance.now() + REDRAW_MAX_MS, timer: 0 };
    ui.term.classList.add('redrawing');
  }
  waitForQuiet();
}

function noteRedraw(vt) {
  if (!redraw && clearsScrollback(vt)) startRedraw();
  else if (redraw) waitForQuiet();
}

function waitForQuiet() {
  clearTimeout(redraw.timer);
  const wait = Math.max(0, Math.min(REDRAW_QUIET_MS, redraw.until - performance.now()));
  redraw.timer = setTimeout(endRedraw, wait);
}

function endRedraw() {
  if (!redraw) return;
  clearTimeout(redraw.timer);
  redraw = null;
  // The callback runs once the terminal has taken in everything written so far.
  term.write('', () => {
    if (redraw) return; // another redraw started meanwhile
    term.scrollToBottom();
    ui.term.classList.remove('redrawing');
  });
}

/** Fallback when the snapshot cannot be decoded: ask the server for the screen as VT. */
async function drawFromServer() {
  try {
    const r = await control.call('com.superlogical.terminal.format', {
      session_id: current.sessionId, block_id: current.blockId,
      args: { format: 'vt', extra_cursor: true, extra_modes: true, extra_style: true, extra_palette: true },
    });
    const text = r?.content ?? '';
    if (text) term.write(text);
  } catch { /* leave the screen empty; new output still appears */ }
}

// ---- Input -------------------------------------------------------------
//
// The iOS Korean keyboard composes by deleting and re-inserting the last
// syllable, without composition events. A plain textarea handles that
// correctly, so we let the user type into it and send only finished text.

// Keys typed while the link is down wait here and go out, in order, when
// the terminal is back. Without this they were lost, and live mode then
// sent backspaces for characters the terminal never got.
// Keys older than OUTBOX_MAX_MS are dropped: after a long break, old
// typing could do something you no longer expect.
const OUTBOX_MAX_MS = 20000;
const outbox = [];
window.rexweb.outbox = outbox; // for debugging from the console

function sendEvent(event) {
  if (!current.blockId) return;
  // Typing brings the view back to the cursor, like a normal terminal.
  term.scrollToBottom();
  const item = { sessionId: current.sessionId, blockId: current.blockId, event, at: Date.now() };
  // While keys wait, new keys wait behind them, so the order stays right.
  if (!control.alive || links.term !== 'live' || outbox.length) { outbox.push(item); return; }
  post(item);
}

function post(item) {
  control.call('block.event', { session_id: item.sessionId, block_id: item.blockId, event: item.event })
    .catch((e) => setStatus(`보내지 못했어요: ${e.message}`, true));
}

/** Sends the keys that waited for the link. Called when the terminal is live again. */
function flushOutbox() {
  if (!outbox.length) return;
  const now = Date.now();
  const items = outbox.splice(0);
  const fresh = items.filter((i) => now - i.at < OUTBOX_MAX_MS && i.blockId === current.blockId);
  for (const i of fresh) post(i);
  if (fresh.length < items.length) setStatus('오래 끊긴 동안 친 글자는 보내지 않았어요', true);
}

const sendKey = (payload) => sendEvent({ type: 'key', payload });
const sendPaste = (text) => sendEvent({ type: 'paste', payload: { text } });

// Enter in the field makes a new line. Only the send button sends.
// One line goes as typed keys. Several lines go as one paste, so that a
// program such as Claude Code takes them as one message instead of
// running each line.
function submit() {
  if (onDesk) { flushLive(); desk.key('return'); resetLive(); return; }
  if (live) { sendKey(Keys.enter()); resetLive(); return; }
  const text = ui.input.value;
  if (text.includes('\n')) sendPaste(text);
  else for (const ch of text) sendKey(Keys.text(ch));
  sendKey(Keys.enter());
  ui.input.value = '';
  lastValue = '';
  autosize();
}

ui.form.addEventListener('submit', (e) => { e.preventDefault(); submit(); });

ui.input.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (e.key === 'Backspace' && ui.input.value === '') {
    e.preventDefault();
    if (onDesk) desk.key('backspace');
    else sendKey(Keys.backspace());
    return;
  }
  if (onDesk) {
    const name = { Enter: 'return', Tab: 'tab', Escape: 'escape',
      ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' }[e.key];
    if (name && !e.shiftKey) {
      e.preventDefault();
      flushLive();
      desk.key(name, [...deskMods]);
      clearDeskMods();
      if (name === 'return') resetLive();
    }
    return;
  }
  if (!live) return;
  // Live mode: keys from a hardware keyboard go straight through.
  const direct = { Enter: Keys.enter, Tab: Keys.tab, Escape: Keys.escape,
    ArrowUp: Keys.up, ArrowDown: Keys.down, ArrowLeft: Keys.left, ArrowRight: Keys.right }[e.key];
  if (direct && !e.shiftKey) {
    e.preventDefault();
    flushLive();
    sendKey(direct());
    resetLive(); // the line changed in a way the field cannot follow
  }
});

// ---- Live input ----------------------------------------------------------
//
// In live mode every change in the field goes to the terminal at once, so
// Tab completion and y/n prompts work as you type. The field mirrors what
// was sent since the last Enter: when the text changes, the page sends
// backspaces for what was removed, then the new characters.
// A Hangul syllable at the end can still change while you type it
// (for example ㅎ, 하, 한), so it waits until the next character or a short
// pause. That keeps the terminal from seeing every step.

// On unless turned off in the settings: typing straight on the terminal.
let live = store.get('live') !== '0';
let liveSent = ''; // what the terminal got since the last Enter
let liveTimer = 0;
const HANGUL = /[\u1100-\u11ff\u3131-\u318e\uac00-\ud7a3]$/;

function syncLive(all) {
  clearTimeout(liveTimer);
  let target = ui.input.value;
  if (!all && HANGUL.test(target)) {
    target = target.slice(0, -1);
    liveTimer = setTimeout(() => syncLive(true), prefs.liveWait);
  }
  const a = [...liveSent];
  const b = [...target];
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  if (onDesk) {
    for (let i = p; i < a.length; i++) desk.key('backspace');
    // Newlines go as Return; the rest goes as text, which also suits Korean.
    for (const part of b.slice(p).join('').split(/(\n)/)) {
      if (part === '\n') desk.key('return');
      else if (part) desk.text(part);
    }
  } else {
    for (let i = p; i < a.length; i++) sendKey(Keys.backspace());
    for (const ch of b.slice(p)) sendKey(ch === '\n' ? Keys.enter() : Keys.text(ch));
  }
  liveSent = target;
  // After a typed newline the field starts over.
  if (target.includes('\n') && target === ui.input.value) resetLive();
  if (direct) showPreedit();
}

function flushLive() { if (live || onDesk) syncLive(true); }

function resetLive() {
  clearTimeout(liveTimer);
  ui.input.value = '';
  liveSent = '';
  lastValue = '';
  autosize();
  if (direct) showPreedit();
}

function setLive(on) {
  if (on && !live) { flushLive(); resetLive(); }
  if (!on && live) { flushLive(); resetLive(); }
  live = on;
  store.set('live', on ? '1' : '0');
  syncPressed();
  ui.input.placeholder = on ? '치는 대로 바로 보내요' : '여기에 입력하고 보내기를 누르세요';
  ui.send.textContent = on ? 'Enter' : '보내기';
  updateDirect();
}

// ---- Typing straight into the terminal -----------------------------------
//
// In live mode the input row goes away and you type on the terminal itself:
// a tap on the terminal opens the keyboard, and the text appears where the
// terminal's cursor is. Underneath, the same text field still takes the
// keys (it keeps the iOS Korean keyboard working); it only becomes
// invisible and sits on the cursor. A Hangul syllable that is still being
// composed shows in a small box at the cursor until it goes out.

const preedit = document.getElementById('preedit');
let direct = false;

function updateDirect() {
  const on = live && !onDesk;
  if (on === direct) return;
  direct = on;
  document.body.classList.toggle('direct', on);
  if (!on) {
    ui.input.style.left = ui.input.style.top = '';
    preedit.hidden = true;
  }
  placeCaret();
}

/** Where the terminal's cursor is on the page, in CSS pixels. */
function cursorBox() {
  const el = ui.term.querySelector('.xterm-screen');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const w = r.width / term.cols;
  const h = r.height / term.rows;
  const b = term.buffer.active;
  const row = b.cursorY + b.baseY - b.viewportY; // when scrolled back, the cursor may be off screen
  return { x: r.left + b.cursorX * w, y: r.top + row * h, w, h };
}

let caretFrame = 0;
function placeCaret() {
  if (!direct || caretFrame) return;
  caretFrame = requestAnimationFrame(() => {
    caretFrame = 0;
    const c = cursorBox();
    if (!c) return;
    const screen = ui.screen.getBoundingClientRect();
    // Keep the field inside the terminal area, so iOS does not scroll the page to it.
    const x = Math.min(Math.max(c.x, screen.left), screen.right - 40);
    const y = Math.min(Math.max(c.y, screen.top), screen.bottom - c.h);
    ui.input.style.left = `${x}px`;
    ui.input.style.top = `${y}px`;
    showPreedit(c);
  });
}

function showPreedit(c = cursorBox()) {
  const value = ui.input.value;
  const pending = direct && value.startsWith(liveSent) ? value.slice(liveSent.length) : '';
  preedit.hidden = !pending || !c;
  if (preedit.hidden) return;
  preedit.textContent = pending;
  preedit.style.left = `${c.x}px`;
  preedit.style.top = `${c.y}px`;
  preedit.style.height = `${c.h}px`;
  preedit.style.minWidth = `${c.w * 2}px`;
  preedit.style.fontSize = `${Math.round(c.h * 0.78)}px`;
  preedit.style.lineHeight = `${c.h}px`;
}

term.onCursorMove(placeCaret);
term.onRender(placeCaret);
term.onScroll(placeCaret);
ui.screen.addEventListener('scroll', placeCaret, { passive: true });
window.visualViewport?.addEventListener('resize', placeCaret);

// The cursor blinks while the keyboard is up, so you can see where text goes.
ui.input.addEventListener('focus', () => { if (direct) term.options.cursorBlink = true; });
ui.input.addEventListener('blur', () => { term.options.cursorBlink = false; preedit.hidden = true; });

function autosize() {
  ui.input.style.height = 'auto';
  ui.input.style.height = `${ui.input.scrollHeight}px`;
}

// ---- Ctrl ---------------------------------------------------------------
//
// Tap Ctrl, then type a letter on the phone keyboard: the letter is not
// added to the field, and Ctrl plus that letter goes to the terminal.
// The Korean keyboard works too: each jamo stands for the Latin letter on
// the same key of the 2-set layout (for example ㅊ is c).

let armed = null; // 'ctrl' or 'alt' while that key waits for a letter
let lastValue = '';

const HANGUL_TO_LATIN = {
  'ㅂ': 'q', 'ㅈ': 'w', 'ㄷ': 'e', 'ㄱ': 'r', 'ㅅ': 't', 'ㅛ': 'y', 'ㅕ': 'u', 'ㅑ': 'i', 'ㅐ': 'o', 'ㅔ': 'p',
  'ㅁ': 'a', 'ㄴ': 's', 'ㅇ': 'd', 'ㄹ': 'f', 'ㅎ': 'g', 'ㅗ': 'h', 'ㅓ': 'j', 'ㅏ': 'k', 'ㅣ': 'l',
  'ㅋ': 'z', 'ㅌ': 'x', 'ㅊ': 'c', 'ㅍ': 'v', 'ㅠ': 'b', 'ㅜ': 'n', 'ㅡ': 'm',
  'ㅃ': 'q', 'ㅉ': 'w', 'ㄸ': 'e', 'ㄲ': 'r', 'ㅆ': 't', 'ㅒ': 'o', 'ㅖ': 'p',
};
const CTRL_SYMBOLS = { '[': ['bracket_left', 91], ']': ['bracket_right', 93], '\\': ['backslash', 92], ' ': ['space', 32] };

/** Arms Ctrl or Alt for the next letter, or disarms with null. */
function setArmed(mod) {
  armed = mod;
  syncPressed();
}
const setCtrl = (on) => setArmed(on ? 'ctrl' : null);

function modKeyFor(ch, mod) {
  const lower = (HANGUL_TO_LATIN[ch] ?? ch).toLowerCase();
  if (/^[a-z]$/.test(lower)) return mod === 'alt' ? Keys.alt(lower) : Keys.ctrl(lower);
  if (mod === 'alt') return null;
  const sym = CTRL_SYMBOLS[lower];
  if (sym) return { ...Keys.ctrl('a'), key: sym[0], unshifted_codepoint: sym[1] };
  return null;
}

ui.input.addEventListener('input', () => {
  if (onDesk && deskMods.size) {
    // A modifier is armed: the typed letter becomes a shortcut, such as Cmd C.
    const now = ui.input.value;
    let i = 0;
    while (i < lastValue.length && now[i] === lastValue[i]) i++;
    const typed = [...now.slice(i)][0];
    ui.input.value = lastValue;
    if (typed) {
      const latin = (HANGUL_TO_LATIN[typed] ?? typed).toLowerCase();
      desk.key(latin === ' ' ? 'space' : latin, [...deskMods]);
    }
    clearDeskMods();
  } else if (armed && !onDesk) {
    const now = ui.input.value;
    // Find what was typed: the text now has one more character than before.
    let i = 0;
    while (i < lastValue.length && now[i] === lastValue[i]) i++;
    const typed = [...now.slice(i)][0];
    ui.input.value = lastValue;
    const key = typed && modKeyFor(typed, armed);
    if (key) sendKey(key);
    setCtrl(false);
  }
  lastValue = ui.input.value;
  if (live || onDesk) syncLive(false);
  autosize();
});

// ---- Key bar -------------------------------------------------------------
//
// The row of keys above the phone keyboard. Like Termius, you choose its
// keys and their order in the drawer (tab 키), and you can make your own
// buttons that type a text or a command. The row is kept in localStorage.

const ICONS = {
  up: 'M3 10l5-5 5 5', down: 'M3 6l5 5 5-5', left: 'M10 3l-5 5 5 5', right: 'M6 3l5 5-5 5',
  edit: 'M3 13l.8-3.2L11 2.6l2.4 2.4-7.2 7.2L3 13z',
};

/** Every key the row can hold. group says where the editor lists it. */
const KEY_CATALOG = {
  ctrl: { label: 'Ctrl', group: '기능' },
  alt: { label: 'Alt', group: '기능' },
  file: { label: '파일', group: '기능' },
  escape: { label: 'Esc', group: '키', make: Keys.escape },
  tab: { label: 'Tab', group: '키', make: Keys.tab },
  'shift-tab': { label: 'Shift Tab', group: '키', make: Keys.shiftTab },
  enter: { label: 'Enter', group: '키', make: Keys.enter },
  // Ctrl J: Claude Code and similar agents start a new line in the prompt
  // instead of sending it. In a plain shell it works like Enter.
  newline: { label: '줄바꿈', group: '키', make: () => Keys.ctrl('j') },
  'ctrl-enter': { label: '^Enter', aria: 'Ctrl Enter', group: '키', make: Keys.ctrlEnter },
  backspace: { label: '지우기', group: '키', make: Keys.backspace },
  delete: { label: 'Del', group: '키', make: Keys.del },
  up: { label: '위', icon: 'up', group: '이동', make: Keys.up },
  down: { label: '아래', icon: 'down', group: '이동', make: Keys.down },
  left: { label: '왼쪽', icon: 'left', group: '이동', make: Keys.left },
  right: { label: '오른쪽', icon: 'right', group: '이동', make: Keys.right },
  home: { label: 'Home', group: '이동', make: Keys.home },
  end: { label: 'End', group: '이동', make: Keys.end },
  pgup: { label: 'PgUp', group: '이동', make: Keys.pageUp },
  pgdn: { label: 'PgDn', group: '이동', make: Keys.pageDown },
};
for (const l of 'abcdefghijklmnopqrstuvwxyz') {
  const L = l.toUpperCase();
  // Shown the way terminals write them: ^C is Ctrl C.
  KEY_CATALOG[`ctrl-${l}`] = { label: `^${L}`, aria: `Ctrl ${L}`, group: 'Ctrl 조합', make: () => Keys.ctrl(l) };
}
for (const l of 'abcdefghijklmnopqrstuvwxyz') {
  const L = l.toUpperCase();
  KEY_CATALOG[`alt-${l}`] = { label: `Alt ${L}`, group: 'Alt 조합', make: () => Keys.alt(l) };
}
for (let n = 1; n <= 12; n++) KEY_CATALOG[`f${n}`] = { label: `F${n}`, group: 'F 키', make: () => Keys.f(n) };
for (const ch of '|~/\\-_*$`\'":;<>{}[]()&!#=@%^+?') {
  KEY_CATALOG[`sym:${ch}`] = { label: ch, group: '기호', make: () => Keys.text(ch) };
}
const GROUPS = ['기능', '키', '이동', 'Ctrl 조합', 'Alt 조합', '기호', 'F 키'];
const DEFAULT_BAR = ['escape', 'tab', 'ctrl', 'ctrl-c', 'ctrl-d', 'up', 'down', 'left', 'right', 'backspace', 'newline', 'enter', 'file'];

// An entry is a catalog id, or { label, text, enter } for your own button.
let bar = loadBar();

function loadBar() {
  try {
    const saved = JSON.parse(store.get('keybar'));
    if (Array.isArray(saved)) {
      return saved.filter((e) => (typeof e === 'string' ? KEY_CATALOG[e] : e && e.label && typeof e.text === 'string'));
    }
  } catch { /* use the default row */ }
  return [...DEFAULT_BAR];
}

function saveBar() {
  store.set('keybar', JSON.stringify(bar));
  renderKeys();
}

const entryLabel = (e) => (typeof e === 'string' ? KEY_CATALOG[e].label : e.label);

function svgIcon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

function renderKeys() {
  const buttons = bar.map((e, i) => {
    const b = el('button');
    b.type = 'button';
    b.dataset.i = i;
    if (typeof e === 'string') {
      b.dataset.id = e;
      const def = KEY_CATALOG[e];
      if (def.icon) { b.append(svgIcon(def.icon)); b.setAttribute('aria-label', def.label); }
      else b.textContent = def.label;
      if (def.aria) b.setAttribute('aria-label', def.aria);
    } else {
      b.textContent = e.label;
      b.classList.add('custom');
    }
    return b;
  });
  const edit = el('button', 'edit');
  edit.type = 'button';
  edit.dataset.edit = '1';
  edit.setAttribute('aria-label', '키 줄 고치기');
  edit.append(svgIcon('edit'));
  // In live mode the input row is hidden, so a blue Enter stays at the
  // right end of the row, where the send button was.
  const pin = el('button', 'pin', 'Enter');
  pin.type = 'button';
  pin.dataset.pin = '1';
  ui.keys.replaceChildren(...buttons, edit, pin);
  syncPressed();
}

/** Shows which sticky keys are on: an armed Ctrl or Alt. */
function syncPressed() {
  const on = { ctrl: armed === 'ctrl', alt: armed === 'alt' };
  for (const b of ui.keys.querySelectorAll('[data-id]')) {
    if (b.dataset.id in on) b.setAttribute('aria-pressed', String(on[b.dataset.id]));
  }
}

/** Types a text: one line as keys, several lines as one paste. */
function typeText(text) {
  if (text.includes('\n')) sendPaste(text);
  else for (const ch of text) sendKey(Keys.text(ch));
}

function runEntry(e) {
  if (typeof e !== 'string') {
    flushLive();
    typeText(e.text);
    if (e.enter) sendKey(Keys.enter());
    if (live) resetLive(); // the field no longer matches the line
    setArmed(null);
    return;
  }
  if (e === 'ctrl' || e === 'alt') {
    setArmed(armed === e ? null : e);
    if (armed) ui.input.focus();
    return;
  }
  if (e === 'file') return; // opened from the click event, see below
  flushLive();
  if (live && e === 'backspace' && liveSent) {
    // Take the character out of the field too, so the field still matches
    // what the terminal has.
    liveSent = [...liveSent].slice(0, -1).join('');
    ui.input.value = liveSent;
    lastValue = liveSent;
    showPreedit();
  } else if (live) {
    // Other keys (Tab, arrows, Ctrl C) change the line in ways the field
    // cannot follow. Start the field over, so later typing adds at the cursor.
    resetLive();
  }
  sendKey(KEY_CATALOG[e].make());
  setArmed(null);
}

// A key acts when the finger lifts, so sliding the row sideways to see
// more keys does not press them. Keys such as 지우기 and the arrows repeat
// while you hold them.
const REPEAT_DELAY = 380;
const REPEAT_EVERY = 55;
const PRESS_SLOP = 10;

function pressable(container, press, repeats) {
  let p = null;
  const cancel = () => {
    if (!p) return;
    clearTimeout(p.timer);
    p.button.classList.remove('down');
    p = null;
  };
  container.addEventListener('pointerdown', (e) => {
    const button = e.target.closest('button');
    if (!button || p) return;
    e.preventDefault(); // keeps focus (and the keyboard) on the text field
    p = { button, id: e.pointerId, x: e.clientX, y: e.clientY, fired: false, timer: 0 };
    button.classList.add('down');
    if (repeats(button)) {
      const again = () => {
        if (!p) return;
        p.fired = true;
        press(button);
        p.timer = setTimeout(again, REPEAT_EVERY);
      };
      p.timer = setTimeout(again, REPEAT_DELAY);
    }
  });
  container.addEventListener('pointermove', (e) => {
    if (p && e.pointerId === p.id && Math.hypot(e.clientX - p.x, e.clientY - p.y) > PRESS_SLOP) cancel();
  });
  container.addEventListener('pointercancel', cancel); // the browser took the touch to scroll
  container.addEventListener('pointerup', (e) => {
    if (!p || e.pointerId !== p.id) return;
    const { button, fired } = p;
    cancel();
    if (!fired) { press(button); tick(); }
  });
}

// iOS opens the file picker only from a real click event, not from
// pointer events. So the 파일 key works on click.
ui.keys.addEventListener('click', (e) => {
  if (e.target.closest('button')?.dataset.id === 'file') fileInput.click();
});

const REPEATS = new Set(['backspace', 'delete', 'up', 'down', 'left', 'right', 'pgup', 'pgdn']);

pressable(ui.keys, (button) => {
  if (button.dataset.pin) { runEntry('enter'); return; }
  if (button.dataset.edit) {
    drawerTab = 'keys';
    store.set('drawerTab', drawerTab);
    setDrawer(true);
    return;
  }
  const entry = bar[Number(button.dataset.i)];
  if (entry !== undefined) runEntry(entry);
}, (button) => REPEATS.has(button.dataset.id));

// ---- Key bar editor (drawer tab 키) ----------------------------------------

let keySel = -1; // the entry picked in the editor

function renderKeyEditor() {
  const box = el('div', 'settings keyedit');
  const heading = (text) => box.append(el('h3', 'settings-head', text));
  const hint = (text) => box.append(el('p', 'hint', text));
  const button = (cls, text, onClick, disabled = false) => {
    const b = el('button', cls, text);
    b.type = 'button';
    b.disabled = disabled;
    b.addEventListener('click', onClick);
    return b;
  };
  if (keySel >= bar.length) keySel = -1;

  heading('지금 키 줄');
  hint('키를 눌러 고른 뒤 옮기거나 빼요.');
  const row = el('div', 'kchips');
  bar.forEach((e, i) => {
    const cls = `kchip${i === keySel ? ' sel' : ''}${typeof e === 'string' ? '' : ' custom'}`;
    row.append(button(cls, entryLabel(e), () => { keySel = keySel === i ? -1 : i; renderDrawer(); }));
  });
  if (!bar.length) row.append(el('p', 'empty', '키가 없어요. 아래에서 더하세요.'));
  box.append(row);

  const move = (d) => {
    const j = keySel + d;
    if (keySel < 0 || j < 0 || j >= bar.length) return;
    [bar[keySel], bar[j]] = [bar[j], bar[keySel]];
    keySel = j;
    saveBar();
    renderDrawer();
  };
  const tools = el('div', 'ktools');
  const none = keySel < 0;
  tools.append(
    button('step', '앞으로', () => move(-1), none || keySel === 0),
    button('step', '뒤로', () => move(1), none || keySel === bar.length - 1),
    button('step', '빼기', () => { bar.splice(keySel, 1); keySel = -1; saveBar(); renderDrawer(); }, none),
  );
  box.append(tools);

  heading('키 더하기');
  hint('누르면 키 줄 끝에 더해요. 파란 키는 이미 줄에 있어요. 다시 누르면 빠져요.');
  for (const group of GROUPS) {
    box.append(el('p', 'kgroup', group));
    const chips = el('div', 'kchips');
    for (const [id, def] of Object.entries(KEY_CATALOG)) {
      if (def.group !== group) continue;
      const at = bar.indexOf(id);
      chips.append(button(`kchip${at >= 0 ? ' on' : ''}`, def.label, () => {
        if (at >= 0) bar.splice(at, 1);
        else bar.push(id);
        keySel = -1;
        saveBar();
        renderDrawer();
      }));
    }
    box.append(chips);
  }

  heading('내 버튼 만들기');
  hint('자주 치는 명령이나 글을 버튼 하나로 보내요. 여러 줄이면 한 번에 붙여 넣어요.');
  const name = el('input', 'kfield');
  name.placeholder = '버튼 이름. 예: 깃 상태';
  name.maxLength = 16;
  const text = el('textarea', 'kfield');
  text.rows = 2;
  text.placeholder = '보낼 글. 예: git status';
  for (const f of [name, text]) {
    f.autocapitalize = 'off';
    f.autocomplete = 'off';
    f.spellcheck = false;
    f.setAttribute('autocorrect', 'off');
  }
  let enter = true;
  const enterRow = toggle('끝에 Enter 누르기', enter, (on) => { enter = on; });
  const add = button('step wide', '키 줄에 더하기', () => {
    const t = text.value;
    const label = name.value.trim() || t.trim().split('\n')[0].slice(0, 12);
    if (!t.trim()) { text.focus(); return; }
    bar.push({ label, text: t, enter });
    keySel = bar.length - 1;
    saveBar();
    renderDrawer();
  });
  box.append(name, text, enterRow, add);

  box.append(button('step wide', '처음 키 줄로', () => { bar = [...DEFAULT_BAR]; keySel = -1; saveBar(); renderDrawer(); }));
  return box;
}

// ---- File upload -------------------------------------------------------
//
// Picked files go to the Mac through the gateway. Their saved paths are
// added to the field, so they can be handed to an agent.

const fileInput = document.getElementById('file');
const shellQuote = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);

fileInput.addEventListener('change', async () => {
  const files = [...fileInput.files];
  fileInput.value = '';
  if (!files.length) return;
  const paths = [];
  for (const [i, f] of files.entries()) {
    setStatus(`파일 올리는 중 ${i + 1}/${files.length}`);
    try {
      const res = await fetch(`api/upload?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f });
      if (!res.ok) throw new Error(`${res.status}`);
      paths.push((await res.json()).path);
    } catch (e) {
      setStatus(`${f.name} 파일을 올리지 못했어요 (${e.message})`, true);
    }
  }
  if (!paths.length) return;
  const insert = paths.map(shellQuote).join(' ');
  setStatus(`파일 ${paths.length}개를 올렸어요`);
  if (live && !onDesk) {
    // In live mode the field is hidden: type the paths on the terminal line.
    flushLive();
    typeText(`${insert} `);
    resetLive();
    ui.input.focus();
    return;
  }
  const { selectionStart: a, selectionEnd: b, value } = ui.input;
  const before = value.slice(0, a);
  const sep = before && !/\s$/.test(before) ? ' ' : '';
  ui.input.value = `${before}${sep}${insert} ${value.slice(b)}`;
  lastValue = ui.input.value;
  autosize();
  ui.input.focus();
});

// ---- Touch: scroll, joystick, tap --------------------------------------
//
// The page handles every touch on the terminal itself (touch-action: none):
// - Slide right away: scroll. In the normal screen this scrolls the
//   scrollback; in a full-screen program (alternate screen) it sends mouse
//   wheel events, so the program scrolls.
// - Hold, then slide: joystick. Arrow keys repeat toward the slide, faster
//   the farther the finger goes.
// - Quick tap: open the keyboard.

const MOVE_SLOP = 10;
const DEAD_ZONE = 16;
const knob = document.getElementById('joystick');
const thumb = knob.querySelector('.thumb');
let touch = null; // { x, y, lastX, lastY, mode: 'wait'|'scroll'|'joy', timer, acc, dir, dist, repeat }

// iOS Safari has no vibration API. Since iOS 18, toggling a switch checkbox
// plays a light haptic, so a hidden one gives a tick. Elsewhere this does nothing.
const hapticLabel = document.getElementById('haptic');
function tick() {
  if (!prefs.haptics) return;
  try { hapticLabel.click(); } catch { /* no haptics */ }
  if (navigator.vibrate) navigator.vibrate(8);
}

function cellHeight() {
  return cellSize().h || 16;
}

function scrollBy(lines) {
  if (!lines) return;
  const alt = term.buffer.active.type === 'alternate';
  if (term.modes.mouseTrackingMode !== 'none') {
    // The program asked for the mouse: send wheel events. Rex turns them into mouse reports.
    if (!current.blockId) return;
    control.call('block.event', {
      session_id: current.sessionId, block_id: current.blockId,
      event: {
        type: 'wheel',
        payload: { x: Math.floor(term.cols / 2), y: Math.floor(term.rows / 2), delta_x: 0, delta_y: lines, delta_mode: 'line', mods: '' },
      },
    }).catch(() => {});
  } else if (alt) {
    // A full-screen program without the mouse, such as less: arrow keys scroll it.
    const key = lines < 0 ? Keys.up : Keys.down;
    for (let i = 0; i < Math.abs(lines); i++) sendKey(key());
  } else {
    term.scrollLines(lines);
  }
}

function joyStart() {
  touch.mode = 'joy';
  knob.style.left = `${touch.x}px`;
  knob.style.top = `${touch.y}px`;
  knob.className = '';
  knob.hidden = false;
  void knob.offsetWidth; // start from the small state so the grow animation runs
  knob.className = 'on';
  thumb.style.transform = 'translate(-50%, -50%)';
  tick();
  joyRepeat();
}

function joyRepeat() {
  if (touch?.mode !== 'joy') return;
  if (touch.dir) {
    sendKey(Keys[touch.dir]());
    tick();
    // Restart the pulse animation for each key.
    knob.classList.remove('pulse');
    void knob.offsetWidth;
    knob.classList.add('pulse');
  }
  // Speed 3 is the default; each step up or down changes the pace by about 40%.
  const scale = 1.4 ** (3 - prefs.joySpeed);
  const delay = (touch.dist > 110 ? 50 : touch.dist > 60 ? 100 : 180) * scale;
  touch.repeat = setTimeout(joyRepeat, delay);
}

function touchEnd() {
  if (!touch) return null;
  clearTimeout(touch.timer);
  clearTimeout(touch.repeat);
  const mode = touch.mode;
  touch = null;
  if (mode === 'joy') {
    knob.className = 'off';
    setTimeout(() => { if (!touch) knob.hidden = true; }, 160);
  }
  return mode;
}

ui.screen.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'touch') return;
  touchEnd();
  touch = { x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY, mode: 'wait', acc: 0, dir: null, dist: 0 };
  touch.timer = setTimeout(() => { if (touch?.mode === 'wait') joyStart(); }, prefs.holdMs);
});

ui.screen.addEventListener('pointermove', (e) => {
  if (!touch || e.pointerType !== 'touch') return;
  const dx = e.clientX - touch.x;
  const dy = e.clientY - touch.y;

  if (touch.mode === 'wait' && Math.hypot(dx, dy) > MOVE_SLOP) {
    clearTimeout(touch.timer);
    touch.mode = 'scroll';
  }

  if (touch.mode === 'scroll') {
    // Finger down shows earlier lines, so the scroll amount is negative.
    touch.acc += -(e.clientY - touch.lastY) * prefs.scrollSpeed;
    const h = cellHeight();
    const lines = Math.trunc(touch.acc / h);
    if (lines) { scrollBy(lines); touch.acc -= lines * h; }
    ui.screen.scrollLeft -= e.clientX - touch.lastX; // sideways pan for wide terminals
  } else if (touch.mode === 'joy') {
    const dist = Math.hypot(dx, dy);
    touch.dist = dist;
    const dir = dist < DEAD_ZONE ? null
      : Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
    if (dir !== touch.dir) {
      touch.dir = dir;
      knob.dataset.dir = dir || '';
    }
    const k = Math.min(1, 40 / (dist || 1));
    thumb.style.transform = `translate(-50%, -50%) translate(${dx * k}px, ${dy * k}px)`;
  }
  touch.lastX = e.clientX;
  touch.lastY = e.clientY;
});

let suppressClick = false;
for (const type of ['pointerup', 'pointercancel']) {
  ui.screen.addEventListener(type, (e) => {
    if (e.pointerType !== 'touch') return;
    const mode = touchEnd();
    if (mode === 'scroll' || mode === 'joy') suppressClick = true;
  });
}

// ---- Links in the terminal -------------------------------------------------
//
// A tap on a web address opens it in a new tab. The address may run over
// several rows when the terminal wrapped it.

const URL_RE = /\bhttps?:\/\/[^\s"'<>`]+/g;

/** Returns the web address at a point on the page, or null. */
function linkAt(clientX, clientY) {
  const screenEl = ui.term.querySelector('.xterm-screen');
  if (!screenEl) return null;
  const r = screenEl.getBoundingClientRect();
  if (clientX < r.left || clientX >= r.right || clientY < r.top || clientY >= r.bottom) return null;
  const col = Math.floor((clientX - r.left) / (r.width / term.cols));
  const b = term.buffer.active;
  const y = b.viewportY + Math.floor((clientY - r.top) / (r.height / term.rows));
  // A row joins the next when the terminal wrapped it. The screen the page
  // gets on connect has lost that mark, so a full row counts as wrapped too.
  const full = (row) => {
    const cell = b.getLine(row)?.getCell(term.cols - 1);
    return !!cell && (cell.getChars() || ' ') !== ' ';
  };
  const joins = (row) => b.getLine(row + 1)?.isWrapped || full(row);
  let first = y;
  while (first > 0 && joins(first - 1)) first--;
  let last = y;
  while (last < b.length - 1 && joins(last)) last++;
  // Join the rows, and note where the tapped cell lands in the text.
  // A wide character (such as Korean) takes two cells but one place.
  let text = '';
  let at = -1;
  for (let row = first; row <= last; row++) {
    const line = b.getLine(row);
    for (let x = 0; x < term.cols; x++) {
      const cell = line?.getCell(x);
      if (!cell || cell.getWidth() === 0) { if (row === y && x === col) at = text.length - 1; continue; }
      if (row === y && x === col) at = text.length;
      text += cell.getChars() || ' ';
    }
  }
  if (at < 0) return null;
  for (const m of text.matchAll(URL_RE)) {
    const url = m[0].replace(/[.,;:!?)\]}]+$/, ''); // a sentence may end right after it
    if (at >= m.index && at < m.index + url.length) return url;
  }
  return null;
}

window.rexweb.linkAt = linkAt; // for debugging from the console

// A tap on the terminal opens the keyboard, unless it ended a scroll or
// joystick move, or it hit a web address.
ui.screen.addEventListener('click', (e) => {
  if (suppressClick) { suppressClick = false; return; }
  const url = linkAt(e.clientX, e.clientY);
  if (url) {
    window.open(url, '_blank', 'noopener');
    return;
  }
  ui.input.focus();
});

// ---- Keyboard and viewport ---------------------------------------------

function fitViewport() {
  const vv = window.visualViewport;
  if (!vv) return;
  document.body.style.setProperty('--vh', `${vv.height}px`);
  window.scrollTo(0, 0);
}
window.visualViewport?.addEventListener('resize', fitViewport);
window.visualViewport?.addEventListener('scroll', fitViewport);
fitViewport();

// ---- Mac screen ----------------------------------------------------------
//
// The header button switches between the terminal and the Mac's screen.
// On the screen, typing is always live and goes to the Mac as text.

const deskMain = document.getElementById('desk');
const deskKeys = document.getElementById('desk-keys');
const viewButton = document.getElementById('view');
const desk = createDesk({
  main: deskMain,
  canvas: document.getElementById('desk-canvas'),
  note: document.getElementById('desk-note'),
  prefs,
  onLink: (state) => setLink('desk', state),
});
const deskMods = new Set();

function clearDeskMods() {
  deskMods.clear();
  for (const b of deskKeys.querySelectorAll('[data-mod]')) b.setAttribute('aria-pressed', 'false');
}

function setView(toDesk) {
  flushLive();
  resetLive();
  onDesk = toDesk;
  store.set('view', toDesk ? 'desk' : 'term');
  ui.screen.hidden = toDesk;
  ui.keys.hidden = toDesk;
  deskMain.hidden = !toDesk;
  deskKeys.hidden = !toDesk;
  viewButton.textContent = toDesk ? '터미널' : 'Mac 화면';
  viewButton.setAttribute('aria-label', toDesk ? '터미널로 돌아가기' : 'Mac 화면 보기');
  ui.input.placeholder = toDesk ? '치는 글자가 바로 Mac으로 가요'
    : live ? '치는 대로 바로 보내요' : '여기에 입력하고 보내기를 누르세요';
  ui.send.textContent = toDesk || live ? 'Enter' : '보내기';
  if (toDesk) desk.open();
  else desk.close();
  showStatus();
  updateDirect();
}

viewButton.addEventListener('click', () => setView(!onDesk));

pressable(deskKeys, (button) => {
  if (button.dataset.mod) {
    const m = button.dataset.mod;
    if (deskMods.has(m)) deskMods.delete(m);
    else deskMods.add(m);
    button.setAttribute('aria-pressed', String(deskMods.has(m)));
    ui.input.focus();
    return;
  }
  if (button.dataset.zoom) {
    if (button.dataset.zoom === 'in') desk.zoomIn();
    else desk.zoomOut();
    return;
  }
  flushLive();
  desk.key(button.dataset.k, [...deskMods]);
  clearDeskMods();
  if (button.dataset.k === 'return') resetLive();
}, (button) => ['backspace', 'up', 'down', 'left', 'right'].includes(button.dataset.k));

renderKeys();
setLive(live);
// The page always opens on the terminal. The Mac screen connects only when
// the user opens it.
connect();
