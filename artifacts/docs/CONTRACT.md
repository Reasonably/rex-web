# Contract

This file and `shared/src/index.ts` are the contract between the server, the web app, the toolbar script, and the CLI.
Read both before you write code.
Do not change the contract by yourself. If the contract is wrong or incomplete, write the problem in your report.
The integration step can change the contract. It did so after the first build, and this file holds the result.

The product plan is in `docs/PLAN.md` (Korean).

## 1. Parts and owners

| Folder | Part | Runtime |
| --- | --- | --- |
| `artifacts/shared/src/index.ts` | Types | TypeScript only |
| `gateway/src/artifacts/` | API, storage, content origin | Rust, inside the rex-web gateway (SQLite) |
| `artifacts/web/src/` | Web app | Vite + React 19 + Astryx |
| `artifacts/toolbar/toolbar.js` | Script that the server adds to published HTML pages | Plain browser JavaScript, one file, no build step |
| `skills/artifact-server/scripts/artifact` | CLI for agents | Python 3.9 standard library, one file |
| `skills/artifact-server/` | Skill `artifact-server`: publish, comments, and waiting for the user | Markdown |
| `skills/artifact-interview/` | Skill `artifact-interview`: ask the user with a form | Markdown |

Paths are from the root of the rex-web repository.


## 2. Origins

The server process listens on two loopback ports.

| Name | Local | Through Tailscale Serve |
| --- | --- | --- |
| App origin | `http://127.0.0.1:8800` | `https://my-mac.tail1234.ts.net:8443` |
| Content origin | `http://127.0.0.1:8801` | `https://my-mac.tail1234.ts.net:8444` |

`gateway/src/artifacts/config.rs` holds these values. Environment variables can change them. Tests use other ports and a temporary data folder.

Tailscale Serve keeps the `Host` header and adds these headers: `x-forwarded-for`, `x-forwarded-host`, `x-forwarded-proto`, `tailscale-user-login`, `tailscale-user-name`.

Rules:

- A request is **local** when its `Host` is `127.0.0.1:<port>` or `localhost:<port>` and it has no `x-forwarded-for` and no `tailscale-user-login` header.
- The server accepts only these `Host` values: `127.0.0.1:<port>`, `localhost:<port>`, `<publicHost>:<publicPort>`. For any other host, the server answers 403 with code `forbidden_host`.
- The server builds every URL in a response from the request. A local request gets local origins. A Tailscale request gets the public origins.
- `PublishResponse.url` is always the public app origin, because the user opens it on a phone.
- `ConfigResponse.publicAppOrigin` is the public app origin for every request. The CLI prints it in `list` and `status`.
- A request with a local `Host` that also carries `x-forwarded-for` or `tailscale-user-login` is not local. It gets the public origins.

## 3. Storage

```text
<dataDir>/
  db.sqlite
  artifacts/<project>/<slug>/v<number>/<files as published>
  inbox/<name>/<files>        waiting for registration
  trash/                      optional, for deleted folders before removal
```

- `project` and `slug` match `SLUG_PATTERN`.
- Only the server writes in `artifacts/`.
- The CLI writes only in `inbox/`.
- The server moves `inbox/<name>` to the version folder with one `rename`. Both folders are on the same volume.
- File paths inside a version are POSIX paths. The server rejects `..`, absolute paths, and symbolic links.
- The server skips `.DS_Store` and `.git` when it scans a version folder.

Artifact id: 8 chars from `abcdefghjkmnpqrstuvwxyz23456789`, random, unique.

### Kind and entry

The server picks the entry file in this order:

1. `PublishRequest.entry`, when present. It must exist.
2. The only file, when the folder holds one file.
3. `index.html`.
4. `README.md`, then the first `.md` file in name order.
5. The first file in name order.

Rules 3 and 4 look at the top of the folder only, and ignore case. "Name order" puts files at the top of the folder before files in subfolders.

The kind comes from the entry file extension. Each version has its own kind (`VersionInfo.kind`). `ArtifactSummary.kind` is the kind of the latest version.

| Kind | Extensions |
| --- | --- |
| `markdown` | `.md`, `.markdown` |
| `html` | `.html`, `.htm` |
| `image` | `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.svg`, `.avif` |
| `pdf` | `.pdf` |
| `apk` | `.apk` |
| `other` | everything else |

An `image` artifact can hold more than one image. The viewer shows all image files of the version.

