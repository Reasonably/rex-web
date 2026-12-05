// Test helpers. Each test server is the release gateway binary
// (gateway/target/release/gateway) with the artifact server turned on, a temp
// data folder, and free loopback ports. Build it first: cargo build --release
// in gateway/. GATEWAY_BIN can point at another binary.

import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Subprocess } from 'bun';
import type { PublishRequest, PublishResponse } from '@artifact-server/shared';

export const PUBLIC_HOST = 'macmini.example.ts.net';
export const PUBLIC_APP = `https://${PUBLIC_HOST}:8443`;
export const PUBLIC_CONTENT = `https://${PUBLIC_HOST}:8444`;
/** The login that REXWEB_ALLOW_LOGINS lets in. */
export const ALLOWED_LOGIN = 'user@example.com';

export const GATEWAY_BIN = process.env.GATEWAY_BIN ?? resolve(import.meta.dir, '../../gateway/target/release/gateway');

/** Temp folders go to the external SSD when it is there. Set ARTIFACT_TEST_TMP to choose another place. */
function tempRoot(): string {
  const fromEnv = process.env.ARTIFACT_TEST_TMP;
  if (fromEnv) {
    mkdirSync(fromEnv, { recursive: true });
    return fromEnv;
  }
  const workspace = join(homedir(), 'workspace/tmp');
  return existsSync(workspace) ? workspace : tmpdir();
}

export function makeTempDir(): string {
  return mkdtempSync(join(tempRoot(), 'artifact-gateway-test-'));
}

/** A loopback port that is free now. */
export function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => done(port));
    });
  });
}

export interface GatewayOptions {
  /** Default: <root>/data. */
  dataDir?: string;
  /** REXWEB_ARTIFACTS_DATA_WAIT_MS. Default 0. */
  dataWaitMs?: number;
  /** Leave REXWEB_ARTIFACTS_DATA unset: the artifact server is off. */
  disabled?: boolean;
  /** REXWEB_ALLOW_LOGINS. Default: ALLOWED_LOGIN. */
  allowLogins?: string;
}

/** The facts the tests used to read from the Bun server object. */
export interface ServerInfo {
  config: {
    appPort: number;
    contentPort: number;
    terminalPort: number;
    publicHost: string;
    dataDir: string;
    webDist: string;
    toolbarFile: string;
  };
  appUrl: string;
  contentUrl: string;
  /** The terminal listener (REXWEB_LISTEN). */
  terminalUrl: string;
  dbFile: string;
  proc: Subprocess;
}

export interface Gateway {
  server: ServerInfo;
  /** Lines the artifact server wrote, without the time and level. */
  readonly logs: string[];
  /** Everything the process wrote. */
  output: () => string;
  /** Waits for the process to end and returns its exit code. */
  exited: () => Promise<number>;
  kill: () => Promise<void>;
}

