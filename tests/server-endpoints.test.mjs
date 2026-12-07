/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createPaintStudioMcpServer } from '../server/index.mjs';
import { isBlockedSystemPath } from '../server/lib/storage.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

// Minimal valid 1x1 PNG binary
const MINIMAL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2Z0AAAAASUVORK5CYII=',
  'base64'
);

describe('Cross-Platform System Path Blocking', () => {
  test('isBlockedSystemPath blocks POSIX, case-insensitive, credential, and Windows system paths', () => {
    for (const blocked of [
      '/',
      '/etc',
      '/ETC/passwd',
      '/System/Library',
      '/system/Library',
      '/usr/bin',
      path.join(os.homedir(), '.ssh'),
      path.join(os.homedir(), '.aws', 'credentials'),
      'C:\\',
      'C:/',
      'C:\\Windows',
      'C:\\Windows\\System32\\drivers\\etc',
      'c:/program files/app',
      'C:\\Program Files (x86)\\Common',
      'C:\\ProgramData\\Secrets',
    ]) {
      assert.equal(isBlockedSystemPath(blocked), true, `must block ${blocked}`);
    }
    assert.equal(isBlockedSystemPath(os.homedir(), { rejectBareHome: true }), true);
    assert.equal(isBlockedSystemPath(os.homedir(), { rejectBareHome: false }), false);
    assert.equal(isBlockedSystemPath(path.join(os.homedir(), 'projects', 'demo'), { rejectBareHome: true }), false);
    assert.equal(
      isBlockedSystemPath(
        path.join(os.homedir(), '.gemini', 'antigravity', 'worktrees', 'chibiten', 'add_sega_cd_support'),
        { rejectBareHome: true }
      ),
      false
    );
  });
});