For `apk`, the server tries `aapt2 dump badging` and stores `ApkInfo`. It looks for `aapt2` in `$ANDROID_HOME/build-tools/*/` and `~/Library/Android/sdk/build-tools/*/`. When `aapt2` is missing or fails, `apk` is `null`.

## 4. App origin: HTTP API

All bodies are JSON. All times are ISO 8601 UTC. Errors use `ApiError` with a fitting status code.

Guards on every `/api` request:

- Host allowlist (section 2).
- Every non-GET request must carry the header `X-Artifact-Client` with value `web`, `panel`, or `cli`. Without it the server answers 403 with code `missing_client_header`.
- The API sends no CORS headers. A page on another origin cannot call it.

| Method and path | Request | Response | Notes |
| --- | --- | --- | --- |
| `GET /api/config` | | `ConfigResponse` | |
| `GET /api/stats` | | `StatsResponse` | |
| `GET /api/projects` | | `ProjectSummary[]` | Newest first |
| `GET /api/artifacts` | query `project`, `kind`, `archived` (`0` default, `1`, `all`), `q` (title match) | `ArtifactSummary[]` | Newest `updatedAt` first |
| `GET /api/artifacts/:id` | query `version` | `ArtifactDetail` | 404 code `not_found` |
| `GET /api/artifacts/by-slug/:project/:slug` | | `ArtifactDetail` | For the CLI |
| `POST /api/artifacts` | `PublishRequest` | `PublishResponse` | Local only. Else 403 code `local_only`. |
| `PATCH /api/artifacts/:id` | `UpdateArtifactRequest` | `ArtifactSummary` | |
| `POST /api/artifacts/:id/seen` | | `ArtifactSummary` | Marks the latest version as seen |
| `DELETE /api/artifacts/:id` | | 204 | Removes rows and the artifact folder |
| `GET /api/artifacts/:id/comments` | query `status` (`open`, `resolved`, `all` default) | `Thread[]` | Oldest root first |
| `POST /api/artifacts/:id/comments` | `CreateCommentRequest` | `Thread` | Returns the whole thread, also for a reply |
| `GET /api/comments` | query `project`, `artifact`, `status` (`open` default, `resolved`, `all`) | `ThreadWithArtifact[]` | Inbox for agents. Newest root first. |
| `GET /api/comments/:id` | | `ThreadWithArtifact` | `:id` can be a root or a reply. Returns its thread. |
| `PATCH /api/comments/:id` | `UpdateCommentRequest` | `Thread` | `status` applies to the root of the thread |
| `DELETE /api/comments/:id` | | 204 | Deleting a root deletes its replies |
| `GET /api/artifacts/:id/submissions` | query `version` (number or `latest`), `form`, `after` (submission id), `latest` (`1`) | `Submission[]` | Newest first. Section 12. |
| `POST /api/artifacts/:id/submissions` | `CreateSubmissionRequest` | `Submission` | The panel sends it for the page |
| `DELETE /api/submissions/:id` | | 204 | |
| `GET /api/events` | query `after` (event id), `project`, `artifact`, `types`, `actor` (`user`, `agent`, `all` default), `wait` (seconds, 0 to 60), `limit` (1 to 500, default 100) | `EventsResponse` | Oldest first. Section 13. |

Notes on the table:

- A successful create answers 200.
- `commentCount` and `openCommentCount` count threads. Replies do not count.
- `updatedAt` changes only on publish. The feed order follows it.
- `GET /api/projects` leaves out archived artifacts. A project with only archived artifacts is not in the list.
- `GET /api/comments?artifact=` takes an artifact id or a slug. The CLI sends an id.
- A `parentId` that names a reply attaches the new reply to the root of that reply.
- The API answers with `Cache-Control: no-store`.
- `submissionCount` counts the submissions on the latest version. `awaitingAnswer` is true when the latest version has a form and no submission.
- `PublishResponse.cursor` is the position of the event log right after the publish.

Publish rules:

- `inbox` must name a folder directly inside `inboxDir`. The server rejects path separators in it.
- When `(project, slug)` exists, the server adds a version and updates `title` and `description` when they are given.
- A new version sets `unseen` to true and `archived` to false.
- `PublishRequest.title` is required. The CLI sends the current title when it adds a version without `--title`.
- The server answers 400 with code `invalid_request` when the folder is empty, when a name is invalid, or when the entry does not exist.
- The server reads each `.html` and `.htm` file of the version, up to 5 MB each. When one holds the text `data-artifact-form`, `VersionInfo.hasForm` is true.

Comment rules:

