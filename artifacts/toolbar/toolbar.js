/*
 * Artifact toolbar.
 * The content origin adds this script to published HTML pages.
 * Contract: docs/CONTRACT.md section 7 and the message types at the end of shared/src/index.ts.
 * Plain browser JavaScript. No build step, no dependencies, no globals.
 */
(function () {
  'use strict';

  var TOOLBAR_SOURCE = 'artifact-toolbar';
  var PANEL_SOURCE = 'artifact-panel';
  var NARROW_QUERY = '(max-width: 767.98px)';
  var HINT_KEY = 'artifact-toolbar:locate';
  var PIN_R = 15;
  var FORM_ATTR = 'data-artifact-form';
  var FORM_STATE_ATTR = 'data-artifact-state';
  var FORM_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
  var FORM_TIMEOUT_MS = 15000;
  var errorCount = 0;

  function report(err) {
    errorCount += 1;
    if (errorCount > 10) return;
    try {
      if (window.console && console.warn) console.warn('[artifact-toolbar]', err);
    } catch (e) { /* ignore */ }
  }

  function safe(fn) {
    return function () {
      try {
        return fn.apply(this, arguments);
      } catch (err) {
        report(err);
      }
    };
  }

  var CSS_TEXT = [
    '.root{all:initial;font:500 14px/1.4 -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Pretendard","Noto Sans KR","Segoe UI",Roboto,sans-serif;',
    'color:#fff;direction:ltr;text-align:left;-webkit-text-size-adjust:100%;text-size-adjust:100%;',
    '-webkit-tap-highlight-color:transparent;-webkit-user-select:none;user-select:none;pointer-events:none;--sheet:0px}',
    '.root *,.root *::before,.root *::after{box-sizing:border-box}',
    '[hidden]{display:none!important}',
    'button{font:inherit;color:inherit;margin:0;padding:0;border:0;background:none;cursor:pointer;-webkit-appearance:none;appearance:none;touch-action:manipulation}',
    'a{color:inherit;text-decoration:none;cursor:pointer}',
    ':focus{outline:none}',
    ':focus-visible{outline:2px solid #ffd43b;outline-offset:2px}',

    /* Pins. The doc layer scrolls with the document. The fixed layer holds pins of fixed elements. */
    '.pins{position:absolute;top:0;left:0;width:0;height:0;z-index:1}',
    '.pins.fixed{position:fixed}',
    '.spacer{position:absolute;top:0;left:0;width:1px;height:0;visibility:hidden}',
    '.pin{position:absolute;top:0;left:0;min-width:30px;height:30px;padding:0 7px;border-radius:15px;',
    'background:#ffd43b;color:#111;border:2px solid #111;',
    'box-shadow:0 0 0 1.5px rgba(255,255,255,.95),0 2px 8px rgba(0,0,0,.35);',
    'font-size:13px;font-weight:700;line-height:1;font-variant-numeric:tabular-nums;white-space:nowrap;',
    'display:flex;align-items:center;justify-content:center;pointer-events:auto}',
    '.pin.old{background:#fff;color:#333;border-style:dashed}',
    '.pin.resolved{background:#d4d4d8;color:#52525b;border-color:#71717a}',
    '.pin.sel{box-shadow:0 0 0 2px #fff,0 0 0 5px #111,0 3px 12px rgba(0,0,0,.45)}',
    '.pin.draft{background:#111;color:#ffd43b;border-color:#ffd43b;font-size:19px;animation:at-draft 1.5s ease-in-out infinite}',
    '.pin.pulse{animation:at-pulse .7s ease-out 2}',
    '@keyframes at-pulse{0%{box-shadow:0 0 0 2px #fff,0 0 0 3px rgba(255,212,59,.95)}100%{box-shadow:0 0 0 2px #fff,0 0 0 26px rgba(255,212,59,0)}}',
    '@keyframes at-draft{0%,100%{box-shadow:0 0 0 1.5px rgba(255,255,255,.95),0 0 0 3px rgba(255,212,59,.55)}50%{box-shadow:0 0 0 1.5px rgba(255,255,255,.95),0 0 0 9px rgba(255,212,59,0)}}',

    /* Comment mode */
    '.overlay{position:fixed;top:0;left:0;right:0;bottom:0;z-index:0;pointer-events:none}',
    '@media (hover:hover) and (pointer:fine){.overlay{pointer-events:auto;cursor:crosshair}}',
    '.hl{position:fixed;top:0;left:0;width:0;height:0;z-index:2;border-radius:3px;',
    'box-shadow:0 0 0 2px #111,0 0 0 4px #ffd43b;background:rgba(255,212,59,.14)}',
    '.banner{position:fixed;z-index:6;top:calc(12px + env(safe-area-inset-top,0px));left:50%;transform:translateX(-50%);',
    'display:flex;align-items:center;gap:10px;max-width:calc(100vw - 24px);padding:6px 6px 6px 16px;border-radius:999px;',
    'background:#1d1e22;border:1px solid rgba(255,255,255,.24);box-shadow:0 4px 16px rgba(0,0,0,.35);',
    'white-space:nowrap}',
    '.banner button{min-height:34px;padding:0 13px;border-radius:999px;background:rgba(255,255,255,.16);font-weight:600;pointer-events:auto}',
    '.banner button:active{background:rgba(255,255,255,.28)}',

    /* Panel: bottom sheet on narrow screens, right side panel on wide screens */
    '.panel{position:fixed;z-index:4;left:0;right:0;bottom:0;height:60vh;height:60dvh;background:#fff;',
    'border-radius:16px 16px 0 0;border-top:1px solid rgba(127,127,127,.35);box-shadow:0 -6px 30px rgba(0,0,0,.28);overflow:hidden;',
    'padding-bottom:env(safe-area-inset-bottom,0px);',
    'transform:translateY(calc(100% + 40px));visibility:hidden;pointer-events:none;',
    'transition:transform .26s cubic-bezier(.2,.8,.2,1),visibility 0s linear .26s}',
    '.root.open .panel{transform:none;visibility:visible;pointer-events:auto;transition:transform .26s cubic-bezier(.2,.8,.2,1)}',
    '.panel iframe{display:block;width:100%;height:100%;border:0}',
    '@media (min-width:768px){.panel{left:auto;top:0;height:auto;width:380px;max-width:100vw;border-radius:0;',
    'border-top:0;border-left:1px solid rgba(127,127,127,.35);box-shadow:-6px 0 30px rgba(0,0,0,.22);padding-bottom:0;',
    'transform:translateX(calc(100% + 40px))}}',
    '@media (prefers-color-scheme:dark){.panel{background:#17181b}}',

    /* Button and menu */
    '.dock{position:fixed;z-index:5;right:calc(14px + env(safe-area-inset-right,0px));bottom:calc(14px + env(safe-area-inset-bottom,0px));',
    'transition:bottom .26s cubic-bezier(.2,.8,.2,1),right .26s cubic-bezier(.2,.8,.2,1)}',
    '@media (max-width:767.98px){.root.open .dock{bottom:calc(var(--sheet) + 12px)}}',
    '@media (min-width:768px){.root.open .dock{right:calc(min(380px,100vw) + 14px)}}',
    '.root.kb .dock{display:none}',
    '.fab{position:relative;width:44px;height:44px;border-radius:50%;background:#1d1e22;color:#fff;',
    'border:1px solid rgba(255,255,255,.26);box-shadow:0 3px 12px rgba(0,0,0,.35);',
    'display:flex;align-items:center;justify-content:center;pointer-events:auto}',
    '.fab:active{transform:scale(.94)}',
    '.fab svg{display:block;width:22px;height:22px}',
    '.root.mode .fab{background:#ffd43b;color:#111;border-color:#111}',
    '.badge{position:absolute;top:-5px;right:-5px;min-width:20px;height:20px;padding:0 5px;border-radius:10px;',
    'background:#ffd43b;color:#111;border:1.5px solid #1d1e22;font-size:11px;font-weight:700;line-height:17px;text-align:center}',
    '.menu{position:absolute;right:0;bottom:54px;width:236px;max-width:calc(100vw - 28px);padding:6px;border-radius:14px;',
    'background:#1d1e22;border:1px solid rgba(255,255,255,.22);box-shadow:0 8px 28px rgba(0,0,0,.42);pointer-events:auto}',
    '.head{padding:6px 10px 8px}',
    '.title{font-size:14px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.sub{font-size:12px;color:rgba(255,255,255,.64)}',
    '.newer{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 0 4px;padding:8px 10px;border-radius:9px;',
    'background:rgba(255,212,59,.16);font-size:13px}',
    '.newer a{color:#ffd43b;font-weight:700;text-decoration:underline;white-space:nowrap}',
    '.sep{height:1px;margin:0 6px 4px;background:rgba(255,255,255,.14)}',
    '.item{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;min-height:42px;padding:0 10px;',
    'border-radius:9px;font-size:15px;font-weight:500;text-align:left}',
    '@media (hover:hover){.item:hover{background:rgba(255,255,255,.1)}}',
    '.item:active{background:rgba(255,255,255,.18)}',
    '.count{min-width:22px;height:22px;padding:0 7px;border-radius:11px;background:rgba(255,255,255,.16);',
    'font-size:12px;font-weight:700;line-height:22px;text-align:center}',

    /* Form notice */
    '.toast{position:fixed;z-index:7;top:calc(12px + env(safe-area-inset-top,0px));left:50%;transform:translateX(-50%);',
    'max-width:calc(100vw - 24px);padding:10px 16px;border-radius:999px;background:#1d1e22;',
    'border:1px solid rgba(255,255,255,.24);box-shadow:0 4px 16px rgba(0,0,0,.35);font-size:14px;font-weight:600;text-align:center}',
    '.toast.bad{background:#7f1d1d;border-color:#fca5a5}',

    '@media (prefers-reduced-motion:reduce){.root *{transition:none!important;animation:none!important}}',
    '@media print{.root{display:none!important}}'
  ].join('');

  function init() {
    // ---------- Settings ----------
    var script = document.currentScript;
    if (!script || !script.dataset) return;
    var framed = true;
    try {
      framed = window.top !== window.self;
    } catch (e) { /* keep true */ }
    if (framed) return;

    var ds = script.dataset;
    if (!ds.appOrigin || !ds.artifactId || !ds.version || ds.path == null) return;
    var appOrigin;
    try {
      var parsed = new URL(ds.appOrigin);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
      appOrigin = parsed.origin;
    } catch (e) {
      return;
    }
    var artifactId = ds.artifactId;
    var version = parseInt(ds.version, 10);
    if (!isFinite(version)) return;
    var latestVersion = parseInt(ds.latestVersion, 10);
    if (!isFinite(latestVersion)) latestVersion = version;
    var pagePath = normPath(ds.path);
    var pageTitle = ds.title || '';

    var docEl = document.documentElement;
    if (!docEl || !docEl.attachShadow) return;
    if (docEl.querySelector('[data-artifact-toolbar]')) return;

    // ---------- State ----------
    var ready = false;
    var readyCount = 0;
    var queue = [];
    var gotThreads = false;
    var pins = [];
    var otherPages = {};
    var items = {};
    var active = [];
    var draft = null;
    var selectedId = null;
    var pendingLocate = null;
    var openCount = 0;
    var mode = false;
    var menuOpen = false;
    var panelOpen = false;
    var hoverPt = null;
    var lastRaw = null;
    var lastPicked = null;
    var rafId = 0;
    var activeUntil = 0;
    var idleTick = 0;
    var kicked = false;
    var loopErrors = 0;
    var watching = false;
    var observer = null;
    var domDirty = true;
    var metaDirtyAt = 0;
    var honest = null;
    var realHeight = 0;
    var spacerAt = 0;
    var formSeq = 0;
    var formPending = {};
    var formsRestored = false;
    var toastTimer = 0;

    // ---------- DOM ----------
    function h(tag, attrs, kids) {
      var node = document.createElement(tag);
      var key;
      if (attrs) {
        for (key in attrs) {
          if (!Object.prototype.hasOwnProperty.call(attrs, key)) continue;
          if (key === 'text') node.textContent = attrs[key];
          else node.setAttribute(key, attrs[key]);
        }
      }
      if (kids) {
        for (var i = 0; i < kids.length; i++) if (kids[i]) node.appendChild(kids[i]);
      }
      return node;
    }

    function icon(d) {
      var NS = 'http://www.w3.org/2000/svg';
      var s = document.createElementNS(NS, 'svg');
      s.setAttribute('viewBox', '0 0 24 24');
      s.setAttribute('fill', 'none');
      s.setAttribute('stroke', 'currentColor');
      s.setAttribute('stroke-width', '2');
      s.setAttribute('stroke-linecap', 'round');
      s.setAttribute('stroke-linejoin', 'round');
      s.setAttribute('aria-hidden', 'true');
      var p = document.createElementNS(NS, 'path');
      p.setAttribute('d', d);
      s.appendChild(p);
      return s;
    }

    var host = document.createElement('div');
    host.setAttribute('data-artifact-toolbar', '');
    // The host is absolute at the document origin and takes no space. It is not fixed, so the pins of
    // normal content can sit in document coordinates and scroll with the page with no frame of lag.
    // The button, the menu, the banner, and the panel are fixed children.
    // Page rules can still match the host, so the properties that matter are set inline as important.
    // A transform, filter, or containment on the host would break the fixed children.
    var hostStyle = [
      ['position', 'absolute'], ['top', '0'], ['left', '0'], ['right', 'auto'], ['bottom', 'auto'],
      ['width', '0'], ['height', '0'], ['min-width', '0'], ['min-height', '0'],
      ['margin', '0'], ['padding', '0'], ['border', '0'], ['overflow', 'visible'], ['display', 'block'],
      ['float', 'none'], ['z-index', '2147483647'], ['pointer-events', 'none'], ['visibility', 'visible'],
      ['opacity', '1'], ['transform', 'none'], ['filter', 'none'], ['backdrop-filter', 'none'], ['perspective', 'none'],
      ['contain', 'none'], ['will-change', 'auto'], ['clip-path', 'none'], ['mask', 'none'],
      ['transition', 'none'], ['animation', 'none'], ['background', 'none'], ['box-shadow', 'none'], ['zoom', '1']
    ];
    for (var hi = 0; hi < hostStyle.length; hi++) host.style.setProperty(hostStyle[hi][0], hostStyle[hi][1], 'important');

    var shadow = host.attachShadow({ mode: 'open' });
    var styled = false;
    try {
      if ('adoptedStyleSheets' in shadow && typeof CSSStyleSheet === 'function') {
        var sheet = new CSSStyleSheet();
        sheet.replaceSync(CSS_TEXT);
        shadow.adoptedStyleSheets = [sheet];
        styled = true;
      }
    } catch (e) { /* fall back to a style element */ }
    if (!styled) shadow.appendChild(h('style', { text: CSS_TEXT }));

    var docLayer = h('div', { 'class': 'pins' });
    var fixedLayer = h('div', { 'class': 'pins fixed' });
    var overlay = h('div', { 'class': 'overlay', hidden: '' });
    var hl = h('div', { 'class': 'hl', hidden: '' });
    // Scroll room below the page while the sheet is open. It does not change the page layout.
    var spacer = h('div', { 'class': 'spacer', hidden: '' });

    var cancelBtn = h('button', { type: 'button', text: '취소' });
    var banner = h('div', { 'class': 'banner', role: 'status', hidden: '' }, [
      h('span', { text: '댓글을 남길 곳을 눌러요' }),
      cancelBtn
    ]);

    var panelUrl = appOrigin + '/embed/comments?artifact=' + encodeURIComponent(artifactId) +
      '&version=' + encodeURIComponent(String(version)) + '&path=' + encodeURIComponent(pagePath);
    var iframe = h('iframe', { src: panelUrl, title: '댓글', allow: 'clipboard-write' });
    var panel = h('div', { 'class': 'panel' }, [iframe]);

    var badge = h('span', { 'class': 'badge', hidden: '' });
    var fab = h('button', { 'class': 'fab', type: 'button', 'aria-label': '도구 막대 열기', 'aria-expanded': 'false' }, [
      icon('M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-6.5L8 20.5V17H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z'),
      badge
    ]);

    var feedItem = h('a', { 'class': 'item', href: appOrigin + '/', text: '아티팩트 목록으로' });
    var modeItem = h('button', { 'class': 'item', type: 'button', text: '댓글 남기기' });
    var listLabel = h('span', { text: '댓글 보기' });
    var listCount = h('span', { 'class': 'count', hidden: '' });
    var listItem = h('button', { 'class': 'item', type: 'button' }, [listLabel, listCount]);
    var newer = null;
    if (version < latestVersion) {
      newer = h('div', { 'class': 'newer' }, [
        h('span', { text: '새 버전이 있어요' }),
        h('a', { href: appOrigin + '/a/' + encodeURIComponent(artifactId), text: '버전 ' + latestVersion + ' 열기' })
      ]);
    }
    var menu = h('div', { 'class': 'menu', hidden: '' }, [
      h('div', { 'class': 'head' }, [
        pageTitle ? h('div', { 'class': 'title', text: pageTitle }) : null,
        h('div', { 'class': 'sub', text: '버전 ' + version })
      ]),
      newer,
      h('div', { 'class': 'sep' }),
      feedItem,
      modeItem,
      listItem
    ]);
    var dock = h('div', { 'class': 'dock' }, [menu, fab]);

    var toast = h('div', { 'class': 'toast', role: 'status', hidden: '' });

    var root = h('div', { 'class': 'root' }, [overlay, spacer, docLayer, fixedLayer, hl, panel, dock, banner, toast]);
    shadow.appendChild(root);

    // ---------- Small helpers ----------
    function normPath(p) {
      return String(p == null ? '' : p).replace(/^(\.?\/)+/, '');
    }

    function clamp(v, lo, hi) {
      return Math.max(lo, Math.min(v, hi));
    }

    /** Height of the layout viewport. */
    function viewHeight() {
      return Math.min(docEl.clientHeight || window.innerHeight, window.innerHeight);
    }

    function isNarrow() {
      try {
        return window.matchMedia(NARROW_QUERY).matches;
      } catch (e) {
        return window.innerWidth < 768;
      }
    }

    function reducedMotion() {
      try {
        return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      } catch (e) {
        return false;
      }
    }

    function esc(s) {
      if (window.CSS && CSS.escape) return CSS.escape(s);
      return String(s).replace(/[^a-zA-Z0-9_\u00a0-\uffff-]/g, '\\$&');
    }

    function style(el) {
      return window.getComputedStyle(el);
    }

    function isOwn(el) {
      return el === host;
    }

    /** True when the event started on the toolbar UI. The comment mode overlay counts as the page. */
    function ownTarget(e) {
      var path = e.composedPath ? e.composedPath() : null;
      if (path && path.length) {
        if (path[0] === overlay) return false;
        for (var i = 0; i < path.length; i++) if (path[i] === host) return true;
        return false;
      }
      return e.target === host;
    }

    // ---------- Element under a point ----------
    function rawElementAt(x, y) {
      var list;
      if (document.elementsFromPoint) list = document.elementsFromPoint(x, y);
      else list = [document.elementFromPoint(x, y)];
      for (var i = 0; i < list.length; i++) {
        if (list[i] && !isOwn(list[i])) return list[i];
      }
      return null;
    }

    function hasText(el) {
      var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      var node;
      var seen = 0;
      while ((node = walker.nextNode()) && seen < 200) {
        seen += 1;
        if (/\S/.test(node.nodeValue)) return true;
      }
      return false;
    }

    var KEEP_TAGS = { a: 1, button: 1, input: 1, textarea: 1, select: 1, label: 1, summary: 1, iframe: 1, audio: 1 };
    var MEDIA_TAGS = { img: 1, svg: 1, picture: 1, canvas: 1, video: 1 };

    function meaningful(el) {
      if (el === document.body || el === docEl) return true;
      var tag = el.localName.toLowerCase();
      if (KEEP_TAGS[tag]) return true;
      var r = el.getBoundingClientRect();
      if (MEDIA_TAGS[tag]) return Math.max(r.width, r.height) >= 32;
      if (hasText(el)) return true;
      // A speck or an inline node without text says nothing. A thin divider is still an element.
      if (r.width < 24 && r.height < 24) return false;
      var display = style(el).display;
      return display !== 'inline' && display !== 'contents';
    }

    /** Deepest element under the point. Climbs from tiny or inline nodes without text. */
    function pick(x, y) {
      var raw = rawElementAt(x, y);
      if (!raw) return document.body || docEl;
      if (raw === lastRaw && lastPicked && lastPicked.isConnected) return lastPicked;
      var el = raw;
      var shape = false;
      if (el.ownerSVGElement) {
        var svgRoot = el.ownerSVGElement;
        while (svgRoot.ownerSVGElement) svgRoot = svgRoot.ownerSVGElement;
        var sr = svgRoot.getBoundingClientRect();
        if (Math.max(sr.width, sr.height) < 64) {
          // An icon. The button or link around it means more.
          el = svgRoot;
        } else {
          // A drawing or a chart. Keep the shape under the point unless it is a speck.
          while (el !== svgRoot && el.parentElement) {
            var er = el.getBoundingClientRect();
            if (er.width >= 6 || er.height >= 6) break;
            el = el.parentElement;
          }
          shape = el !== svgRoot;
        }
      }
      if (!shape) {
        while (el.parentElement && !meaningful(el)) el = el.parentElement;
      }
      lastRaw = raw;
      lastPicked = el;
      return el;
    }

    // ---------- Anchor ----------
    function uniqueId(id) {
      if (!id) return false;
      try {
        return document.querySelectorAll('#' + esc(id)).length === 1;
      } catch (e) {
        return false;
      }
    }

    function nthStep(el) {
      var n = 1;
      var sib = el.previousElementSibling;
      while (sib) {
        if (sib.localName === el.localName && sib.namespaceURI === el.namespaceURI) n += 1;
        sib = sib.previousElementSibling;
      }
      return esc(el.localName) + ':nth-of-type(' + n + ')';
    }

    function pathFrom(el, useIds) {
      var parts = [];
      var cur = el;
      while (cur && cur.nodeType === 1) {
        if (cur === docEl) {
          parts.unshift('html');
          break;
        }
        if (cur === document.body) {
          parts.unshift('body');
          break;
        }
        if (useIds && uniqueId(cur.id)) {
          parts.unshift('#' + esc(cur.id));
          break;
        }
        parts.unshift(nthStep(cur));
        cur = cur.parentElement;
      }
      return parts.join(' > ');
    }

    function selectorFor(el) {
      var sel = pathFrom(el, true);
      try {
        if (document.querySelector(sel) === el) return sel;
      } catch (e) { /* try the plain path */ }
      return pathFrom(el, false);
    }

    function describe(el) {
      var out = el.localName.toLowerCase();
      if (el.id) out += '#' + el.id;
      var cls = (el.getAttribute('class') || '').split(/\s+/);
      for (var i = 0; i < cls.length; i++) {
        if (!cls[i]) continue;
        if (out.length + cls[i].length + 1 > 160) break;
        out += '.' + cls[i];
      }
      return out;
    }

    function tagOf(desc) {
      var m = /^[^#.\s]+/.exec(String(desc || ''));
      return m ? m[0].toLowerCase() : '';
    }

    function visibleText(el) {
      var t = '';
      var tag = el.localName.toLowerCase();
      try {
        if (tag === 'input' || tag === 'textarea') {
          t = (el.type === 'password' ? '' : el.value) || el.getAttribute('placeholder') || '';
        } else if (tag === 'select') {
          t = el.selectedOptions && el.selectedOptions[0] ? el.selectedOptions[0].textContent : '';
        } else if (tag === 'img') {
          t = el.getAttribute('alt') || '';
        } else {
          t = (typeof el.innerText === 'string' ? el.innerText : el.textContent) || '';
        }
        if (!/\S/.test(t)) t = el.getAttribute('aria-label') || el.getAttribute('title') || '';
      } catch (e) {
        t = '';
      }
      return t.replace(/\s+/g, ' ').trim().slice(0, 120).trim();
    }

    function buildAnchor(el, x, y) {
      var r = el.getBoundingClientRect();
      return {
        type: 'html',
        path: pagePath,
        selector: selectorFor(el),
        relX: r.width ? Math.round(clamp((x - r.left) / r.width, 0, 1) * 10000) / 10000 : 0.5,
        relY: r.height ? Math.round(clamp((y - r.top) / r.height, 0, 1) * 10000) / 10000 : 0.5,
        text: visibleText(el),
        element: describe(el),
        viewportWidth: Math.round(window.innerWidth)
      };
    }

    function squash(s) {
      return String(s || '').replace(/\s+/g, '').toLowerCase();
    }

    function findByTagText(tag, text, desc) {
      if (!tag) return null;
      var list;
      try {
        list = document.getElementsByTagName(tag);
      } catch (e) {
        return null;
      }
      var limit = Math.min(list.length, 5000);
      var key = squash(text).slice(0, 40);
      var first = null;
      var count = 0;
      for (var i = 0; i < limit; i++) {
        var cand = list[i];
        if (isOwn(cand)) continue;
        if (text) {
          if (squash(cand.textContent).indexOf(key) === -1 && cand.localName !== 'input' && cand.localName !== 'textarea' &&
            cand.localName !== 'select' && cand.localName !== 'img' && !cand.hasAttribute('aria-label') && !cand.hasAttribute('title')) continue;
          if (visibleText(cand) !== text) continue;
          if (describe(cand) === desc) return cand;
        } else {
          if (describe(cand) !== desc || visibleText(cand) !== '') continue;
        }
        count += 1;
        if (!first) first = cand;
      }
      // Without text, the match must be the only one.
      if (!text && count !== 1) return null;
      return first;
    }

    function resolveAnchor(a) {
      var el = null;
      try {
        el = document.querySelector(a.selector);
      } catch (e) {
        el = null;
      }
      if (el && isOwn(el)) el = null;
      var tag = tagOf(a.element);
      if (el && tag && el.localName.toLowerCase() !== tag) el = null;
      var text = typeof a.text === 'string' ? a.text : '';
      if (el && (!text || visibleText(el) === text)) return el;
      // The selector matches nothing, or it matches an element with other text.
      var alt = findByTagText(tag, text, a.element);
      return alt || el;
    }

    // ---------- Pin items ----------
    function makeItem(info, anchor) {
      var isDraft = !info;
      var node = h('button', { 'class': 'pin', type: 'button', hidden: '' });
      var item = {
        info: info, anchor: anchor, draft: isDraft, node: node, el: null,
        fixed: false, clips: [], vis: true, metaAt: 0, nextTry: 0, tries: 0, x: null, y: null, pulse: 0, rx: PIN_R, metaDone: 0
      };
      if (isDraft) {
        node.textContent = '+';
        node.setAttribute('aria-label', '새 핀');
        node.tabIndex = -1;
      } else {
        node.addEventListener('click', safe(function () {
          onPinTap(item);
        }));
      }
      return item;
    }

    function paintItem(item) {
      var cls = 'pin';
      if (item.draft) {
        cls += ' draft';
      } else {
        var info = item.info;
        var label = String(info.number);
        if (item.node.textContent !== label) item.node.textContent = label;
        // Half of the pill width. Long numbers make the pin wider.
        item.rx = Math.max(PIN_R, Math.ceil(9 + 3.9 * label.length));
        if (info.version !== version) {
          cls += ' old';
          item.node.title = '버전 ' + info.version + '에서 남긴 댓글이에요';
        } else {
          item.node.removeAttribute('title');
        }
        if (info.status === 'resolved') cls += ' resolved';
        if (info.id === selectedId) cls += ' sel';
        item.node.setAttribute('aria-label', '핀 ' + label);
      }
      if (item.pulse) cls += ' pulse';
      if (item.node.className !== cls) item.node.className = cls;
    }

    function dropItem(item) {
      if (item.node.parentNode) item.node.parentNode.removeChild(item.node);
      if (item.pulse) clearTimeout(item.pulse);
    }

    function sameSpot(a, b) {
      return a.selector === b.selector && Math.abs(a.relX - b.relX) < 1e-6 && Math.abs(a.relY - b.relY) < 1e-6;
    }

    function renderPins() {
      var want = {};
      var i;
      var id;
      for (i = 0; i < pins.length; i++) {
        if (pins[i].status !== 'resolved' || pins[i].id === selectedId) want[pins[i].id] = pins[i];
      }
      for (id in items) {
        if (!want[id]) {
          dropItem(items[id]);
          delete items[id];
        }
      }
      active = [];
      for (id in want) {
        var info = want[id];
        var item = items[id];
        if (!item) {
          item = makeItem(info, info.anchor);
          items[id] = item;
        } else {
          if (!sameSpot(item.anchor, info.anchor)) {
            item.el = null;
            item.tries = 0;
            item.nextTry = 0;
          }
          item.info = info;
          item.anchor = info.anchor;
        }
        paintItem(item);
        active.push(item);
      }
      if (draft) {
        paintItem(draft);
        active.push(draft);
      }
      syncLoop();
      if (active.length) {
        layoutPins(performance.now());
        kick(500);
      }
    }

    function removeDraft() {
      if (!draft) return;
      dropItem(draft);
      draft = null;
    }

    function pulse(item) {
      if (item.pulse) clearTimeout(item.pulse);
      item.pulse = 0;
      paintItem(item);
      // Restart the animation.
      void item.node.offsetWidth;
      item.pulse = setTimeout(safe(function () {
        item.pulse = 0;
        paintItem(item);
      }), 1500);
      paintItem(item);
    }

    // ---------- Pin layout ----------
    function tryResolve(item, now, force) {
      if (!force) {
        if (now < item.nextTry) return;
        if (item.tries > 0 && !domDirty) return;
      }
      item.el = resolveAnchor(item.anchor);
      item.tries += 1;
      item.nextTry = now + (item.tries > 5 ? 5000 : 1000);
      item.metaAt = 0;
    }

    /** Finds out whether the element is fixed, which ancestors clip it, and whether it is visible. */
    function refreshMeta(item, now) {
      var el = item.el;
      var clips = [];
      var fixed = false;
      var skipStatic = false;
      var rootStyle = style(docEl);
      var rootVisible = rootStyle.overflowX === 'visible' && rootStyle.overflowY === 'visible';
      var node = el;
      var depth = 0;
      while (node && node !== docEl && depth < 60) {
        var s = style(node);
        if (node !== el) {
          var holds = s.position !== 'static' || s.transform !== 'none';
          if (!skipStatic || holds) {
            var clipsHere = s.overflowX !== 'visible' || s.overflowY !== 'visible';
            if (clipsHere && !(node === document.body && rootVisible)) clips.push(node);
          }
          if (skipStatic && holds) skipStatic = false;
        }
        if (s.position === 'fixed') {
          fixed = true;
          break;
        }
        if (s.position === 'absolute') skipStatic = true;
        node = node.parentElement;
        depth += 1;
      }
      var vis = true;
      if (el.checkVisibility) {
        try {
          vis = el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
        } catch (e) {
          vis = true;
        }
      }
      item.fixed = fixed;
      item.clips = clips;
      item.vis = vis;
      item.metaDone = now;
      item.metaAt = now + 600 + Math.random() * 300;
    }

    function pointOf(item) {
      var el = item.el;
      if (!el || !el.isConnected) return null;
      var r = el.getBoundingClientRect();
      if (!r.width && !r.height) return null;
      var a = item.anchor;
      var rx = typeof a.relX === 'number' ? clamp(a.relX, 0, 1) : 0.5;
      var ry = typeof a.relY === 'number' ? clamp(a.relY, 0, 1) : 0.5;
      return { x: r.left + rx * r.width, y: r.top + ry * r.height };
    }

    function clipped(item, pt) {
      for (var i = 0; i < item.clips.length; i++) {
        var c = item.clips[i];
        if (!c.isConnected) continue;
        var r = c.getBoundingClientRect();
        if (pt.x < r.left - 1 || pt.x > r.right + 1 || pt.y < r.top - 1 || pt.y > r.bottom + 1) return true;
      }
      return false;
    }

    function layoutPins(now) {
      if (!active.length) return false;
      var changed = false;
      var se = document.scrollingElement || docEl;
      var lr = docLayer.getBoundingClientRect();
      var sx = window.pageXOffset;
      var sy = window.pageYOffset;
      var sw = se.scrollWidth;
      var sh = se.scrollHeight;
      var vw = docEl.clientWidth || window.innerWidth;
      var vh = viewHeight();
      var pts = [];
      var edge = false;
      var i;
      var item;
      var pt;

      for (i = 0; i < active.length; i++) {
        item = active[i];
        if (!item.el || !item.el.isConnected) {
          item.el = null;
          tryResolve(item, now, false);
        }
        pt = null;
        if (item.el) {
          // Check again at once after a change in the page, else a few times a second.
          if (now >= item.metaAt || (metaDirtyAt > item.metaDone && now - item.metaDone > 80)) refreshMeta(item, now);
          if (item.vis) {
            pt = pointOf(item);
            if (pt && clipped(item, pt)) pt = null;
          }
        }
        pts[i] = pt;
        if (pt && !item.fixed && (pt.x + sx + item.rx > sw - 1 || pt.y + sy + PIN_R > sh - 1)) edge = true;
      }
      domDirty = false;

      // A pin at the right or bottom edge must not make the page scroll further.
      // The pins themselves can inflate scrollWidth and scrollHeight, so measure without them.
      var bw = sw;
      var bh = sh;
      if (edge) {
        if (!honest || now - honest.t > 400) {
          docLayer.style.display = 'none';
          honest = { w: se.scrollWidth, h: se.scrollHeight, t: now };
          docLayer.style.display = '';
        }
        bw = honest.w;
        bh = honest.h;
      } else {
        honest = null;
      }

      for (i = 0; i < active.length; i++) {
        item = active[i];
        pt = pts[i];
        var x = 0;
        var y = 0;
        var layer = docLayer;
        if (pt) {
          if (item.fixed) {
            layer = fixedLayer;
            if (pt.x < -1 || pt.y < -1 || pt.x > vw + 1 || pt.y > vh + 1) pt = null;
            else {
              x = clamp(pt.x, item.rx, vw - item.rx);
              y = clamp(pt.y, PIN_R, vh - PIN_R);
            }
          } else {
            var dx = pt.x + sx;
            var dy = pt.y + sy;
            if (dx < -1 || dy < -1 || dx > bw + 1 || dy > bh + 1) pt = null;
            else {
              x = Math.max(item.rx, Math.min(dx, bw - item.rx)) - sx - lr.left;
              y = Math.max(PIN_R, Math.min(dy, bh - PIN_R)) - sy - lr.top;
            }
          }
        }
        if (!pt) {
          if (!item.node.hidden || !item.node.parentNode) {
            item.node.hidden = true;
            if (!item.node.parentNode) docLayer.appendChild(item.node);
            changed = true;
          }
          continue;
        }
        if (item.node.parentNode !== layer) {
          layer.appendChild(item.node);
          changed = true;
        }
        x = Math.round(x * 2) / 2;
        y = Math.round(y * 2) / 2;
        if (item.node.hidden || item.x !== x || item.y !== y) {
          item.x = x;
          item.y = y;
          item.node.hidden = false;
          item.node.style.transform = 'translate(' + x + 'px,' + y + 'px) translate(-50%,-50%)';
          changed = true;
        }
      }
      return changed;
    }

    // ---------- Frame loop ----------
    function needLoop() {
      return active.length > 0 || mode;
    }

    function kick(ms) {
      kicked = true;
      activeUntil = Math.max(activeUntil, performance.now() + (ms || 400));
      if (!rafId && needLoop()) rafId = requestAnimationFrame(frame);
    }

    function frame(now) {
      rafId = 0;
      if (!needLoop()) return;
      try {
        // Full rate while something moves. About ten checks a second when the page is still.
        var fast = now < activeUntil;
        idleTick += 1;
        if (fast || kicked || idleTick % 6 === 0) {
          kicked = false;
          if (layoutPins(now)) activeUntil = Math.max(activeUntil, now + 500);
          if (mode) drawHighlight();
        }
        loopErrors = 0;
      } catch (err) {
        report(err);
        loopErrors += 1;
        if (loopErrors > 30) return;
      }
      rafId = requestAnimationFrame(frame);
    }

    var onMove = safe(function () {
      kick(400);
    });

    function syncLoop() {
      var want = active.length > 0;
      if (want && !watching) {
        watching = true;
        document.addEventListener('scroll', onMove, { capture: true, passive: true });
        window.addEventListener('resize', onMove, { passive: true });
        if (window.MutationObserver) {
          observer = new MutationObserver(safe(function (records) {
            for (var i = 0; i < records.length; i++) {
              if (records[i].type === 'childList') {
                domDirty = true;
                break;
              }
            }
            metaDirtyAt = performance.now();
            kick(300);
          }));
          // Class and style changes often show, hide, or move elements.
          observer.observe(docEl, {
            childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open']
          });
        }
      } else if (!want && watching) {
        watching = false;
        document.removeEventListener('scroll', onMove, { capture: true });
        window.removeEventListener('resize', onMove);
        if (observer) observer.disconnect();
        observer = null;
      }
      if (want) kick(400);
    }

    // ---------- Scrolling to a pin ----------
    function canScroll(node, dx, dy) {
      var s = style(node);
      if (node === document.body) {
        // The overflow of body goes to the viewport when html has none.
        var rs = style(docEl);
        if (rs.overflowX === 'visible' && rs.overflowY === 'visible') return false;
      }
      var vertical = Math.abs(dy) >= Math.abs(dx);
      var o = vertical ? s.overflowY : s.overflowX;
      if (o !== 'auto' && o !== 'scroll' && o !== 'overlay') return false;
      if (vertical) {
        if (node.scrollHeight <= node.clientHeight + 1) return false;
        return dy > 0 ? node.scrollTop + node.clientHeight < node.scrollHeight - 1 : node.scrollTop > 0;
      }
      if (node.scrollWidth <= node.clientWidth + 1) return false;
      return dx > 0 ? node.scrollLeft + node.clientWidth < node.scrollWidth - 1 : node.scrollLeft > 0;
    }

    /**
     * Moves the content under the point at viewport y by dy pixels.
     * Order: the normal scroll range of the window, then inner scroll boxes, then the extra room of the spacer.
     * The point stays inside the inner scroll boxes.
     */
    function scrollPointBy(el, y, dy, noWindow) {
      var se = document.scrollingElement || docEl;
      var total = dy > 0 ? se.scrollHeight - se.clientHeight - se.scrollTop : se.scrollTop;
      var natural = total;
      if (dy > 0 && !spacer.hidden) natural = realHeight - se.clientHeight - se.scrollTop;
      total = noWindow ? 0 : Math.max(0, total);
      natural = noWindow ? 0 : clamp(natural, 0, total);
      var win = dy > 0 ? Math.min(dy, natural) : -Math.min(-dy, natural);
      var left = dy - win;
      var node = el.parentElement;
      var depth = 0;
      while (node && node !== docEl && Math.abs(left) > 1 && depth < 60) {
        if (style(node).position === 'fixed') break;
        if (canScroll(node, 0, left)) {
          var r = node.getBoundingClientRect();
          var allowed = left > 0 ? y - (r.top + 16) : (r.bottom - 16) - y;
          allowed = Math.max(0, allowed);
          var step = left > 0 ? Math.min(left, allowed) : -Math.min(-left, allowed);
          var before = node.scrollTop;
          node.scrollTop = before + step;
          var moved = node.scrollTop - before;
          left -= moved;
          y -= moved;
        }
        node = node.parentElement;
        depth += 1;
      }
      if (left > 1 && total > natural) win += Math.min(left, total - natural);
      if (Math.abs(win) <= 1) return;
      try {
        window.scrollBy({ top: win, left: 0, behavior: reducedMotion() ? 'auto' : 'smooth' });
      } catch (e) {
        window.scrollBy(0, win);
      }
    }

    function sheetHeight() {
      return panelOpen && isNarrow() ? panel.getBoundingClientRect().height : 0;
    }

    /**
     * While the sheet is open, the page can scroll one sheet height past its end.
     * So the last part of the page can come above the sheet.
     */
    function syncSpacer(force) {
      var sheet = sheetHeight();
      if (!sheet) {
        spacer.hidden = true;
        return;
      }
      var now = performance.now();
      if (!force && !spacer.hidden && now - spacerAt < 300) return;
      spacerAt = now;
      var se = document.scrollingElement || docEl;
      // Measuring hides the spacer for a moment. Skip that while the view is inside the extra room,
      // or the browser would pull the scroll position back.
      var inside = !spacer.hidden && se.scrollTop + se.clientHeight > realHeight + 1;
      if (!inside) {
        spacer.hidden = true;
        docLayer.style.display = 'none';
        realHeight = se.scrollHeight;
        docLayer.style.display = '';
        var lr = docLayer.getBoundingClientRect();
        spacer.style.top = Math.round(realHeight - (lr.top + window.pageYOffset)) + 'px';
      }
      spacer.style.height = Math.round(sheet) + 'px';
      spacer.hidden = false;
    }

    /**
     * Scrolls so the pin is in the part of the page that the panel does not cover.
     * With coveredOnly, it scrolls only when the pin is under the sheet or below the screen.
     */
    function reveal(item, coveredOnly) {
      if (!item.el || !item.el.isConnected) return;
      syncSpacer(true);
      refreshMeta(item, performance.now());
      var pt = pointOf(item);
      if (!pt) return;
      if (clipped(item, pt)) {
        try {
          item.el.scrollIntoView({ block: 'center', inline: 'nearest' });
        } catch (e) {
          item.el.scrollIntoView();
        }
        pt = pointOf(item);
        if (!pt) return;
      }
      var bottom = viewHeight() - sheetHeight();
      var margin = Math.min(64, bottom / 4);
      if (pt.y <= bottom - margin && (coveredOnly || pt.y >= margin)) return;
      scrollPointBy(item.el, pt.y, pt.y - bottom / 2, item.fixed);
      kick(900);
    }

    // ---------- Forms ----------
    // A form with the attribute data-artifact-form sends its answers to the panel. The panel saves them.
    // See CONTRACT.md section 12.
    function showToast(text, bad) {
      toast.textContent = text;
      if (bad) toast.classList.add('bad');
      else toast.classList.remove('bad');
      toast.hidden = false;
      if (toastTimer) window.clearTimeout(toastTimer);
      toastTimer = window.setTimeout(safe(function () {
        toast.hidden = true;
        toastTimer = 0;
      }), bad ? 6000 : 3500);
    }

    function isMarkedForm(node) {
      return !!node && node.nodeType === 1 && node.tagName === 'FORM' && node.hasAttribute(FORM_ATTR);
    }

    function formName(form) {
      var raw = String(form.getAttribute(FORM_ATTR) || '').replace(/^\s+|\s+$/g, '');
      return raw || 'default';
    }

    function setFormState(form, state) {
      if (state) form.setAttribute(FORM_STATE_ATTR, state);
      else form.removeAttribute(FORM_STATE_ATTR);
    }

    function emitForm(form, type, detail) {
      try {
        form.dispatchEvent(new CustomEvent(type, { bubbles: true, detail: detail }));
      } catch (err) {
        report(err);
      }
    }

    /** Controls that carry an answer. Buttons, files, and passwords do not. */
    function answerControls(form) {
      var list = [];
      var els = form.elements;
      for (var i = 0; i < els.length; i++) {
        var el = els[i];
        var tag = el.tagName;
        if (!el.name || (tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'TEXTAREA')) continue;
        var type = String(el.type || '').toLowerCase();
        if (type === 'submit' || type === 'button' || type === 'reset' || type === 'image' || type === 'file' || type === 'password') continue;
        list.push(el);
      }
      return list;
    }

    function isDisabled(el) {
      try {
        return el.matches(':disabled');
      } catch (e) {
        return !!el.disabled;
      }
    }

    function collectAnswers(form, submitter) {
      // No prototype, so a control named "__proto__" is a plain key.
      var answers = Object.create(null);
      var controls = answerControls(form);
      for (var i = 0; i < controls.length; i++) {
        var el = controls[i];
        if (isDisabled(el)) continue;
        var name = el.name;
        var type = String(el.type || '').toLowerCase();
        var prev = answers[name];
        if (type === 'radio') {
          if (prev === undefined) answers[name] = null;
          if (el.checked) answers[name] = String(el.value);
        } else if (type === 'checkbox') {
          if (!Array.isArray(prev)) prev = answers[name] = [];
          if (el.checked) prev.push(String(el.value));
        } else if (el.tagName === 'SELECT' && el.multiple) {
          if (!Array.isArray(prev)) prev = answers[name] = [];
          for (var k = 0; k < el.options.length; k++) if (el.options[k].selected) prev.push(String(el.options[k].value));
        } else {
          var value = String(el.value);
          if (prev === undefined || prev === null) answers[name] = value;
          else if (Array.isArray(prev)) prev.push(value);
          else answers[name] = [prev, value];
        }
      }
      // Two submit buttons with one name make a choice, for example approve and reject.
      if (submitter && submitter.name && submitter.form === form && !isDisabled(submitter)) {
        answers[submitter.name] = String(submitter.value);
      }
      return answers;
    }

    function fillForm(form, answers) {
      var controls = answerControls(form);
      var seen = Object.create(null);
      for (var i = 0; i < controls.length; i++) {
        var el = controls[i];
        var name = el.name;
        if (!Object.prototype.hasOwnProperty.call(answers, name)) continue;
        var value = answers[name];
        var type = String(el.type || '').toLowerCase();
        if (type === 'radio') {
          el.checked = typeof value === 'string' && String(el.value) === value;
        } else if (type === 'checkbox') {
          el.checked = Array.isArray(value) && value.indexOf(String(el.value)) !== -1;
        } else if (el.tagName === 'SELECT' && el.multiple) {
          for (var k = 0; k < el.options.length; k++) {
            el.options[k].selected = Array.isArray(value) && value.indexOf(String(el.options[k].value)) !== -1;
          }
        } else if (Array.isArray(value)) {
          var at = seen[name] || 0;
          seen[name] = at + 1;
          if (typeof value[at] === 'string') el.value = value[at];
        } else if (typeof value === 'string') {
          el.value = value;
        }
      }
    }

    function finishForm(requestId, ok, payload) {
      var entry = formPending[requestId];
      if (!entry) return;
      delete formPending[requestId];
      window.clearTimeout(entry.timer);
      if (ok) {
        setFormState(entry.form, 'submitted');
        showToast('답변을 제출했어요', false);
        emitForm(entry.form, 'artifact:submitted', { form: entry.name, submission: payload });
      } else {
        setFormState(entry.form, 'error');
        showToast(payload, true);
        emitForm(entry.form, 'artifact:submit-error', { form: entry.name, message: payload });
      }
    }

    function onFormSubmit(e) {
      var form = e.target;
      if (!isMarkedForm(form)) return;
      // The answers go to the artifact server. The page never leaves.
      e.preventDefault();
      if (form.getAttribute(FORM_STATE_ATTR) === 'sending') return;
      var name = formName(form);
      if (!FORM_NAME_RE.test(name)) {
        setFormState(form, 'error');
        showToast('폼 이름을 쓸 수 없어요: ' + name.slice(0, 40), true);
        return;
      }
      formSeq += 1;
      var requestId = formSeq;
      var timer = window.setTimeout(safe(function () {
        finishForm(requestId, false, '제출하지 못했어요. 다시 시도해요.');
      }), FORM_TIMEOUT_MS);
      formPending[requestId] = { form: form, name: name, timer: timer };
      setFormState(form, 'sending');
      form.setAttribute('data-artifact-touched', '');
      post({ type: 'submit-form', requestId: requestId, form: name, answers: collectAnswers(form, e.submitter || null) });
    }

    function onFormResult(data) {
      if (typeof data.requestId !== 'number') return;
      if (data.ok === true && data.submission && typeof data.submission === 'object') {
        finishForm(data.requestId, true, data.submission);
      } else {
        var message = typeof data.message === 'string' && data.message ? data.message : '제출하지 못했어요. 다시 시도해요.';
        finishForm(data.requestId, false, message.slice(0, 200));
      }
    }

    /** Fills the forms of this page with the newest answers. Leaves a form that the user already changed. */
    function onSubmissions(data) {
      if (formsRestored || !Array.isArray(data.items)) return;
      formsRestored = true;
      var byName = Object.create(null);
      var i;
      for (i = 0; i < data.items.length; i++) {
        var item = data.items[i];
        if (!item || typeof item !== 'object' || typeof item.form !== 'string') continue;
        if (!item.answers || typeof item.answers !== 'object') continue;
        if (!byName[item.form] || item.id > byName[item.form].id) byName[item.form] = item;
      }
      var forms = document.querySelectorAll('form[' + FORM_ATTR + ']');
      var count = 0;
      for (i = 0; i < forms.length; i++) {
        var form = forms[i];
        var found = byName[formName(form)];
        if (!found || form.hasAttribute('data-artifact-touched') || form.hasAttribute(FORM_STATE_ATTR)) continue;
        fillForm(form, found.answers);
        setFormState(form, 'submitted');
        emitForm(form, 'artifact:restored', { form: found.form, submission: found });
        count += 1;
      }
      if (count > 0) showToast('제출한 답변을 불러왔어요', false);
    }

    function onFormTouch(e) {
      var el = e.target;
      var form = el && el.form;
      if (!isMarkedForm(form) || form.hasAttribute('data-artifact-touched')) return;
      form.setAttribute('data-artifact-touched', '');
    }

    // ---------- Messages ----------
    function deliver(msg) {
      try {
        if (iframe.contentWindow) iframe.contentWindow.postMessage(msg, appOrigin);
      } catch (err) {
        report(err);
      }
    }

    function post(msg) {
      msg.source = TOOLBAR_SOURCE;
      if (!ready) {
        queue.push(msg);
        if (queue.length > 20) queue.shift();
        return;
      }
      deliver(msg);
    }

    function validPin(p) {
      return p && typeof p === 'object' && typeof p.id === 'number' && p.anchor && typeof p.anchor === 'object' &&
        p.anchor.type === 'html' && typeof p.anchor.selector === 'string';
    }

    function findPin(id) {
      for (var i = 0; i < pins.length; i++) if (pins[i].id === id) return pins[i];
      return null;
    }

    function onThreads(data) {
      var list = Array.isArray(data.pins) ? data.pins : [];
      var known = {};
      var i;
      for (i = 0; i < pins.length; i++) known[pins[i].id] = true;
      var next = [];
      var others = {};
      var saved = null;
      var opens = 0;
      for (i = 0; i < list.length; i++) {
        var p = list[i];
        if (!validPin(p)) continue;
        if (p.status !== 'resolved') opens += 1;
        if (normPath(p.anchor.path) !== pagePath) {
          others[p.id] = normPath(p.anchor.path);
          continue;
        }
        next.push(p);
        // The panel has no message for a saved draft. A new pin at the draft spot means it was saved.
        if (draft && gotThreads && !known[p.id] && sameSpot(p.anchor, draft.anchor)) saved = p;
      }
      pins = next;
      otherPages = others;
      gotThreads = true;
      if (saved) {
        removeDraft();
        selectedId = saved.id;
      }
      if (selectedId != null && !findPin(selectedId)) selectedId = null;
      openCount = typeof data.openCount === 'number' && data.openCount >= 0 ? data.openCount : opens;
      renderPins();
      renderCount();
      if (saved && isNarrow()) {
        // On a phone the sheet covers the page. Go back to the page and show where the new pin is.
        closePanel();
        if (items[saved.id]) pulse(items[saved.id]);
      }
      if (pendingLocate != null) {
        var target = pendingLocate;
        if (findPin(target)) {
          pendingLocate = null;
          openPanel();
          post({ type: 'select-thread', id: target });
          locate(target);
        }
      }
    }

    function pageUrl(otherPath) {
      var current = location.pathname;
      try {
        current = decodeURIComponent(current);
      } catch (e) { /* keep the raw path */ }
      var tail = '/' + pagePath;
      if (current.slice(-tail.length) !== tail) return null;
      var base = current.slice(0, current.length - pagePath.length);
      var parts = (base + otherPath).split('/');
      for (var i = 0; i < parts.length; i++) parts[i] = encodeURIComponent(parts[i]);
      return parts.join('/');
    }

    function locate(id) {
      if (otherPages[id] != null) {
        // The pin is on another page of this artifact. Go there and open it after the load.
        var url = pageUrl(otherPages[id]);
        if (!url) return;
        try {
          window.sessionStorage.setItem(HINT_KEY, JSON.stringify({ a: artifactId, id: id, t: Date.now() }));
        } catch (e) { /* the page opens without the pin selected */ }
        location.assign(url);
        return;
      }
      if (!findPin(id)) return;
      selectedId = id;
      renderPins();
      var item = items[id];
      if (!item) return;
      if (!item.el || !item.el.isConnected) tryResolve(item, performance.now(), true);
      if (!item.el) return;
      layoutPins(performance.now());
      reveal(item);
      pulse(item);
    }

    function onMessage(e) {
      if (e.origin !== appOrigin) return;
      if (!iframe.contentWindow || e.source !== iframe.contentWindow) return;
      var data = e.data;
      if (!data || typeof data !== 'object' || data.source !== PANEL_SOURCE) return;
      switch (data.type) {
        case 'ready':
          ready = true;
          readyCount += 1;
          if (queue.length) {
            var pending = queue;
            queue = [];
            for (var i = 0; i < pending.length; i++) deliver(pending[i]);
          } else if (readyCount > 1 && draft) {
            // The panel loaded again. Give it the draft again.
            post({ type: 'new-pin', anchor: draft.anchor });
          }
          break;
        case 'threads':
          onThreads(data);
          break;
        case 'close':
          closePanel();
          break;
        case 'cancel-pin':
          removeDraft();
          renderPins();
          break;
        case 'locate':
          if (typeof data.id === 'number') locate(data.id);
          break;
        case 'submissions':
          onSubmissions(data);
          break;
        case 'form-result':
          onFormResult(data);
          break;
        default:
          break;
      }
    }

    // ---------- Panel ----------
    function syncViewport() {
      var narrow = isNarrow();
      var keyboard = 0;
      var vv = window.visualViewport;
      // Keep the sheet above the on-screen keyboard.
      if (vv && panelOpen && narrow && Math.abs(vv.scale - 1) < 0.01) {
        keyboard = Math.max(0, viewHeight() - vv.height - vv.offsetTop);
        if (keyboard < 60) keyboard = 0;
      }
      if (keyboard) {
        panel.style.bottom = Math.round(keyboard) + 'px';
        panel.style.maxHeight = Math.max(160, Math.round(vv.height - 8)) + 'px';
      } else {
        panel.style.bottom = '';
        panel.style.maxHeight = '';
      }
      if (keyboard) root.classList.add('kb');
      else root.classList.remove('kb');
      root.style.setProperty('--sheet', (narrow ? Math.round(panel.offsetHeight) : 0) + 'px');
      syncSpacer();
    }

    function openPanel() {
      closeMenu();
      if (!panelOpen) {
        panelOpen = true;
        root.classList.add('open');
      }
      syncViewport();
      renderMenu();
    }

    function closePanel() {
      if (panelOpen) {
        panelOpen = false;
        root.classList.remove('open');
        try {
          iframe.blur();
        } catch (e) { /* ignore */ }
      }
      removeDraft();
      selectedId = null;
      renderPins();
      syncViewport();
      renderMenu();
    }

    // ---------- Button and menu ----------
    function renderCount() {
      var text = openCount > 99 ? '99+' : String(openCount);
      badge.textContent = text;
      badge.hidden = openCount <= 0;
      listCount.textContent = text;
      listCount.hidden = openCount <= 0;
      fab.setAttribute('aria-label', openCount > 0 ? '도구 막대 열기. 열린 댓글 ' + openCount + '개' : '도구 막대 열기');
    }

    function renderMenu() {
      modeItem.textContent = mode ? '댓글 남기기 취소' : '댓글 남기기';
      listLabel.textContent = panelOpen ? '댓글 닫기' : '댓글 보기';
    }

    function openMenu() {
      menuOpen = true;
      renderMenu();
      menu.hidden = false;
      fab.setAttribute('aria-expanded', 'true');
    }

    function closeMenu() {
      if (!menuOpen) return;
      menuOpen = false;
      menu.hidden = true;
      fab.setAttribute('aria-expanded', 'false');
    }

    function onPinTap(item) {
      if (item.draft || !item.info) return;
      if (mode) setMode(false);
      removeDraft();
      selectedId = item.info.id;
      renderPins();
      openPanel();
      post({ type: 'select-thread', id: item.info.id });
      reveal(item, true);
    }

    // ---------- Comment mode ----------
    function drawHighlight() {
      var el = null;
      if (mode && hoverPt) el = pick(hoverPt.x, hoverPt.y);
      if (!el || el === docEl || el === document.body) {
        hl.hidden = true;
        return;
      }
      var r = el.getBoundingClientRect();
      var left = Math.max(r.left, 0);
      var top = Math.max(r.top, 0);
      var right = Math.min(r.right, window.innerWidth);
      var bottom = Math.min(r.bottom, window.innerHeight);
      if (right - left < 1 || bottom - top < 1) {
        hl.hidden = true;
        return;
      }
      hl.style.transform = 'translate(' + Math.round(left) + 'px,' + Math.round(top) + 'px)';
      hl.style.width = Math.round(right - left) + 'px';
      hl.style.height = Math.round(bottom - top) + 'px';
      hl.hidden = false;
    }

    function placeAt(x, y) {
      lastRaw = null;
      var el = pick(x, y) || document.body || docEl;
      var anchor = buildAnchor(el, x, y);
      setMode(false);
      removeDraft();
      selectedId = null;
      draft = makeItem(null, anchor);
      draft.el = el;
      renderPins();
      openPanel();
      post({ type: 'new-pin', anchor: anchor });
      layoutPins(performance.now());
      reveal(draft, true);
    }

    function stop(e) {
      e.stopPropagation();
      e.stopImmediatePropagation();
    }

    var onModeClick = safe(function (e) {
      if (!mode || ownTarget(e)) return;
      // A click from the keyboard or from a script has no position. Let it pass.
      if (e.detail === 0 && !e.clientX && !e.clientY) return;
      e.preventDefault();
      stop(e);
      placeAt(e.clientX, e.clientY);
      // A tap can still focus a field in some browsers.
      var focused = document.activeElement;
      if (focused && focused !== document.body && focused !== host && /^(input|textarea|select)$/i.test(focused.localName)) {
        try {
          focused.blur();
        } catch (err) { /* ignore */ }
      }
    });

    var swallow = safe(function (e) {
      if (!mode || ownTarget(e)) return;
      stop(e);
      if (e.type === 'mousedown' || e.type === 'dblclick' || e.type === 'auxclick') e.preventDefault();
    });

    var onModeMove = safe(function (e) {
      if (!mode) return;
      if (e.pointerType && e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
      hoverPt = ownTarget(e) ? null : { x: e.clientX, y: e.clientY };
      kick(250);
    });

    var onModeLeave = safe(function () {
      hoverPt = null;
      kick(100);
    });

    // In comment mode a mouse sits on the overlay, so the wheel cannot reach inner scroll boxes.
    // Scroll them by hand. The page itself still scrolls natively.
    var onOverlayWheel = safe(function (e) {
      if (e.ctrlKey || e.metaKey) return;
      var dx = e.deltaX;
      var dy = e.deltaY;
      if (e.deltaMode === 1) {
        dx *= 16;
        dy *= 16;
      } else if (e.deltaMode === 2) {
        dx *= window.innerWidth;
        dy *= window.innerHeight;
      }
      var node = rawElementAt(e.clientX, e.clientY);
      var depth = 0;
      while (node && node !== docEl && depth < 60) {
        if (style(node).position === 'fixed' && !canScroll(node, dx, dy)) {
          // A fixed box does not pass the wheel to the page in most layouts. Let the browser decide.
          return;
        }
        if (canScroll(node, dx, dy)) {
          e.preventDefault();
          if (Math.abs(dy) >= Math.abs(dx)) node.scrollTop += dy;
          else node.scrollLeft += dx;
          return;
        }
        node = node.parentElement;
        depth += 1;
      }
    });

    var passiveCapture = { capture: true, passive: true };
    var modeListeners = [
      ['click', onModeClick, true],
      ['dblclick', swallow, true],
      ['auxclick', swallow, true],
      ['mousedown', swallow, true],
      ['mouseup', swallow, true],
      ['pointerdown', swallow, true],
      ['pointerup', swallow, true],
      ['pointercancel', swallow, true],
      ['touchstart', swallow, passiveCapture],
      ['touchmove', swallow, passiveCapture],
      ['touchend', swallow, passiveCapture],
      ['touchcancel', swallow, passiveCapture],
      ['pointermove', onModeMove, passiveCapture]
    ];

    function setMode(on) {
      on = !!on;
      if (mode === on) return;
      mode = on;
      var i;
      if (on) {
        closeMenu();
        // The sheet covers most of a narrow screen. Hide it while the user picks a spot.
        if (panelOpen && isNarrow()) closePanel();
        for (i = 0; i < modeListeners.length; i++) window.addEventListener(modeListeners[i][0], modeListeners[i][1], modeListeners[i][2]);
        docEl.addEventListener('mouseleave', onModeLeave);
        root.classList.add('mode');
        banner.hidden = false;
        overlay.hidden = false;
        kick(300);
      } else {
        for (i = 0; i < modeListeners.length; i++) window.removeEventListener(modeListeners[i][0], modeListeners[i][1], modeListeners[i][2]);
        docEl.removeEventListener('mouseleave', onModeLeave);
        root.classList.remove('mode');
        banner.hidden = true;
        overlay.hidden = true;
        hl.hidden = true;
        hoverPt = null;
        lastRaw = null;
        lastPicked = null;
      }
      renderMenu();
    }

    // ---------- Wiring ----------
    fab.addEventListener('click', safe(function () {
      if (menuOpen) closeMenu();
      else openMenu();
    }));
    cancelBtn.addEventListener('click', safe(function () {
      setMode(false);
    }));
    modeItem.addEventListener('click', safe(function () {
      closeMenu();
      setMode(!mode);
    }));
    listItem.addEventListener('click', safe(function () {
      closeMenu();
      if (panelOpen) {
        closePanel();
        return;
      }
      if (mode) setMode(false);
      openPanel();
      post({ type: 'show-list' });
    }));
    feedItem.addEventListener('click', safe(closeMenu));
    overlay.addEventListener('wheel', onOverlayWheel, { passive: false });

    // Events on the toolbar UI stay away from page handlers.
    var shielded = ['click', 'dblclick', 'auxclick', 'contextmenu', 'mousedown', 'mouseup', 'pointerdown', 'pointerup',
      'touchstart', 'touchmove', 'touchend', 'touchcancel', 'keydown', 'keyup', 'keypress', 'wheel'];
    var shield = function (e) {
      e.stopPropagation();
    };
    for (var si = 0; si < shielded.length; si++) host.addEventListener(shielded[si], shield, { passive: true });

    window.addEventListener('message', safe(onMessage));
    // Capture phase: the answers are saved also when a page handler stops the event.
    document.addEventListener('submit', safe(onFormSubmit), true);
    document.addEventListener('input', safe(onFormTouch), passiveCapture);
    document.addEventListener('change', safe(onFormTouch), passiveCapture);
    window.addEventListener('keydown', safe(function (e) {
      if (e.key !== 'Escape' && e.key !== 'Esc' && e.keyCode !== 27) return;
      if (mode) {
        setMode(false);
        e.preventDefault();
        stop(e);
      } else if (menuOpen) {
        closeMenu();
      }
    }), true);
    window.addEventListener('pointerdown', safe(function (e) {
      if (menuOpen && !ownTarget(e)) closeMenu();
    }), passiveCapture);
    window.addEventListener('resize', safe(syncViewport), { passive: true });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', safe(syncViewport), { passive: true });
      window.visualViewport.addEventListener('scroll', safe(syncViewport), { passive: true });
    }

    // A locate that started on another page of this artifact.
    try {
      var rawHint = window.sessionStorage.getItem(HINT_KEY);
      if (rawHint) {
        var hint = JSON.parse(rawHint);
        if (hint && hint.a === artifactId) {
          window.sessionStorage.removeItem(HINT_KEY);
          if (typeof hint.id === 'number' && Date.now() - hint.t < 20000) pendingLocate = hint.id;
        }
      }
    } catch (e) { /* storage can be blocked */ }

    renderCount();
    renderMenu();
    docEl.appendChild(host);
    syncViewport();
  }

  try {
    init();
  } catch (err) {
    report(err);
  }
})();