/** Starts the gateway binary in `root`. Does not wait for it to be ready. */
export async function spawnGateway(root: string, options: GatewayOptions = {}): Promise<Gateway> {
  const dataDir = options.dataDir ?? join(root, 'data');
  const webDist = join(root, 'web-dist');
  const toolbarFile = join(root, 'toolbar.js');
  const [appPort, contentPort, terminalPort] = [await freePort(), await freePort(), await freePort()];
  const logFile = join(root, `gateway-${appPort}.log`);
  writeFileSync(logFile, '');
  const env: Record<string, string> = {
    HOME: process.env.HOME ?? homedir(),
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    RUST_LOG: 'info',
    REXWEB_LISTEN: `127.0.0.1:${terminalPort}`,
    REXWEB_REX_SOCKET: join(root, 'no-rex.sock'),
    REXWEB_SCREEN_SOCKET: join(root, 'no-screen.sock'),
    REXWEB_UPLOAD_DIR: join(root, 'uploads'),
    REXWEB_WEB_DIR: join(root, 'terminal-web'),
    REXWEB_ALLOW_LOGINS: options.allowLogins ?? ALLOWED_LOGIN,
  };
  if (!options.disabled) {
    Object.assign(env, {
      REXWEB_ARTIFACTS_DATA: dataDir,
      REXWEB_ARTIFACTS_APP_PORT: String(appPort),
      REXWEB_ARTIFACTS_CONTENT_PORT: String(contentPort),
      REXWEB_ARTIFACTS_PUBLIC_HOST: PUBLIC_HOST,
      REXWEB_ARTIFACTS_PUBLIC_APP_PORT: '8443',
      REXWEB_ARTIFACTS_PUBLIC_CONTENT_PORT: '8444',
      REXWEB_ARTIFACTS_WEB_DIST: webDist,
      REXWEB_ARTIFACTS_TOOLBAR: toolbarFile,
      REXWEB_ARTIFACTS_DATA_WAIT_MS: String(options.dataWaitMs ?? 0),
    });
  }
  // The log goes to a file, so a test can read the lines of a request as soon as its response is in.
  const errFile = `${logFile}.err`;
  writeFileSync(errFile, '');
  const proc = Bun.spawn([GATEWAY_BIN], { cwd: root, env, stdout: Bun.file(logFile), stderr: Bun.file(errFile), stdin: 'ignore' });
  const output = () => readFileSync(logFile, 'utf8') + readFileSync(errFile, 'utf8');
  return {
    server: {
      config: { appPort, contentPort, terminalPort, publicHost: PUBLIC_HOST, dataDir, webDist, toolbarFile },
      appUrl: `http://127.0.0.1:${appPort}`,
      contentUrl: `http://127.0.0.1:${contentPort}`,
      terminalUrl: `http://127.0.0.1:${terminalPort}`,
      dbFile: join(dataDir, 'db.sqlite'),
      proc,
    },
    get logs() {
      const lines: string[] = [];
      for (const line of output().split('\n')) {
        const at = line.indexOf(' artifacts: ');
        if (at !== -1) lines.push(line.slice(at + ' artifacts: '.length));
      }
      return lines;
    },
    output,
    exited: () => proc.exited,
    async kill() {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGTERM');
      await proc.exited;
    },
  };
}

/** Waits until `url` answers, or fails when the process ends first. */
export async function waitReady(gateway: Gateway, url: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (gateway.server.proc.exitCode !== null) {
      throw new Error(`gateway exited with ${gateway.server.proc.exitCode}:\n${gateway.output()}`);
    }
    try {
      const res = await fetch(url);
      await res.arrayBuffer();
      return;
    } catch {
      // Not listening yet.
    }
    if (Date.now() > deadline) throw new Error(`gateway did not start:\n${gateway.output()}`);
    await Bun.sleep(25);
  }
}

/** Opens db.sqlite of a running server read-only. Close it after use. */
export function openDb(file: string, readonly = true): Database {
  return readonly ? new Database(file, { readonly: true }) : new Database(file);
}

/** One value from the database of a running server. */
export function queryOne<T>(file: string, sql: string, ...params: (string | number)[]): T {
  const db = openDb(file);
  try {
    return db.query(sql).get(...params) as T;
  } finally {
    db.close();
  }
}