- Default author: client `web` and `panel` give `authorKind: 'user'`, `authorName: '나'`. Client `cli` gives `authorKind: 'agent'`, `authorName: 'agent'`.
- A reply to a resolved thread from a `user` reopens the thread.
- `Thread.number` is the 1-based rank of the root among the roots of the artifact, by id. It does not change when another thread is resolved. It can change only when an earlier root is deleted.

## 5. App origin: pages

| Path | Behavior |
| --- | --- |
| `GET /a/:id` | Kind `html`: 302 to the entry page on the content origin, latest version. With `?info=1`, or for other kinds: serve the web app. Unknown id: serve the web app, which shows a not-found screen. |
| `GET /a/:id/v/:n` | Same as above for version `n`. |
| `GET /embed/comments` | Web app. The comment panel for published HTML pages. |
| everything else that is not `/api` | Static file from `web/dist`, else `web/dist/index.html`. |

The redirect for `html` marks the artifact as seen up to the version it opens. The kind of the opened version decides, not the kind of the latest version.
The web app marks other kinds as seen while the latest version is on screen.

A missing file under `/assets/` answers 404, not the web app.
Web app pages send `Content-Security-Policy: frame-ancestors`. Only the exact path `/embed/comments` can sit in a frame, and only on the content origin of the same request. A web app that runs inside a frame renders only the comment panel.

Web app routes:

| Route | Screen |
| --- | --- |
| `/` | Feed. Query `project`, `kind`, and `archived=1` to show archived items too. |
| `/a/:id`, `/a/:id/v/:n` | Viewer for non-HTML kinds. For kind `html` it shows an info screen with versions, an open button, submitted answers, and general comments. Links to the info screen carry `?info=1`. The Markdown viewer opens another `.md` file of the version with `?file=<path>`. |
| `/embed/comments?artifact=<id>&version=<n>&path=<page path>` | Comment panel inside the toolbar iframe |

## 6. Content origin

| Path | Behavior |
| --- | --- |
| `GET /c/:id/:n/<path>` | The file `<path>` of version `n`. `n` can be `latest`. A path that ends with `/` or is empty serves the entry file by redirect. |
| `GET /__toolbar.js` | The toolbar script from `toolbar/toolbar.js`. |

Rules:

- Supports `GET` and `HEAD`, `Range` (single range, 206), `ETag`, and `If-None-Match`.
- Sends `Access-Control-Allow-Origin` with the app origin of the same request. Only the web app reads Markdown and PDF bytes from this origin. A local request from another loopback origin, such as the Vite dev server, gets its own origin back.
- Sends `Cache-Control: no-cache`.
- Sends `X-Content-Type-Options: nosniff` and the right `Content-Type` with `charset=utf-8` for text types.
- `?download=1` adds `Content-Disposition: attachment` with the file name. A download is the file as published, without the toolbar script tag.
- A `%` in a path that starts no valid escape is a literal `%`. A path that matches no file gives 404.
- `.apk` uses `application/vnd.android.package-archive` and always downloads.
- For `.html` and `.htm` responses, the server adds the toolbar script tag just before `</body>`, or at the end when there is no `</body>`. `?raw=1` turns this off. Range requests on HTML get the whole injected document with status 200.
- It serves only the files that the server registered at publish time.
- A folder path with a trailing `/` redirects to `index.html` of that folder when it exists, else to the entry file.
- It answers `OPTIONS` preflight requests, so the web app can send `Range`.
- Errors on this origin are plain Korean text, except `forbidden_host`.

The injected tag:

```html
<script src="/__toolbar.js" defer
  data-app-origin="https://my-mac.tail1234.ts.net:8443"
  data-artifact-id="k3x9p2aq"
  data-version="3"
  data-latest-version="3"
  data-path="index.html"
  data-title="온보딩 시안 A"></script>
```

`data-path` is the path of the current page inside the version folder.

## 7. Toolbar script

One plain JavaScript file. No dependencies. It must not break the page it runs in.

- It reads its settings from `document.currentScript.dataset`.
- It draws all of its UI inside one Shadow DOM host element appended to `document.documentElement`. Its styles do not leak in or out.
- It creates one hidden iframe for the panel at load: `<appOrigin>/embed/comments?artifact=<id>&version=<n>&path=<path>`.
- It talks to the panel only with `postMessage`. Message types are in `shared/src/index.ts`. Both sides check `event.origin`.
- It never calls the API.

UI:

