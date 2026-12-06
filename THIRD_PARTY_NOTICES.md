# Third-party notices

rex-web includes these files from other projects, unchanged, in `web/vendor/`.

## xterm.js

Files: `xterm.mjs`, `xterm.css`, `addon-unicode11.mjs`, `addon-webgl.mjs`.
Source: https://github.com/xtermjs/xterm.js (version 5.5).
License: MIT. The full text is in `web/vendor/LICENSE-xterm`.

## libghostty-vt

File: `ghostty-vt-1.0.2-small.wasm`.
Source: https://github.com/ghostty-org/ghostty (libghostty-vt 1.0.2).
License: MIT.

    Copyright (c) 2024 Mitchell Hashimoto, Ghostty contributors

    Permission is hereby granted, free of charge, to any person obtaining a
    copy of this software and associated documentation files (the
    "Software"), to deal in the Software without restriction, including
    without limitation the rights to use, copy, modify, merge, publish,
    distribute, sublicense, and/or sell copies of the Software, and to permit
    persons to whom the Software is furnished to do so, subject to the
    following conditions:

    The above copyright notice and this permission notice shall be included
    in all copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
    OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
    MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
    NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
    DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
    OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
    USE OR OTHER DEALINGS IN THE SOFTWARE.

## Rust crates

The gateway and the screen helper link Rust crates from crates.io. Their
licenses are listed in `gateway/Cargo.lock` and `screen/Cargo.lock` by name
and version; most are MIT or Apache-2.0.

## Artifacts web app

The release includes the built artifacts web app (`artifacts/web/dist`). It
bundles these npm packages. Their full license texts are in each package on
npm and in their source repositories.

| Package | License |
| --- | --- |
| react, react-dom | MIT |
| react-router-dom | MIT |
| @astryxdesign/core, @astryxdesign/theme-neutral | MIT |
| @stylexjs/stylex | MIT |
| markdown-it | MIT |
| qrcode | MIT |
| highlight.js | BSD-3-Clause |
| mermaid | MIT |
| mermaid's dependencies: d3 and its modules, dagre-d3-es, cytoscape, katex, marked, khroma, roughjs, stylis, dayjs, es-toolkit, and others | ISC, MIT, BSD-3-Clause |
| pdfjs-dist | Apache-2.0 |
| dompurify | MPL-2.0 or Apache-2.0 (used under Apache-2.0) |