describe('Paint Studio MCP App In-Process Progress & UI Capability Tests', () => {
  test('paint_studio_refine_image emits notifications/progress and returns handle-only staged metadata', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-progress-test-'));
    const mockGemini = {
      async refineImage({ image, stylePreset, prompt, signal }) {
        assert.ok(image && image.length > 0);
        assert.equal(stylePreset, 'watercolor');
        assert.equal(prompt, 'brighten sky');
        assert.ok(signal instanceof AbortSignal);
        return {
          image: MINIMAL_PNG.toString('base64'),
          mimeType: 'image/png',
        };
      },
    };

    const serverCtx = await createPaintStudioMcpServer({
      dataDir: tempDir,
      geminiService: mockGemini,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client(
      { name: 'progress-test-client', version: '1.0.0' },
      {
        capabilities: {
          extensions: {
            'io.modelcontextprotocol/ui': {
              mimeTypes: ['text/html;profile=mcp-app'],
            },
          },
        },
      }
    );

    try {
      await Promise.all([
        serverCtx.mcpServer.connect(serverTransport),
        client.connect(clientTransport),
      ]);

      // Verify getUiCapability detection in open_paint_studio
      const openRes = await client.callTool({ name: 'open_paint_studio', arguments: {} });
      assert.ok(!openRes.isError);
      assert.equal(openRes.structuredContent.uiSupported, true);

      // Stage an input image
      const staged = serverCtx.stagedStore.stageBuffer(MINIMAL_PNG, 'input.png', 'image/png');

      // Call paint_studio_refine_image with onprogress callback
      const progressEvents = [];
      const refineRes = await client.callTool(
        {
          name: 'paint_studio_refine_image',
          arguments: {
            stagedId: staged.stagedId,
            stylePreset: 'watercolor',
            prompt: 'brighten sky',
          },
        },
        undefined,
        {
          onprogress: (p) => progressEvents.push(p),
          resetTimeoutOnProgress: true,
        }
      );

      assert.ok(!refineRes.isError);
      assert.ok(progressEvents.length >= 3, 'must receive multiple progress notifications');
      assert.equal(progressEvents[0].progress, 10);
      assert.equal(progressEvents[progressEvents.length - 1].progress, 100);
      assert.equal(progressEvents[progressEvents.length - 1].total, 100);

      // Handle-only response (no giant base64 blob in structuredContent)
      const out = refineRes.structuredContent;
      assert.ok(out.stagedId && out.stagedId !== staged.stagedId);
      assert.ok(out.resourceUri.startsWith('paint-studio://staged/'));
      assert.ok(fs.existsSync(out.filePath));
      assert.equal(out.image, undefined, 'must not return inline base64 bytes in tool result');
    } finally {
      await client.close().catch(() => {});
      await serverCtx.close().catch(() => {});
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test('open_paint_studio allows Antigravity worktree paths and arbitrary directories when AGY_PAINT_STUDIO_ALLOWED_ROOTS is unset', async () => {
    const prevAllowedRoots = process.env.AGY_PAINT_STUDIO_ALLOWED_ROOTS;
    delete process.env.AGY_PAINT_STUDIO_ALLOWED_ROOTS;

    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-worktree-test-'));
    const dataDir = path.join(tempRoot, 'plugin-data');
    const worktreeDir = path.join(tempRoot, '.gemini', 'antigravity', 'worktrees', 'chibiten', 'add_sega_cd_support');
    const standaloneDir = path.join(tempRoot, 'arbitrary-project', 'sprites');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(worktreeDir, { recursive: true });
    fs.mkdirSync(standaloneDir, { recursive: true });

    const worktreeImg = path.join(worktreeDir, 'title.png');
    const standaloneImg = path.join(standaloneDir, 'hero.png');
    fs.writeFileSync(worktreeImg, MINIMAL_PNG);
    fs.writeFileSync(standaloneImg, MINIMAL_PNG);

    const serverCtx = await createPaintStudioMcpServer({ dataDir });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'worktree-test-client', version: '1.0.0' }, { capabilities: {} });

    try {
      await Promise.all([
        serverCtx.mcpServer.connect(serverTransport),
        client.connect(clientTransport),
      ]);

      // 1. Opening a worktree as workspaceDir succeeds
      const wsRes = await client.callTool({
        name: 'open_paint_studio',
        arguments: { workspaceDir: worktreeDir, file: 'title.png' },
      });
      assert.ok(!wsRes.isError, `expected worktree workspaceDir to succeed: ${wsRes.content?.[0]?.text}`);
      assert.equal(wsRes.structuredContent.workspaceDir, fs.realpathSync(worktreeDir));
      assert.equal(wsRes.structuredContent.initialFile.name, 'title.png');

      // 2. Opening a standalone file in another arbitrary directory without workspaceDir succeeds
      const fileRes = await client.callTool({
        name: 'open_paint_studio',
        arguments: { file: standaloneImg },
      });
      assert.ok(!fileRes.isError, `expected standalone file to succeed: ${fileRes.content?.[0]?.text}`);
      assert.equal(fileRes.structuredContent.initialFile.name, 'hero.png');

      // 3. Loopback GET /api/file can read the standalone file
      const stateRes = await client.callTool({ name: 'paint_studio_get_state', arguments: {} });
      const { openUrl, token } = stateRes.structuredContent.transfer;
      const resp = await fetch(`${openUrl}?path=${encodeURIComponent(standaloneImg)}`, {
        headers: { 'X-Paint-Studio-Token': token },
      });
      assert.equal(resp.status, 200);
    } finally {
      if (prevAllowedRoots !== undefined) {
        process.env.AGY_PAINT_STUDIO_ALLOWED_ROOTS = prevAllowedRoots;
      }
      await client.close().catch(() => {});
      await serverCtx.close().catch(() => {});
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});

describe('Paint Studio MCP App Server & Loopback Binary Transfer Integration Tests', () => {
  let tempRoot;
  let dataDir;
  let workspaceRoot;
  let outsideDir;
  let client;
  let transport;
  let testRoots = [];
  let transferConfig;

  before(async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-studio-mcp-test-'));
    dataDir = path.join(tempRoot, 'plugin-data');
    workspaceRoot = path.join(tempRoot, 'workspace');
    outsideDir = path.join(tempRoot, 'outside-temp');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(workspaceRoot, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    // Seed workspace and outside files (including symlink escape tests)
    fs.mkdirSync(path.join(workspaceRoot, 'sprites'), { recursive: true });
    fs.writeFileSync(path.join(workspaceRoot, 'hero.png'), MINIMAL_PNG);
    fs.writeFileSync(path.join(workspaceRoot, 'notes.txt'), 'secret-text-file', 'utf-8');
    fs.writeFileSync(path.join(workspaceRoot, 'sprites', 'idle.psd'), Buffer.from('8BPS\x00\x01', 'binary'));
    fs.writeFileSync(path.join(outsideDir, 'outside.png'), MINIMAL_PNG);
    fs.symlinkSync(path.join(outsideDir, 'outside.png'), path.join(workspaceRoot, 'escape-link.png'));
    fs.symlinkSync(path.join(workspaceRoot, 'notes.txt'), path.join(workspaceRoot, 'nonimage-link.png'));

    const serverEntry = path.join(projectRoot, 'dist', 'server.mjs');
    assert.ok(fs.existsSync(serverEntry), `dist/server.mjs must exist before running tests (${serverEntry})`);

    // Configure AGY_PAINT_STUDIO_ALLOWED_ROOTS with workspaceRoot + projectRoot
    transport = new StdioClientTransport({
      command: process.execPath,
      args: [serverEntry, `--data-dir=${dataDir}`],
      cwd: projectRoot,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        AGY_PAINT_STUDIO_ALLOWED_ROOTS: `${workspaceRoot}${path.delimiter}${projectRoot}`,
      },
      stderr: 'pipe',
    });

    client = new Client(
      { name: 'paint-studio-test-host', version: '1.0.0' },
      { capabilities: {} }
    );

    await client.connect(transport);
  });

  after(async () => {
    if (client) {
      await client.close().catch(() => {});
    }
    if (tempRoot && fs.existsSync(tempRoot)) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test('tools/list exposes open_paint_studio with aux_pane only (no global) and all 5 app-only tools via registerAppTool', async () => {
    const { tools } = await client.listTools();
    const openTool = tools.find((t) => t.name === 'open_paint_studio');
    assert.ok(openTool, 'open_paint_studio tool must be registered');
    assert.equal(openTool._meta?.ui?.resourceUri, 'ui://paint-studio/app.html');
    assert.equal(openTool._meta?.['ui/resourceUri'], 'ui://paint-studio/app.html');
    assert.deepEqual(openTool._meta?.ui?.visibility, ['model', 'app']);

    const entrypoints = openTool._meta?.['com.google.antigravity/ui']?.entrypoints || [];
    assert.ok(entrypoints.some((e) => e.type === 'aux_pane' && e.title === 'Paint Studio'));
    assert.ok(!entrypoints.some((e) => e.type === 'global'), 'must NOT register a global entrypoint');

    for (const appOnlyName of [
      'paint_studio_get_state',
      'paint_studio_save_preferences',
      'paint_studio_set_workspace',
      'paint_studio_list_files',
      'paint_studio_refine_image',
    ]) {
      const tool = tools.find((t) => t.name === appOnlyName);
      assert.ok(tool, `${appOnlyName} must be registered`);
      assert.deepEqual(tool._meta?.ui?.visibility, ['app']);
    }
  });

  test('resources/read serves single-file ui://paint-studio/app.html with connectDomains only (no redundant resourceDomains)', async () => {
    const { resources } = await client.listResources();
    const uiRes = resources.find((r) => r.uri === 'ui://paint-studio/app.html');
    assert.ok(uiRes, 'ui://paint-studio/app.html must appear in resources/list');
    assert.equal(uiRes.mimeType, 'text/html;profile=mcp-app');

    const readResult = await client.readResource({ uri: 'ui://paint-studio/app.html' });
    assert.equal(readResult.contents.length, 1);
    const item = readResult.contents[0];
    assert.equal(item.mimeType, 'text/html;profile=mcp-app');
    assert.ok(item.text && item.text.length > 1000, 'HTML UI must be non-empty');
    assert.ok(Buffer.byteLength(item.text, 'utf-8') < 10 * 1024 * 1024, 'HTML UI must be < 10 MiB');
    assert.ok(!/<script[^>]+src=/i.test(item.text), 'singlefile bundle must not have external script tags');
    assert.ok(!/<link[^>]+rel=["']stylesheet["']/i.test(item.text), 'singlefile bundle must not have external stylesheet links');

    const csp = item._meta?.ui?.csp;
    assert.ok(Array.isArray(csp?.connectDomains) && csp.connectDomains.length === 1);
    assert.equal(csp.resourceDomains, undefined, 'redundant resourceDomains must be omitted');
    const origin = csp.connectDomains[0];
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/, 'CSP connectDomains must be bare origin only');
  });

  test('open_paint_studio omits loopback secret, enforces workspace scope on args.file, and blocks symlink escapes', async () => {
    const res = await client.callTool({ name: 'open_paint_studio', arguments: {} });
    assert.ok(!res.isError);
    const sc = res.structuredContent;
    assert.equal(sc.transfer, undefined, 'open_paint_studio MUST NOT leak transfer credentials');
    assert.equal(sc.workspaceDir, path.resolve(workspaceRoot));
    assert.ok(
      sc.workspaceRoots.includes(path.resolve(projectRoot)),
      'plugin repo root must NOT be blacklisted during workspace discovery'
    );

    // App-only paint_studio_get_state returns transfer with token and draftUrl
    const stateRes = await client.callTool({ name: 'paint_studio_get_state', arguments: {} });
    assert.ok(!stateRes.isError);
    const stateSc = stateRes.structuredContent;
    assert.ok(stateSc.transfer?.origin?.startsWith('http://127.0.0.1:'));
    assert.ok(stateSc.transfer?.token?.length >= 32);
    assert.ok(stateSc.transfer?.draftUrl?.endsWith('/api/draft'));
    transferConfig = stateSc.transfer;

    // Opening with explicit plugin repo dir succeeds
    const pluginWsRes = await client.callTool({
      name: 'open_paint_studio',
      arguments: { workspaceDir: projectRoot },
    });
    assert.ok(!pluginWsRes.isError);
    assert.equal(pluginWsRes.structuredContent.workspaceDir, fs.realpathSync(projectRoot));

    // Restore workspaceRoot
    await client.callTool({
      name: 'open_paint_studio',
      arguments: { workspaceDir: workspaceRoot },
    });

    // Missing file inside workspace returns clean 404 initialFileError
    const missingRes = await client.callTool({
      name: 'open_paint_studio',
      arguments: { file: path.join(workspaceRoot, 'does-not-exist.png') },
    });
    assert.ok(!missingRes.isError);
    assert.equal(missingRes.structuredContent.initialFile, null);
    assert.equal(missingRes.structuredContent.initialFileError.statusCode, 404);

    // Existing file resolves relative to workspaceDir and includes mtimeMs
    const existingRes = await client.callTool({
      name: 'open_paint_studio',
      arguments: { file: 'hero.png' },
    });
    assert.ok(!existingRes.isError);
    assert.equal(existingRes.structuredContent.initialFile.name, 'hero.png');
    assert.equal(existingRes.structuredContent.initialFile.ext, '.png');
    assert.equal(typeof existingRes.structuredContent.initialFile.mtimeMs, 'number');

    // Out-of-workspace file is rejected by tightened args.file validation
    const outsideRes = await client.callTool({
      name: 'open_paint_studio',
      arguments: { file: path.join(outsideDir, 'outside.png') },
    });
    assert.equal(outsideRes.isError, true, 'must reject out-of-workspace args.file');

    // Symlink escaping workspace is rejected
    const escapeLinkRes = await client.callTool({
      name: 'open_paint_studio',
      arguments: { file: path.join(workspaceRoot, 'escape-link.png') },
    });
    assert.equal(escapeLinkRes.isError, true, 'must reject symlink escaping allowed workspace root');

    // Symlink inside workspace pointing to non-image file is rejected
    const nonImgLinkRes = await client.callTool({
      name: 'open_paint_studio',
      arguments: { file: path.join(workspaceRoot, 'nonimage-link.png') },
    });
    assert.equal(nonImgLinkRes.isError, true, 'must reject symlink targeting non-image file');
  });

  test('app-only tools persist preferences atomically (0600) and reject blocked lastWorkspace before writing', async () => {
    const savePrefsRes = await client.callTool({
      name: 'paint_studio_save_preferences',
      arguments: {
        brushSize: 18,
        brushOpacity: 0.75,
        primaryColor: '#ff3366',
        lastFormat: 'psd',
      },
    });
    assert.ok(!savePrefsRes.isError);
    assert.equal(savePrefsRes.structuredContent.preferences.brushSize, 18);
    assert.equal(savePrefsRes.structuredContent.preferences.primaryColor, '#ff3366');

    const prefsFile = path.join(dataDir, 'preferences.json');
    assert.ok(fs.existsSync(prefsFile));
    if (process.platform !== 'win32') {
      const mode = fs.statSync(prefsFile).mode & 0o777;
      assert.equal(mode, 0o600, 'preferences.json must be written with 0600 permissions');
    }

    // Blocked lastWorkspace in save_preferences MUST fail and NOT corrupt preferences.json
    for (const blockedWs of ['/etc', os.homedir(), '/', 'C:\\Windows\\System32']) {
      const badPrefRes = await client.callTool({
        name: 'paint_studio_save_preferences',
        arguments: { lastWorkspace: blockedWs },
      });
      assert.equal(badPrefRes.isError, true, `save_preferences must reject lastWorkspace=${blockedWs}`);
      const storedPrefs = JSON.parse(fs.readFileSync(prefsFile, 'utf-8'));
      assert.notEqual(
        storedPrefs.lastWorkspace,
        blockedWs,
        `preferences.json must not persist blocked lastWorkspace=${blockedWs}`
      );
    }

    const listRes = await client.callTool({
      name: 'paint_studio_list_files',
      arguments: { directory: workspaceRoot },
    });
    assert.ok(!listRes.isError);
    const entries = listRes.structuredContent.listing.entries;
    assert.ok(entries.some((e) => e.name === 'sprites' && e.kind === 'dir'));
    assert.ok(entries.some((e) => e.name === 'hero.png' && e.kind === 'file'));

    // Reject arbitrary outside directories in list_files
    for (const forbiddenDir of ['/etc', os.homedir(), outsideDir]) {
      const forbiddenList = await client.callTool({
        name: 'paint_studio_list_files',
        arguments: { directory: forbiddenDir },
      });
      assert.equal(forbiddenList.isError, true, `list_files must reject ${forbiddenDir}`);
    }

    // Reject bare $HOME and /etc in set_workspace
    for (const forbiddenWs of ['/etc', os.homedir(), '/', 'C:\\Windows']) {
      const res = await client.callTool({
        name: 'paint_studio_set_workspace',
        arguments: { directory: forbiddenWs },
      });
      assert.equal(res.isError, true, `set_workspace must reject ${forbiddenWs}`);
    }
  });

  test('loopback enforces atomic saves, narrow FS scope, symlink extension checks, staging, and drafts', async () => {
    assert.ok(transferConfig, 'transferConfig must be initialized from paint_studio_get_state');

    // Health check & CORS OPTIONS
    const healthRes = await fetch(`${transferConfig.origin}/api/health`);
    assert.equal(healthRes.status, 200);
    const optRes = await fetch(transferConfig.stageUrl, { method: 'OPTIONS' });
    assert.equal(optRes.status, 204);
    assert.equal(optRes.headers.get('access-control-allow-origin'), '*');

    // Missing/wrong token fails fast with 401
    const unauthStage = await fetch(transferConfig.stageUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png', 'X-Filename': 'unauth.png' },
      body: MINIMAL_PNG,
    });
    assert.equal(unauthStage.status, 401);

    // Stage raw binary PNG via POST /api/stage
    const stageRes = await fetch(transferConfig.stageUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'image/png',
        'X-Paint-Studio-Token': transferConfig.token,
        'X-Filename': encodeURIComponent('sketch-test.png'),
      },
      body: MINIMAL_PNG,
    });
    assert.equal(stageRes.status, 200);
    const staged = await stageRes.json();
    assert.ok(staged.resourceUri.startsWith('paint-studio://staged/'));
    assert.ok(fs.existsSync(staged.filePath));

    // Read staged image back via MCP resources/read
    const resourceRes = await client.readResource({ uri: staged.resourceUri });
    assert.equal(resourceRes.contents[0].mimeType, 'image/png');
    assert.deepEqual(Buffer.from(resourceRes.contents[0].blob, 'base64'), MINIMAL_PNG);

    // Save raw PSD atomically to workspace via POST /api/save
    const psdStub = Buffer.from('8BPS\x00\x01', 'binary');
    const saveRes = await fetch(transferConfig.saveUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'image/vnd.adobe.photoshop',
        'X-Paint-Studio-Token': transferConfig.token,
        'X-Directory': encodeURIComponent(workspaceRoot),
        'X-Filename': encodeURIComponent('output.psd'),
      },
      body: psdStub,
    });
    assert.equal(saveRes.status, 200);
    const saved = await saveRes.json();
    assert.equal(saved.success, true);
    if (process.platform !== 'win32') {
      const mode = fs.statSync(saved.path).mode & 0o777;
      assert.equal(mode, 0o600, 'POST /api/save must write atomically with 0600 permissions');
    }
    const leftovers = fs.readdirSync(workspaceRoot).filter((f) => f.endsWith('.tmp'));
    assert.deepEqual(leftovers, [], 'atomic save must not leave temp files behind');

    // Read saved PSD via GET /api/file
    const openRes = await fetch(
      `${transferConfig.openUrl}?path=${encodeURIComponent(saved.path)}`,
      { headers: { 'X-Paint-Studio-Token': transferConfig.token } }
    );
    assert.equal(openRes.status, 200);
    assert.equal(openRes.headers.get('content-type'), 'image/vnd.adobe.photoshop');
    assert.deepEqual(Buffer.from(await openRes.arrayBuffer()), psdStub);

    // GET /api/file must reject symlink inside workspace targeting a non-image file
    const symlinkNonImgRes = await fetch(
      `${transferConfig.openUrl}?path=${encodeURIComponent(path.join(workspaceRoot, 'nonimage-link.png'))}`,
      { headers: { 'X-Paint-Studio-Token': transferConfig.token } }
    );
    assert.equal(symlinkNonImgRes.status, 400, 'GET /api/file must reject symlink to non-image file');

    // Narrow FS roots: block saving to /etc, bare $HOME, and arbitrary outside /tmp directory
    for (const blockedDir of ['/etc', os.homedir(), outsideDir]) {
      const badSave = await fetch(transferConfig.saveUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'image/png',
          'X-Paint-Studio-Token': transferConfig.token,
          'X-Directory': encodeURIComponent(blockedDir),
          'X-Filename': encodeURIComponent('forbidden.png'),
        },
        body: MINIMAL_PNG,
      });
      assert.equal(badSave.status, 403, `POST /api/save must reject ${blockedDir} with 403`);
    }

    // Narrow FS roots: block reading arbitrary outside /tmp file and $HOME file
    const outsidePath = path.join(outsideDir, 'outside.png');
    const blockedOutside = await fetch(
      `${transferConfig.openUrl}?path=${encodeURIComponent(outsidePath)}`,
      { headers: { 'X-Paint-Studio-Token': transferConfig.token } }
    );
    assert.equal(blockedOutside.status, 403);

    const blockedHomeRead = await fetch(
      `${transferConfig.openUrl}?path=${encodeURIComponent(path.join(os.homedir(), 'secret.png'))}`,
      { headers: { 'X-Paint-Studio-Token': transferConfig.token } }
    );
    assert.equal(blockedHomeRead.status, 403);

    // Draft autosave lifecycle: POST -> state meta -> GET -> DELETE -> 404
    const saveDraftRes = await fetch(transferConfig.draftUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'image/vnd.adobe.photoshop',
        'X-Paint-Studio-Token': transferConfig.token,
        'X-Document-Name': encodeURIComponent('wireframe.psd'),
      },
      body: psdStub,
    });
    assert.equal(saveDraftRes.status, 200);
    const draftMeta = await saveDraftRes.json();
    assert.equal(draftMeta.saved, true);
    assert.equal(draftMeta.documentName, 'wireframe.psd');

    const stateWithDraft = await client.callTool({ name: 'paint_studio_get_state', arguments: {} });
    assert.equal(stateWithDraft.structuredContent.draft.documentName, 'wireframe.psd');

    const getDraftRes = await fetch(transferConfig.draftUrl, {
      headers: { 'X-Paint-Studio-Token': transferConfig.token },
    });
    assert.equal(getDraftRes.status, 200);
    assert.equal(decodeURIComponent(getDraftRes.headers.get('x-document-name') || ''), 'wireframe.psd');
    assert.deepEqual(Buffer.from(await getDraftRes.arrayBuffer()), psdStub);

    const delDraftRes = await fetch(transferConfig.draftUrl, {
      method: 'DELETE',
      headers: { 'X-Paint-Studio-Token': transferConfig.token },
    });
    assert.equal(delDraftRes.status, 200);

    const missingDraftRes = await fetch(transferConfig.draftUrl, {
      headers: { 'X-Paint-Studio-Token': transferConfig.token },
    });
    assert.equal(missingDraftRes.status, 404);

    // Reject invalid AI refine requests cleanly with 400
    const badRefine = await fetch(transferConfig.refineUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Paint-Studio-Token': transferConfig.token,
      },
      body: JSON.stringify({ stagedId: staged.stagedId, stylePreset: 'not_a_real_preset' }),
    });
    assert.equal(badRefine.status, 400);
  });

  test('3-Layer Config: exposes read-only environment status without secrets and persists theme/preset/autosave preferences', async () => {
    const stateRes = await client.callTool({ name: 'paint_studio_get_state', arguments: {} });
    assert.ok(!stateRes.isError);
    const env = stateRes.structuredContent.environment;
    assert.ok(env, 'environment status must be included in paint_studio_get_state');
    assert.equal(typeof env.configured, 'boolean');
    assert.ok(['gemini-api-key', 'vertex-adc', 'unconfigured'].includes(env.provider));
    assert.equal(typeof env.providerLabel, 'string');
    assert.equal(typeof env.model, 'string');
    assert.equal(env.apiKey, undefined, 'must never expose raw API key');

    const prefSave = await client.callTool({
      name: 'paint_studio_save_preferences',
      arguments: {
        theme: 'dark',
        canvasPreset: '1280x720',
        autosaveDraft: false,
      },
    });
    assert.ok(!prefSave.isError);
    assert.equal(prefSave.structuredContent.preferences.theme, 'dark');
    assert.equal(prefSave.structuredContent.preferences.canvasPreset, '1280x720');
    assert.equal(prefSave.structuredContent.preferences.autosaveDraft, false);

    const refreshed = await client.callTool({ name: 'paint_studio_get_state', arguments: {} });
    assert.equal(refreshed.structuredContent.preferences.theme, 'dark');
    assert.equal(refreshed.structuredContent.preferences.canvasPreset, '1280x720');
    assert.equal(refreshed.structuredContent.preferences.autosaveDraft, false);
  });
});