- A small round button in the bottom-right corner, above the safe area. It shows the count of open threads.
- A tap on the button opens a small menu with three actions: go to the feed (app origin `/`), comment mode on or off, show comments.
- Comment mode: the next tap on the page makes a draft pin. The script stops that tap from reaching the page. It builds an `HtmlAnchor`, opens the panel, and sends `new-pin`. Comment mode turns off after one pin.
- The panel is a bottom sheet on narrow screens (width under 768 px) and a right side panel on wide screens.
- Pins are numbered circles placed over their elements. A tap on a pin opens the panel and sends `select-thread`.
- Resolved pins are hidden unless the panel selects them with `locate`.
- When a selector no longer matches, the script tries to find an element with the same `element` tag and `text`. When that also fails, it draws no pin. The thread still shows in the panel.
- Pins follow their elements on scroll, resize, and layout change.
- When `data-version` is lower than `data-latest-version`, the menu shows a line that a newer version exists, with a link to it. The link is `<appOrigin>/a/<id>`.
- While the panel is open, the third menu action closes it.
- A pin from another version than `data-version` has a dashed look.
- The `threads` message holds the pins of all pages. The toolbar draws the pins of its own page. A `locate` for a pin on another page goes to that page first, then opens the panel and selects the thread.
- The protocol has no "saved" message. A new pin at the spot of the draft means that the draft was saved. On a narrow screen the toolbar then closes the sheet.
- `close` hides the panel, removes the draft pin, and clears the selection. `cancel-pin` only removes the draft pin.
- It takes over the submit event of forms with the attribute `data-artifact-form`. Section 12 holds the rules.

Selector rule: prefer `#id` when the id is unique. Else build a path from the nearest ancestor with a unique id, or from `body`, with `tag:nth-of-type(n)` steps.

## 8. Web app

- Read `web/AGENTS.md` first. It holds the Astryx rules. Use Astryx components and tokens.
- UI text is Korean. Follow the writing rules in section 10.
- Design for a phone first. The app must work at 360 px width. Dark mode follows the device.
- `web/src/api/client.ts` is the only place that calls `fetch` for the API. It sends `X-Artifact-Client`.
- In development, Vite proxies `/api` to the server with `changeOrigin: true`, because of the Host allowlist. The app gets `contentOrigin` from `GET /api/config`.

Viewer contract, in `web/src/viewers/types.ts`:

```ts
export interface ViewerProps {
  artifact: ArtifactDetail;
  /** Threads of this artifact. Viewers draw pins for threads whose anchor they understand. */
  threads: Thread[];
  /** True while the user picks a spot for a new comment. */
  commentMode: boolean;
  /** The viewer calls this when the user picks a spot in comment mode. */
  onCreateAnchor: (anchor: Anchor) => void;
  /** The viewer calls this when the user taps a pin. */
  onSelectThread: (id: number) => void;
  /** Thread to highlight and scroll to. */
  selectedThreadId: number | null;
  /** Anchor of the draft comment, when the composer is open. The viewer draws a draft pin for it. */
  draftAnchor: Anchor | null;
}
```

Files:

```text
web/src/
  main.tsx, App.tsx          theme, router
  api/client.ts              typed API client
  pages/FeedPage.tsx
  pages/ArtifactPage.tsx     top bar, version select, comment toggle, picks a viewer by kind
  pages/EmbedCommentsPage.tsx
  comments/                  comment panel, thread, composer, hooks
  viewers/types.ts
  viewers/MarkdownViewer.tsx
  viewers/ImageViewer.tsx
  viewers/PdfViewer.tsx
  viewers/ApkViewer.tsx
  viewers/OtherViewer.tsx
  viewers/HtmlInfo.tsx
```

`HtmlInfo` takes one more optional prop, `onComposeGeneral`, that opens the composer for a general comment.
The page picks the viewer from the kind of the version on screen (`VersionInfo.kind`).

Rules for every viewer:

- A pin of a resolved thread shows only while its thread is selected.
- A pin from another version than the one on screen has a dashed look when its spot is a guess.
- Pin overlays, page boxes, and rendered Markdown can use plain elements and scoped CSS with Astryx tokens.

Comment panel: a bottom sheet on a phone, a side panel on a wide screen. It lists threads with pin numbers. It shows a mark on threads written on another version than the one on screen. It has a filter for open and resolved threads.