export interface TestServer {
  server: ServerInfo;
  root: string;
  dataDir: string;
  inboxDir: string;
  readonly logs: string[];
  app: string;
  content: string;
  /** JSON request to the app origin as the given client. */
  api: (method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<Response>;
  /** Same request as it arrives through Tailscale Serve from an allowed login. */
  remoteApi: (method: string, path: string, body?: unknown) => Promise<Response>;
  /** Creates inbox/<name> with the given files. Returns the name. */
  makeInbox: (files: Record<string, string | Uint8Array>) => string;
  publish: (files: Record<string, string | Uint8Array>, fields?: Partial<PublishRequest>) => Promise<PublishResponse>;
  /** Stops the process and removes the temp folder. */
  stop: () => Promise<void>;
  /** Stops the process and keeps the temp folder. */
  kill: () => Promise<void>;
}

export interface StartOptions extends GatewayOptions {
  /** Reuse this folder instead of a new temp folder. */
  root?: string;
  /** Runs before the process starts, for example to seed the data folder. */
  prepare?: (root: string, dataDir: string) => void;
}

export function writeFiles(folder: string, files: Record<string, string | Uint8Array>): void {
  for (const [path, data] of Object.entries(files)) {
    const full = join(folder, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, data);
  }
}

export const REMOTE_HEADERS = {
  Host: `${PUBLIC_HOST}:8443`,
  'x-forwarded-for': '100.64.0.7',
  'x-forwarded-proto': 'https',
  'tailscale-user-login': ALLOWED_LOGIN,
};

export async function startTestServer(options: StartOptions = {}): Promise<TestServer> {
  const root = options.root ?? makeTempDir();
  const dataDir = options.dataDir ?? join(root, 'data');
  writeFiles(join(root, 'web-dist'), {
    'index.html': '<!doctype html><title>web app</title>',
    'assets/app-abc123.js': 'console.log("app")',
  });
  writeFileSync(join(root, 'toolbar.js'), '/* toolbar */');
  options.prepare?.(root, dataDir);
  const gateway = await spawnGateway(root, options);
  const { server } = gateway;
  try {
    await waitReady(gateway, `${server.appUrl}/api/stats`);
  } catch (err) {
    await gateway.kill();
    throw err;
  }
  const inboxDir = join(dataDir, 'inbox');
  let counter = 0;

  const api: TestServer['api'] = (method, path, body, headers = {}) =>
    fetch(`${server.appUrl}${path}`, {
      method,
      redirect: 'manual',
      headers: {
        ...(method === 'GET' ? {} : { 'X-Artifact-Client': 'web' }),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const remoteApi: TestServer['remoteApi'] = (method, path, body) => api(method, path, body, REMOTE_HEADERS);

  const makeInbox: TestServer['makeInbox'] = (files) => {
    counter += 1;
    const name = `in-${counter}`;
    mkdirSync(join(inboxDir, name));
    writeFiles(join(inboxDir, name), files);
    return name;
  };

  const publish: TestServer['publish'] = async (files, fields = {}) => {
    const inbox = makeInbox(files);
    const res = await api(
      'POST',
      '/api/artifacts',
      { inbox, project: 'demo', slug: 'doc', title: '문서', ...fields },
      { 'X-Artifact-Client': 'cli' },
    );
    if (res.status !== 200) throw new Error(`publish failed: ${res.status} ${await res.text()}`);
    return (await res.json()) as PublishResponse;
  };

  return {
    server,
    root,
    dataDir,
    inboxDir,
    get logs() {
      return gateway.logs;
    },
    app: server.appUrl,
    content: server.contentUrl,
    api,
    remoteApi,
    makeInbox,
    publish,
    async stop() {
      await gateway.kill();
      rmSync(root, { recursive: true, force: true });
    },
    kill: () => gateway.kill(),
  };
}

export interface RawResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/** Sends a request line as written. fetch would normalize "..", so traversal tests need this. */
export function rawRequest(origin: string, requestLine: string, headers: Record<string, string> = {}): Promise<RawResponse> {
  const url = new URL(origin);
  const lines = [requestLine, `Host: ${url.host}`, 'Connection: close'];
  for (const [name, value] of Object.entries(headers)) lines.push(`${name}: ${value}`);
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const socket = connect(Number(url.port), url.hostname, () => {
      socket.write(`${lines.join('\r\n')}\r\n\r\n`);
    });
    socket.on('data', (chunk) => chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk));
    socket.on('error', reject);
    socket.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const split = text.indexOf('\r\n\r\n');
      const [statusLine = '', ...headerLines] = text.slice(0, split === -1 ? text.length : split).split('\r\n');
      const parsed: Record<string, string> = {};
      for (const line of headerLines) {
        const colon = line.indexOf(':');
        if (colon > 0) parsed[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim();
      }
      resolve({ status: Number(statusLine.split(' ')[1]), headers: parsed, body: split === -1 ? '' : text.slice(split + 4) });
    });
  });
}
