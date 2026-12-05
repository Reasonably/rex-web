// Changed for the gateway: the Bun version called startServer() and server
// internals in the same process. Here each case starts the gateway binary.
// Dropped (moved to cargo tests in gateway/src/artifacts/, because they called
// Bun server functions directly):
//   units > isSafeRelPath, resolveFileInside, pickEntry   -> storage::tests
//   units > kinds and MIME types                          -> kinds::tests
//   units > parseRange                                    -> http::tests::ranges
//   units > parseBadging, readApkInfo never throws        -> apk::tests
// Also dropped: the check of PRAGMA foreign_keys (a per-connection setting that
// another process cannot read; db::tests checks it) and of the listener host
// name objects (the gateway binds 127.0.0.1; the test below checks the ports).
import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ArtifactDetail, PublishResponse } from '@artifact-server/shared';
import { makeTempDir, queryOne, spawnGateway, startTestServer, type TestServer } from './helpers.ts';

const SCHEMA_VERSION = 3;
const roots: string[] = [];
const servers: TestServer[] = [];

function tempRoot(): string {
  const root = makeTempDir();
  roots.push(root);
  return root;
}

afterEach(async () => {
  for (const server of servers.splice(0)) await server.kill();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function outputContains(gateway: { output: () => string }, text: string): Promise<void> {
  for (let i = 0; i < 50 && !gateway.output().includes(text); i++) await Bun.sleep(100);
  expect(gateway.output()).toContain(text);
}

describe('startup', () => {
  test('creates the data folders and the database', async () => {
    const root = tempRoot();
    const server = await startTestServer({ root });
    servers.push(server);
    for (const name of ['artifacts', 'inbox', 'db.sqlite']) {
      expect(existsSync(join(root, 'data', name))).toBe(true);
    }
    expect(server.server.config.appPort).toBeGreaterThan(0);
    expect(server.server.config.contentPort).toBeGreaterThan(0);
    expect(server.server.config.appPort).not.toBe(server.server.config.contentPort);

    const pragma = (name: string) => queryOne<Record<string, unknown>>(server.server.dbFile, `PRAGMA ${name}`);
    expect(pragma('journal_mode')).toEqual({ journal_mode: 'wal' });
    expect(pragma('user_version')).toEqual({ user_version: SCHEMA_VERSION });
  });

  test('fails when the parent of the data folder is missing', async () => {
    const root = tempRoot();
    const gateway = await spawnGateway(root, { dataDir: join(root, 'not-mounted/data'), dataWaitMs: 0 });
    // The terminal keeps running; the artifact server logs the error and tries again later.
    await outputContains(gateway, '데이터 폴더');
    expect(gateway.server.proc.exitCode).toBeNull();
    await gateway.kill();
    expect(existsSync(join(root, 'not-mounted'))).toBe(false);
  });

  test('waits for a volume that appears late', async () => {
    const root = tempRoot();
    setTimeout(() => mkdirSync(join(root, 'late-volume')), 200);
    const server = await startTestServer({ root, dataDir: join(root, 'late-volume/data'), dataWaitMs: 5000 });
    servers.push(server);
    expect(existsSync(join(root, 'late-volume/data/inbox'))).toBe(true);
    expect(server.logs.some((line) => line.startsWith('startup waiting for data folder'))).toBe(true);
  });

  test('removes inbox folders older than one day', async () => {
    const root = tempRoot();
    const inbox = join(root, 'data/inbox');
    const server = await startTestServer({
      root,
      prepare: () => {
        mkdirSync(join(inbox, 'old/sub'), { recursive: true });
        mkdirSync(join(inbox, 'fresh'), { recursive: true });
        writeFileSync(join(inbox, 'old/sub/a.txt'), 'x');
        writeFileSync(join(inbox, 'fresh/a.txt'), 'x');
        writeFileSync(join(inbox, 'old-file.txt'), 'x');
        const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
        utimesSync(join(inbox, 'old'), twoDaysAgo, twoDaysAgo);
        utimesSync(join(inbox, 'old-file.txt'), twoDaysAgo, twoDaysAgo);
        const almostOneDay = new Date(Date.now() - 23 * 60 * 60 * 1000);
        utimesSync(join(inbox, 'fresh'), almostOneDay, almostOneDay);
      },
    });
    servers.push(server);
    expect(existsSync(join(inbox, 'old'))).toBe(false);
    expect(existsSync(join(inbox, 'old-file.txt'))).toBe(false);
    expect(existsSync(join(inbox, 'fresh/a.txt'))).toBe(true);
    expect(server.logs).toContain('inbox removed old folder old');
  });

  test('empties trash at startup', async () => {
    const root = tempRoot();
    const server = await startTestServer({
      root,
      prepare: (_root, dataDir) => {
        mkdirSync(join(dataDir, 'trash/123-old/v1'), { recursive: true });
        writeFileSync(join(dataDir, 'trash/123-old/v1/a.txt'), 'x');
      },
    });
    servers.push(server);
    expect(readdirSync(join(root, 'data/trash'))).toEqual([]);
  });

  test('data survives a restart', async () => {
    const root = tempRoot();
    const first = await startTestServer({ root });
    mkdirSync(join(root, 'data/inbox/one'));
    writeFileSync(join(root, 'data/inbox/one/a.md'), '# a');
    const res = await fetch(`${first.app}/api/artifacts`, {
      method: 'POST',
      headers: { 'X-Artifact-Client': 'cli' },
      body: JSON.stringify({ inbox: 'one', project: 'p', slug: 's', title: 't' }),
    });
    expect(res.status).toBe(200);
    await first.kill();

    const second = await startTestServer({ root });
    servers.push(second);
    const detail = (await (await fetch(`${second.app}/api/artifacts/by-slug/p/s`)).json()) as ArtifactDetail;
    expect(detail.files.map((f) => f.path)).toEqual(['a.md']);
    expect(await (await fetch(`${second.content}/c/${detail.id}/1/a.md`)).text()).toBe('# a');
  });

  test('a database from a newer server is refused', async () => {
    const root = tempRoot();
    mkdirSync(join(root, 'data'));
    const db = new Database(join(root, 'data/db.sqlite'));
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    db.close();
    const gateway = await spawnGateway(root);
    await outputContains(gateway, '스키마 버전');
    expect(gateway.server.proc.exitCode).toBeNull();
    await gateway.kill();
  });

  test('without REXWEB_ARTIFACTS_DATA the artifact ports stay closed and the terminal answers 404', async () => {
    const root = tempRoot();
    const gateway = await spawnGateway(root, { disabled: true });
    try {
      const deadline = Date.now() + 10_000;
      let res: Response | null = null;
      while (!res && Date.now() < deadline) {
        res = await fetch(`${gateway.server.terminalUrl}/api/artifacts`, {
          headers: { 'tailscale-user-login': 'user@example.com' },
        }).catch(() => null);
        if (!res) await Bun.sleep(25);
      }
      expect(res?.status).toBe(404);
      expect(await fetch(`${gateway.server.appUrl}/api/stats`).catch(() => null)).toBeNull();
    } finally {
      await gateway.kill();
    }
  });
});

/** Newest aapt2 in the Android SDK, as the gateway looks for it. */
function findAapt2(): string | null {
  const roots = [process.env.ANDROID_HOME, join(homedir(), 'Library/Android/sdk')].filter((r): r is string => !!r);
  for (const root of roots) {
    let versions: string[];
    try {
      versions = readdirSync(join(root, 'build-tools'));
    } catch {
      continue;
    }
    versions.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const version of versions) {
      const candidate = join(root, 'build-tools', version, 'aapt2');
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

describe('apk', () => {
  // Builds a real APK when the Android SDK is there. Skipped on machines without it.
  const sdk = process.env.ANDROID_HOME || join(homedir(), 'Library/Android/sdk');
  const aapt2 = findAapt2();
  const platforms = existsSync(join(sdk, 'platforms')) ? readdirSync(join(sdk, 'platforms')).sort() : [];
  const androidJar = platforms.map((name) => join(sdk, 'platforms', name, 'android.jar')).find((jar) => existsSync(jar));

  test.skipIf(!aapt2 || !androidJar)('publish of a real APK stores ApkInfo', async () => {
    const root = tempRoot();
    writeFileSync(
      join(root, 'AndroidManifest.xml'),
      `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.morirang.probe" android:versionCode="7" android:versionName="0.3.1">
  <uses-sdk android:minSdkVersion="26" android:targetSdkVersion="35"/>
  <application android:label="프로브 앱" android:hasCode="false"/>
</manifest>`,
    );
    const server = await startTestServer({ root });
    servers.push(server);
    mkdirSync(join(root, 'data/inbox/apk'));
    const built = Bun.spawnSync([
      aapt2!,
      'link',
      '-o',
      join(root, 'data/inbox/apk/app-release.apk'),
      '--manifest',
      join(root, 'AndroidManifest.xml'),
      '-I',
      androidJar!,
    ]);
    expect(built.exitCode).toBe(0);
    const res = await fetch(`${server.app}/api/artifacts`, {
      method: 'POST',
      headers: { 'X-Artifact-Client': 'cli' },
      body: JSON.stringify({ inbox: 'apk', project: 'p', slug: 'apk', title: '0.3.1 테스트 빌드' }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as PublishResponse;
    expect(body.artifact.kind).toBe('apk');
    expect(body.version.apk).toEqual({
      packageName: 'com.morirang.probe',
      versionCode: '7',
      versionName: '0.3.1',
      minSdk: '26',
      targetSdk: '35',
      label: '프로브 앱',
    });
    // The download of an APK is an attachment.
    const file = await fetch(`${server.content}/c/${body.artifact.id}/1/app-release.apk`, { method: 'HEAD' });
    expect(file.headers.get('content-disposition')).toStartWith('attachment; filename="app-release.apk"');
  });
});