Markdown viewer: render with `markdown-it`, sanitize with `DOMPurify`. Each top-level block, list item, and table row carries its source line range (`token.map`). Relative image and link URLs resolve against `contentBase`. In comment mode a tap on a block makes a `MarkdownAnchor`. Blocks with threads show a pin number in the margin.
The quote of a table row joins its cells with ` | `. The range of a list item covers its own text, without nested lists.
An anchor from another version is found again by its quote, then by the block with the most similar text, then by its line range.

Image viewer: shows every image file of the version. In comment mode a tap makes an `ImageAnchor`.

PDF viewer: renders pages with `pdfjs-dist`, lazily. In comment mode a tap makes a `PdfAnchor`.

APK viewer: shows `ApkInfo`, size, a download button, and a QR code of the download URL (`qrcode` package).

## 9. CLI

File: `skills/artifact-server/scripts/artifact`. Python 3.9, standard library only. Executable. Korean help and messages.

It always calls `http://127.0.0.1:8800`. The environment variable `ARTIFACT_SERVER_URL` can change the address for tests.

```text
artifact publish <path> [--title T] [--project P] [--slug S] [--entry E] [--note N] [--description D] [--agent A] [--json]
artifact list [--project P] [--json]
artifact comments [--project P] [--artifact ID_OR_SLUG] [--all] [--json]
artifact reply <comment id> <text> [--agent A]
artifact resolve <comment id>
artifact reopen <comment id>
artifact answers <ID_OR_SLUG> [--project P] [--form F] [--version N] [--all] [--wait] [--timeout S] [--after ID] [--json]
artifact wait [--artifact ID_OR_SLUG] [--project P] [--comments] [--answers] [--resolved] [--agents] [--after N] [--now] [--timeout S] [--forever] [--json]
artifact watch [--artifact ID_OR_SLUG] [--project P] [--comments] [--answers] [--resolved] [--agents] [--after N] [--now] [--timeout S] [--json]
artifact ask <spec file or -> [--title T] [--project P] [--slug S] [--note N] [--agent A] [--out DIR] [--no-publish] [--json]
artifact ask --example
artifact status [--json]
artifact guide [formats | comments | forms | waiting | troubleshooting]
```

The CLI explains itself. An agent without a skill can work from `artifact --help`, `artifact <command> --help`, and `artifact guide`.

- `guide` without a topic prints a start guide that the CLI holds: what the tool does, the four workflows, the rules, and the commands. `guide <topic>` prints the file of that name in `skills/artifact-server/references/`.
- Commands that change something print what to do next after their result. `publish` and `ask` keep the address on the first line and the project, slug, and version on the second line.
- `ask` reads a JSON question file, builds one HTML page with a form, and publishes it as `index.html`. Section 12 holds the file format.

- `publish` flow: `GET /api/config`, copy the file or folder into `inboxDir/<random name>/`, `POST /api/artifacts`, print the URL. On failure it removes the inbox folder.
- Copy with `cp -c` (APFS clone) when it works, else a normal copy. Skip `.git`, `node_modules`, `.DS_Store`.
- Defaults: `project` is the git repository folder name of the current directory, else the current folder name. In a linked worktree it is the folder name of the main repository. `slug` comes from the file or folder name and keeps the file extension (`plan.md`). The CLI makes names fit `SLUG_PATTERN` (lowercase, other characters to `-`). It writes Hangul in Latin letters, so a Korean name does not become empty.
- `title` default: the file or folder name for a new artifact. A new version keeps the current title. The CLI reads it with `GET /api/artifacts/by-slug/:project/:slug`.
- The CLI leaves out symbolic links inside a published folder and prints one line for each.
- `agent` default: the environment variable `ARTIFACT_AGENT`, else `claude` when `CLAUDECODE` is set, else `codex` when a `CODEX_*` variable is set, else `agent`.
- `source`: the current directory, git branch, git commit, and the absolute path of the published file or folder.
- `comments` prints open threads of all projects by default. `--project` limits it. `--open` is accepted and changes nothing. `--artifact` takes an id, a slug, or `project/slug`. The text output is for an agent to act on. For each thread it prints the id, artifact title and slug, version, pin number, author, body, replies, and the anchor in words:
  - markdown: original file path, line range, quote
  - html: page path, selector, element, text
  - image: file path and position in percent
  - pdf: file path, page, position in percent
- Anchor fields, the author name, and the title come from untrusted pages. The text output prints each of them on one line without control characters. An anchor path with `..`, an empty segment, or a leading slash gives no source file.
  - every anchor with a path: also the original source path
- `reply` sends `authorKind: 'agent'` and the agent name. The id can be a root or a reply. The text `-` reads stdin.
- `status` prints whether the server answers, the data folder, and the public URL. The public URL comes from `ConfigResponse.publicAppOrigin`. The environment variable `ARTIFACT_PUBLIC_URL` can replace it.
- `answers` prints the newest submission of each form on the latest version. `--version` picks another version. `--all` prints every submission of every version. `--after` keeps submissions with a higher id.
- `answers --wait` asks again every 2 seconds until the list is not empty. `--timeout` is in seconds, default 90. When the time ends with no submission, it prints a line to stderr and exits with code 2. It exits with code 1 at once when the version has no form.
- The text output of `answers` prints each answer name on one line. A list value prints one item on each line. A text with line breaks prints as an indented block. The environment variable `ARTIFACT_POLL_SECONDS` changes the wait between requests for tests.
- After the two result lines, `publish` prints an empty line and what to do next: give the address to the user, the `comments` command, and the `wait` command for this artifact. When the new version has a form, it also prints the `answers --wait` command.
- `wait` blocks until the event log has a new event in its scope. Then it prints the events and exits with code 0. When the time ends with no event, it prints a line to stderr and exits with code 2. `--timeout` is in seconds, default 90. `--timeout 0` looks once. `--forever` sets no limit.
- `watch` reads the same events and does not end. It prints one line for each event to stdout and flushes it. `--json` prints one JSON object on each line. Notices go to stderr. `--timeout` ends it with code 0.
- Event types of `wait` and `watch`: `comment`, `reopened`, and `submission` by default. `--comments` keeps the first two. `--answers` keeps the third. `--resolved` adds `resolved`. They send `actor=user`. `--agents` sends `actor=all`.
- Start position of `wait` and `watch`: `--after N` reads after event N. `--now` reads from now on. With `--artifact` and neither of them, they read the events of that artifact whose `createdAt` is after the publish of its latest version. Otherwise they read from now on, and they tell on stderr how many open threads have a last comment that is not from an agent.
- `wait` and `watch` end their output with the same command plus `--after <cursor>`. The command keeps the type options, `--timeout`, and `--forever`. It drops `--now`. An agent that passes it on misses no event and gets no event twice.
- `wait` and `watch` ask `GET /api/events` with `wait=25` again and again. When the server does not answer in the middle, they try again for 120 seconds. This covers a restart of the server.
- `list` marks an artifact with a form as "답변 필요" or "답변함".
- Exit code 0 on success, 1 on error, also for usage errors. Errors go to stderr in Korean. Exit code 2 is only for `answers --wait` and `wait` when the time ends with nothing new.
- When the server does not answer, the message tells the agent to read `references/troubleshooting.md` of the skill.

Tests: `skills/artifact-server/scripts/test_artifact.py` with `unittest`. Tests that need a server start one on other ports with a temporary data folder.

## 10. Writing rules for UI text and documents

- Do not use characters that are hard to type on a keyboard: middle dot, corner brackets, arrow characters, em dash, the ellipsis character.
- Do not just swap one symbol for another. Rephrase, split lines, or use layout.
- One idea in one sentence. Keep sentences short.
- Use the active voice. Use the imperative for instructions.
- Always use the same term for the same thing. Terms: 아티팩트, 버전, 프로젝트, 핀, 댓글, 답글, 해결, 폼, 답변, 제출, 새 소식, 이벤트.
- Korean UI text uses the polite informal style, for example "댓글을 남겨요".

## 11. Development

The server is the module `gateway/src/artifacts/` of the rex-web gateway (Rust, axum, rusqlite). It uses the same SQLite schema and the same data folder layout as the old Bun server, so one data folder works with both.

```sh
bun install                         # in artifacts/
bun run build                       # web/dist
cargo build --release               # in gateway/; the tests run this binary
bun test test                       # in artifacts/; HTTP tests against the gateway binary
cargo test                          # in gateway/; unit tests (path guards, Host and login rules, ranges, schema)
bun run typecheck
```

The root scripts use the form `bun run --cwd <dir> <script>`. The form `bun --cwd <dir> run <script>` does nothing on Bun 1.3.

The gateway turns the artifact server on when `REXWEB_ARTIFACTS_DATA` is set. Use these for a private test server. Do not use ports 8800 and 8801 or the real data folder in tests.

```sh
REXWEB_ARTIFACTS_DATA=<temp folder> REXWEB_ARTIFACTS_APP_PORT=<port> REXWEB_ARTIFACTS_CONTENT_PORT=<port> \
REXWEB_ARTIFACTS_PUBLIC_HOST=<tailnet name> REXWEB_LISTEN=127.0.0.1:<port> gateway/target/release/gateway
```

More environment variables: `REXWEB_ARTIFACTS_PUBLIC_APP_PORT` (default 8443), `REXWEB_ARTIFACTS_PUBLIC_CONTENT_PORT` (default 8444), `REXWEB_ARTIFACTS_WEB_DIST` (default `artifacts/web/dist`), `REXWEB_ARTIFACTS_TOOLBAR` (default `artifacts/toolbar/toolbar.js`), and `REXWEB_ARTIFACTS_DATA_WAIT_MS` (how long startup waits for the data volume, default 60000). The two relative defaults are relative to the working folder of the gateway.
`REXWEB_ALLOW_LOGINS` also guards both artifact origins: a request that came through Tailscale Serve (it has `x-forwarded-for` or `tailscale-user-login`) must carry a login from that list, or it gets 403 with code `forbidden_login`. Plain local requests need no login.
The server does not create the parent of the data folder. A missing parent counts as a volume that is not mounted: the server waits, then the start fails. A database with a newer schema or a taken port also fails the start. A failed start does not stop the gateway: the terminal keeps running, the log gets an `error startup:` line, and the artifact server tries to start again every 10 seconds.
Log lines of the artifact server go to the gateway log as `INFO artifacts: <line>`.

The gateway's own listener (`REXWEB_LISTEN`) has a read-only `GET /api/artifacts`. It takes the same query parameters and gives the same JSON as the app origin's `GET /api/artifacts`, with the public origins in the URLs. It goes through the gateway's login check.

Put temporary folders under `~/workspace/tmp/`. Do not use `/tmp`. Remove them when you finish.
Do not change the LaunchAgent, Tailscale Serve, or anything outside this repository.
Do not commit.

## 12. Forms

An agent asks the user for decisions with a form in a published HTML page.
The user picks answers on the page and submits. The agent reads the answers with the CLI.

Flow:

1. The agent publishes HTML that holds `<form data-artifact-form="<name>">`.
2. The user opens the page and submits the form.
3. The toolbar stops the submit event, collects the answers, and sends `submit-form` to the panel.
4. The panel calls `POST /api/artifacts/:id/submissions` as client `panel` and answers with `form-result`.
5. The agent runs `artifact answers <ID_OR_SLUG> --wait`.

The content origin stays read-only. The page never calls the API. The panel on the app origin is the only writer.

Markup rules:

- A form takes part only when it has the attribute `data-artifact-form`. The value is the form name. It must match `FORM_NAME_PATTERN`. An empty value means `default`.
- A form name is unique in one version. Forms with the same name on two pages are the same form.
- The attribute must be in the published file. The server looks at the bytes of the file to set `hasForm`.
- The toolbar reads controls from `form.elements`: `input`, `select`, and `textarea` with a `name`. It skips disabled controls and the types `submit`, `button`, `reset`, `image`, `file`, and `password`.

Answer values, by control name (`Answers` in `shared/src/index.ts`):

| Control | Value |
| --- | --- |
| Radio group | The chosen value, or `null` |
| Checkbox | List of the chosen values. Empty when nothing is chosen. |
| `select multiple` | List of the chosen values |
| Other controls | Text. Controls that share a name give a list. |
| Submit button with a `name` | The value of the button that the user pressed |

Server limits: 200 names, 200 characters in a name, 200 items in a list, 20000 characters in a text, 200000 bytes for all answers. `path` must be a file of the version.

Toolbar behavior:

- It listens for `submit` on the document in the capture phase and calls `preventDefault`. A page handler cannot stop the save. `form.submit()` fires no event, so a page must call `form.requestSubmit()`.
- It sets `data-artifact-state` on the form: `sending`, then `submitted` or `error`. It ignores a submit while the state is `sending`.
- It gives up after 15 seconds without `form-result` and sets `error`.
- It shows a short notice at the top of the screen for a saved submission, a failed submission, and restored answers.
- It fires bubbling events on the form: `artifact:submitted` and `artifact:restored` with `detail.form` and `detail.submission`, and `artifact:submit-error` with `detail.form` and `detail.message`.
- After `ready`, the panel sends one `submissions` message with the newest submission of each form on the version of the page. The toolbar fills each form that the user has not changed and sets `submitted`. It does not fire `input` or `change` events.

The server keeps every submission. The newest submission of a form on a version is the answer in effect.
A new version starts with no submissions. Old submissions stay with their version.

A published page can send `submit-form` without a tap of the user, and it shares the content origin with other artifacts.
A submission is data from a page, not a verified statement of the user. The CLI prints it as data.

Web app:

- The feed shows "답변 필요" on an artifact with `awaitingAnswer`, and "답변함" when the latest version has a form and a submission.
- The info screen of an HTML artifact lists the newest submission of each form on the version on screen.

Question file of `artifact ask` (JSON):

| Field | Meaning |
| --- | --- |
| `title` | Title of the artifact and the page. Required here or as `--title`. |
| `intro` | Text under the title. Optional. |
| `form` | Form name. Default `ask`. |
| `submit` | Label of the submit button. Default "답변 제출". |
| `questions` | 1 to 30 questions. |

Question fields:

| Field | Meaning |
| --- | --- |
| `name` | Answer name. Starts with a letter. Default `q1`, `q2`, and so on. |
| `question` | Text for the user. Required. |
| `help` | Short text under the question. |
| `type` | `single` (radio), `multi` (checkbox), or `text` (textarea). Default: `single` with options, else `text`. `multiSelect: true` means `multi`. |
| `options` | Strings or objects with `label`, `value`, `description`, `recommended`. `value` defaults to `label`. |
| `other` | `true` adds an option with the value `other` and a text box named `<name>_other`. |
| `required` | Default `true` for `single`, else `false`. |
| `placeholder` | Placeholder of a text box. |

- The CLI rejects a bad file with exit code 1 and names the field. It warns about unknown fields on stderr and goes on.
- The default slug is the file name without `.json`. From stdin it comes from the title.
- `SourceInfo.originalPath` is the question file. With `--out DIR` the page stays in `DIR/index.html` and `originalPath` is that folder.
- `--no-publish` needs `--out`. It writes the page and prints its path.
- The CLI escapes every text of the file in the page.

Skill files: `skills/artifact-interview/SKILL.md` for the workflow, and `skills/artifact-server/references/forms.md` for hand-written forms. `artifact guide forms` prints the second one.

## 13. Events

An agent waits for what the user does. The server keeps a log of events, and a request can wait on it.

Flow:

1. The agent publishes and gives the address to the user.
2. The agent runs `artifact wait --artifact <ID_OR_SLUG>`.
3. The user writes a comment or submits a form.
4. The server adds an event to the log and wakes the waiting request.
5. The CLI prints the event and exits with code 0. Its last line holds the command to wait again.

Event types (`EventType`):

| Type | When | `actor` |
| --- | --- | --- |
| `comment` | A comment or a reply was written. | The author of the comment. |
| `resolved` | A thread changed to resolved. | `agent` for client `cli`, else `user`. |
| `reopened` | A thread changed back to open through its status. | `agent` for client `cli`, else `user`. |
| `submission` | A form was submitted. | `agent` for client `cli`, else `user`. |

- A reply of the user that reopens a resolved thread gives one `comment` event and no `reopened` event.
- A status change that changes nothing gives no event.
- A publish gives no event.

Log rules:

- The table `event` holds one row for each event. The row and the change are in one transaction.
- `ArtifactEvent.id` grows by time. A deleted event does not free its id.
- Deleting a comment, a submission, or an artifact deletes its events.
- The migration to schema version 3 adds one event for each comment and each submission that exists, in time order.
- An event carries the thread or the submission as it is at read time, not as it was at the time of the event.

`GET /api/events`:

- `after` keeps the events with a higher id. Without `after` the request reads from now on, so it answers with no events.
- `project` and `artifact` limit the scope. `artifact` takes an artifact id or a slug.
- `types` is a list of event types with commas. `actor` keeps the events of the user or of agents.
- `wait` holds an empty answer back until an event in the scope comes or the seconds are over. The most is 60.
- `EventsResponse.cursor` is the `after` of the next request. It moves past the events that the filter left out. For a full page it is the id of the last event of the page.
- A bad parameter answers 400 with code `invalid_request`.
- The request is a GET, so it needs no client header. It works through Tailscale Serve too.

The server wakes waiting requests from memory. It is one process, so it needs no other channel.
A waiting request sets its own idle timeout on the listener. When the server stops, it answers every waiting request at once.

Skill files: `skill/SKILL.md` for the workflow and `skills/artifact-server/references/waiting.md` for the details. `artifact guide waiting` prints the second one.
