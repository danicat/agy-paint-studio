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

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  getUiCapability,
  registerAppTool,
  registerAppResource,
  RESOURCE_MIME_TYPE,
} from '@modelcontextprotocol/ext-apps/server';
import { GeminiRefineService } from './services/gemini.mjs';
import { createLogger } from './lib/logger.mjs';
import { startLoopbackServer } from './lib/loopback.mjs';
import {
  ALLOWED_READ_EXTENSIONS,
  DraftStore,
  MAX_STAGE_BYTES,
  PreferencesStore,
  StagedStore,
  buildAllowedFilesystemRoots,
  createAppError,
  expandInputPath,
  isBlockedSystemPath,
  listBrowseDirectory,
  parseFileUriOrPath,
  resolveDataDir,
  validateTargetPath,
} from './lib/storage.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const pluginRoot = path.resolve(__dirname, '..');

export const APP_URI = 'ui://paint-studio/app.html';
export const MAX_UI_HTML_BYTES = 10 * 1024 * 1024;
export const SEP_2577_LIST_ROOTS_REMOVAL_VERSION = '2026-07-28';

/**
 * SEP-2577 guard: skip MCP `roots/list` when the negotiated protocol version
 * is >= 2026-07-28 (where ListRoots is deprecated/removed).
 */
export function shouldQueryListRoots(protocolVersion) {
  if (typeof protocolVersion !== 'string' || !protocolVersion.trim()) {
    return true;
  }
  return protocolVersion.trim() < SEP_2577_LIST_ROOTS_REMOVAL_VERSION;
}

function resolvePluginVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'package.json'), 'utf-8'));
    if (typeof pkg.version === 'string' && pkg.version.trim()) {
      return pkg.version.trim();
    }
  } catch {
    // Use default version when bundled outside package root
  }
  return '0.5.0';
}

function resolveAppHtmlPath(explicitPath, argv = process.argv.slice(2), env = process.env) {
  if (explicitPath) return path.resolve(explicitPath);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--app-html=')) {
      return path.resolve(argv[i].slice('--app-html='.length));
    }
    if (argv[i] === '--app-html' && i + 1 < argv.length) {
      return path.resolve(argv[i + 1]);
    }
  }
  if (env.PAINT_STUDIO_APP_HTML && env.PAINT_STUDIO_APP_HTML.trim()) {
    return path.resolve(env.PAINT_STUDIO_APP_HTML.trim());
  }
  return path.join(pluginRoot, 'dist', 'index.html');
}

function loadAppHtml(htmlPath) {
  if (!fs.existsSync(htmlPath)) {
    throw new Error(
      `Paint Studio UI bundle not found at "${htmlPath}". Run "npm run build" first.`
    );
  }
  const html = fs.readFileSync(htmlPath, 'utf-8');
  const bytes = Buffer.byteLength(html, 'utf-8');
  if (bytes === 0) {
    throw new Error(`Paint Studio UI bundle at "${htmlPath}" is empty.`);
  }
  if (bytes > MAX_UI_HTML_BYTES) {
    throw new Error(
      `Paint Studio UI bundle exceeds 10 MiB limit (${bytes} bytes at "${htmlPath}").`
    );
  }
  return html;
}

function getSuggestedDirs(stagedDir) {
  return {
    stagedDir,
  };
}

export async function createPaintStudioMcpServer(options = {}) {
  const dataDir = options.dataDir ? path.resolve(options.dataDir) : resolveDataDir();
  fs.mkdirSync(dataDir, { recursive: true });

  const logger = createLogger(dataDir);
  const prefsStore = new PreferencesStore(dataDir);
  const stagedStore = new StagedStore(dataDir);
  const draftStore = new DraftStore(dataDir);
  const geminiService = options.geminiService || new GeminiRefineService();
  const htmlPath = resolveAppHtmlPath(options.appHtmlPath);

  let currentWorkspaceDir = null;
  let discoveredClientRoots = [];
  let negotiatedProtocolVersion = '';
  const explicitWorkspaceRoots = new Set();

  function computeAllowedRoots() {
    const prefs = prefsStore.read();
    return buildAllowedFilesystemRoots({
      dataDir,
      stagedDir: stagedStore.stagedDir,
      workspaceRoots: [
        ...discoveredClientRoots,
        ...(prefs.lastWorkspace && !isBlockedSystemPath(prefs.lastWorkspace, { rejectBareHome: true })
          ? [prefs.lastWorkspace]
          : []),
      ],
      workspaceDir: currentWorkspaceDir,
      explicitRoots: Array.from(explicitWorkspaceRoots),
    });
  }

  const mcpServer = new McpServer(
    {
      name: 'agy-paint-studio',
      version: resolvePluginVersion(),
    },
    {
      capabilities: {
        resources: { listChanged: true },
        tools: {},
      },
    }
  );

  // Capture negotiated protocol version for SEP-2577 ListRoots guard
  const origOnInitialize = mcpServer.server._oninitialize.bind(mcpServer.server);
  mcpServer.server._oninitialize = async (request) => {
    const result = await origOnInitialize(request);
    negotiatedProtocolVersion =
      result?.protocolVersion || request?.params?.protocolVersion || '';
    return result;
  };

  mcpServer.server.oninitialized = () => {
    const uiCap = getUiCapability(mcpServer.server.getClientCapabilities());
    const supportsMcpAppUi = Boolean(uiCap?.mimeTypes?.includes(RESOURCE_MIME_TYPE));
    logger.info(
      `MCP client initialized (protocolVersion=${negotiatedProtocolVersion || 'unknown'}, mcpAppsUi=${supportsMcpAppUi})`
    );
  };

  const loopback = await startLoopbackServer({
    stagedStore,
    draftStore,
    getAllowedRoots: computeAllowedRoots,
    geminiService,
    logger,
    onStaged: () => {
      if (mcpServer.isConnected()) {
        try {
          mcpServer.sendResourceListChanged();
        } catch (err) {
          logger.warn('Failed to send resource list changed notification', err);
        }
      }
    },
  });

  // Only connectDomains is needed; authenticated fetch() renders images via blob: URLs
  const uiResourceMeta = {
    ui: {
      prefersBorder: false,
      permissions: {
        clipboardWrite: {},
      },
      csp: {
        connectDomains: [loopback.origin],
      },
    },
  };

  async function resolveWorkspaceContext(explicitWorkspaceDir) {
    const prefs = prefsStore.read();

    // 1. Explicit workspaceDir input
    if (typeof explicitWorkspaceDir === 'string' && explicitWorkspaceDir.trim()) {
      const resolved = path.resolve(expandInputPath(explicitWorkspaceDir.trim()));
      if (isBlockedSystemPath(resolved, { rejectBareHome: true })) {
        throw createAppError(
          `Access denied: workspace directory "${resolved}" cannot be a protected system root or bare home directory.`,
          403
        );
      }
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
        throw createAppError(`Workspace directory does not exist: "${resolved}"`, 400);
      }
      const realDir = fs.realpathSync(resolved);
      if (isBlockedSystemPath(realDir, { rejectBareHome: true })) {
        throw createAppError(
          `Access denied: resolved workspace directory "${realDir}" cannot be a protected system root or bare home directory.`,
          403
        );
      }
      currentWorkspaceDir = realDir;
      explicitWorkspaceRoots.add(realDir);
      prefsStore.update({ lastWorkspace: realDir });
      return {
        workspaceDir: realDir,
        workspaceRoots: Array.from(new Set([realDir, ...discoveredClientRoots])),
        preferences: prefsStore.read(),
      };
    }

    // 2. MCP client ListRoots (if advertised and protocol version < SEP-2577 removal)
    const clientCaps = mcpServer.server.getClientCapabilities();
    if (clientCaps?.roots && mcpServer.isConnected()) {
      if (!shouldQueryListRoots(negotiatedProtocolVersion)) {
        logger.info(
          `Skipping ListRoots under SEP-2577 guard (protocolVersion=${negotiatedProtocolVersion})`
        );
      } else {
        try {
          const rootsResult = await mcpServer.server.listRoots();
          const validRoots = [];
          for (const root of rootsResult?.roots || []) {
            const parsed = parseFileUriOrPath(root?.uri);
            if (
              parsed &&
              !isBlockedSystemPath(parsed, { rejectBareHome: true }) &&
              fs.existsSync(parsed) &&
              fs.statSync(parsed).isDirectory()
            ) {
              validRoots.push(parsed);
            }
          }
          discoveredClientRoots = Array.from(new Set(validRoots));
          if (discoveredClientRoots.length > 0) {
            currentWorkspaceDir = discoveredClientRoots[0];
            prefsStore.update({ lastWorkspace: currentWorkspaceDir });
            return {
              workspaceDir: currentWorkspaceDir,
              workspaceRoots: discoveredClientRoots,
              preferences: prefsStore.read(),
            };
          }
        } catch (err) {
          logger.warn('Failed to query MCP client ListRoots', err);
        }
      }
    }

    // 3. Persisted lastWorkspace in ${PLUGIN_DATA}
    if (
      prefs.lastWorkspace &&
      !isBlockedSystemPath(prefs.lastWorkspace, { rejectBareHome: true }) &&
      fs.existsSync(prefs.lastWorkspace) &&
      fs.statSync(prefs.lastWorkspace).isDirectory()
    ) {
      currentWorkspaceDir = prefs.lastWorkspace;
      return {
        workspaceDir: currentWorkspaceDir,
        workspaceRoots: discoveredClientRoots,
        preferences: prefs,
      };
    }

    // 4. No workspace resolved yet; UI presents clean picker
    return {
      workspaceDir: null,
      workspaceRoots: discoveredClientRoots,
      preferences: prefs,
    };
  }

  // Delivered ONLY via visibility: ["app"] paint_studio_get_state — never in model-visible tool results
  function buildAppOnlyTransferPayload() {
    return {
      origin: loopback.origin,
      token: loopback.token,
      stageUrl: loopback.stageUrl,
      openUrl: loopback.openUrl,
      saveUrl: loopback.saveUrl,
      draftUrl: loopback.draftUrl,
      refineUrl: loopback.refineUrl,
    };
  }

  // 1. Register ui://paint-studio/app.html resource
  registerAppResource(
    mcpServer,
    'Paint Studio',
    APP_URI,
    {
      description: 'Interactive multi-layer Paint Studio MCP App UI.',
      _meta: uiResourceMeta,
    },
    async () => {
      const html = loadAppHtml(htmlPath);
      return {
        contents: [
          {
            uri: APP_URI,
            mimeType: RESOURCE_MIME_TYPE,
            text: html,
            _meta: uiResourceMeta,
          },
        ],
      };
    }
  );

  // 2. Register paint-studio://staged/{id} resource template for model access to staged artwork
  mcpServer.registerResource(
    'Staged Artwork',
    new ResourceTemplate('paint-studio://staged/{id}', {
      list: async () => ({
        resources: stagedStore.list().map((item) => ({
          uri: item.resourceUri,
          name: item.filename,
          mimeType: item.mimeType,
          description: `Staged Paint Studio file (${item.size} bytes) at ${item.filePath}`,
        })),
      }),
    }),
    {
      description: 'Staged Paint Studio images and PSD files saved under plugin data.',
    },
    async (uri, variables) => {
      const rawId = Array.isArray(variables.id) ? variables.id[0] : variables.id;
      const item = stagedStore.read(rawId);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: item.mimeType,
            blob: item.buffer.toString('base64'),
          },
        ],
      };
    }
  );

  // 3. Register open_paint_studio (Model + Aux Pane entrypoint; handle-only structuredContent with zero secrets)
  registerAppTool(
    mcpServer,
    'open_paint_studio',
    {
      title: 'Paint Studio',
      description:
        'Open the interactive multi-layer Paint Studio canvas in the Antigravity side pane. ' +
        'All parameters are optional: launch with {} for a blank canvas, or pass a file path (.psd, .png, .jpg, .jpeg, .webp) or workspaceDir.',
      inputSchema: z.object({
        file: z
          .string()
          .optional()
          .describe('Optional path or file:// URI to a .psd or raster image file to open.'),
        workspaceDir: z
          .string()
          .optional()
          .describe('Optional workspace directory path or file:// URI for browsing and saving.'),
        width: z
          .number()
          .int()
          .min(1)
          .max(8192)
          .optional()
          .describe('Initial canvas width in pixels when opening a blank canvas (default 800).'),
        height: z
          .number()
          .int()
          .min(1)
          .max(8192)
          .optional()
          .describe('Initial canvas height in pixels when opening a blank canvas (default 600).'),
        asLayer: z
          .boolean()
          .optional()
          .describe('When true and file is provided, insert the image as a new layer.'),
      }),
      _meta: {
        ui: {
          resourceUri: APP_URI,
          visibility: ['model', 'app'],
        },
        'com.google.antigravity/ui': {
          entrypoints: [{ type: 'aux_pane', title: 'Paint Studio' }],
        },
      },
    },
    async (args = {}) => {
      try {
        const ws = await resolveWorkspaceContext(args.workspaceDir);
        const hasExplicitCanvasDims =
          typeof args.width === 'number' || typeof args.height === 'number';

        let initialFile = null;
        let initialFileError = null;

        if (typeof args.file === 'string' && args.file.trim()) {
          const expanded = expandInputPath(args.file.trim());
          const resolvedFile =
            !path.isAbsolute(expanded) && ws.workspaceDir
              ? path.resolve(ws.workspaceDir, expanded)
              : path.resolve(expanded);

          const { isWithinAllowedRoot } = computeAllowedRoots();
          const { ext } = validateTargetPath(resolvedFile, isWithinAllowedRoot, {
            allowedExtensions: ALLOWED_READ_EXTENSIONS,
            forbidAllSystemGenerated: false,
          });

          const displayName = path.basename(resolvedFile);
          if (!fs.existsSync(resolvedFile)) {
            initialFileError = {
              statusCode: 404,
              filePath: resolvedFile,
              displayName,
              message: `File not found: "${resolvedFile}"`,
            };
          } else {
            const realFile = fs.realpathSync(resolvedFile);
            const { ext: realExt } = validateTargetPath(realFile, isWithinAllowedRoot, {
              allowedExtensions: ALLOWED_READ_EXTENSIONS,
              forbidAllSystemGenerated: false,
            });
            const stat = fs.statSync(realFile);
            if (!stat.isFile()) {
              throw createAppError(`Path is not a regular file: "${resolvedFile}"`, 400);
            }
            if (stat.size > MAX_STAGE_BYTES) {
              throw createAppError(
                `File "${resolvedFile}" exceeds maximum allowed size of ${MAX_STAGE_BYTES} bytes.`,
                413
              );
            }
            initialFile = {
              path: realFile,
              name: path.basename(realFile),
              ext: realExt || ext,
              size: stat.size,
              mtimeMs: stat.mtimeMs,
              asLayer: Boolean(args.asLayer),
            };
            prefsStore.update({ addRecentFile: realFile });
          }
        }

        const suggestedDirs = getSuggestedDirs(stagedStore.stagedDir);
        const updatedPrefs = prefsStore.read();
        const uiCap = getUiCapability(mcpServer.server.getClientCapabilities());
        const uiSupported = Boolean(uiCap?.mimeTypes?.includes(RESOURCE_MIME_TYPE));
        const environment =
          typeof geminiService.getEnvironmentStatus === 'function'
            ? await geminiService.getEnvironmentStatus()
            : null;

        const summaryParts = ['Paint Studio opened in the side pane.'];
        if (initialFile) {
          summaryParts.push(`Loaded file: ${initialFile.path}`);
        } else if (initialFileError) {
          summaryParts.push(`Requested file was not found: ${initialFileError.filePath}`);
        }
        if (ws.workspaceDir) {
          summaryParts.push(`Workspace: ${ws.workspaceDir}`);
        }

        // Security: never return loopback transfer credentials in model-visible tool results
        return {
          content: [{ type: 'text', text: summaryParts.join(' ') }],
          structuredContent: {
            workspaceDir: ws.workspaceDir,
            workspaceRoots: ws.workspaceRoots,
            suggestedDirs,
            preferences: updatedPrefs,
            initialFile,
            initialFileError,
            draft: draftStore.getMeta(),
            environment,
            uiSupported,
            canvasDefaults: hasExplicitCanvasDims
              ? {
                  width: args.width ?? 800,
                  height: args.height ?? 600,
                }
              : null,
          },
        };
      } catch (err) {
        logger.error('open_paint_studio failed', err);
        return {
          isError: true,
          content: [{ type: 'text', text: err.message || 'Failed to open Paint Studio.' }],
        };
      }
    }
  );

  // 4. App-only tool: paint_studio_get_state (delivers loopback transfer token strictly to the UI)
  registerAppTool(
    mcpServer,
    'paint_studio_get_state',
    {
      title: 'Get Paint Studio State',
      description: 'Retrieve loopback transfer configuration, workspace roots, draft metadata, and persisted preferences.',
      inputSchema: z.object({}),
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async () => {
      try {
        const ws = await resolveWorkspaceContext(undefined);
        const environment =
          typeof geminiService.getEnvironmentStatus === 'function'
            ? await geminiService.getEnvironmentStatus()
            : null;
        return {
          content: [{ type: 'text', text: 'Paint Studio state loaded.' }],
          structuredContent: {
            transfer: buildAppOnlyTransferPayload(),
            workspaceDir: ws.workspaceDir,
            workspaceRoots: ws.workspaceRoots,
            suggestedDirs: getSuggestedDirs(stagedStore.stagedDir),
            preferences: ws.preferences,
            stagedFiles: stagedStore.list(),
            draft: draftStore.getMeta(),
            environment,
          },
        };
      } catch (err) {
        logger.error('paint_studio_get_state failed', err);
        return {
          isError: true,
          content: [{ type: 'text', text: err.message || 'Failed to load state.' }],
        };
      }
    }
  );

  // 5. App-only tool: paint_studio_save_preferences
  registerAppTool(
    mcpServer,
    'paint_studio_save_preferences',
    {
      title: 'Save Paint Studio Preferences',
      description: 'Persist tool and directory preferences to plugin data storage.',
      inputSchema: z.object({
        lastWorkspace: z.string().nullable().optional(),
        lastSaveDirectory: z.string().nullable().optional(),
        lastSaveBasename: z.string().nullable().optional(),
        lastFormat: z.enum(['psd', 'png', 'jpg', 'webp']).nullable().optional(),
        brushSize: z.number().min(1).max(100).nullable().optional(),
        brushOpacity: z.number().min(0.01).max(1).nullable().optional(),
        primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
        secondaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
        theme: z.enum(['host', 'light', 'dark']).optional(),
        canvasPreset: z
          .enum(['800x600', '1024x768', '1280x720', '1024x1024', '1920x1080'])
          .optional(),
        autosaveDraft: z.boolean().optional(),
        addRecentFile: z.string().optional(),
      }),
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args = {}) => {
      try {
        const sanitizedArgs = { ...args };
        if (typeof sanitizedArgs.lastWorkspace === 'string' && sanitizedArgs.lastWorkspace.trim()) {
          const resolvedWs = path.resolve(expandInputPath(sanitizedArgs.lastWorkspace));
          if (isBlockedSystemPath(resolvedWs, { rejectBareHome: true })) {
            throw createAppError(
              `Access denied: lastWorkspace "${resolvedWs}" cannot be a protected system root or bare home directory.`,
              403
            );
          }
          if (!fs.existsSync(resolvedWs) || !fs.statSync(resolvedWs).isDirectory()) {
            throw createAppError(`Workspace directory does not exist: "${resolvedWs}"`, 404);
          }
          const realWs = fs.realpathSync(resolvedWs);
          if (isBlockedSystemPath(realWs, { rejectBareHome: true })) {
            throw createAppError(
              `Access denied: resolved lastWorkspace "${realWs}" cannot be a protected system root or bare home directory.`,
              403
            );
          }
          sanitizedArgs.lastWorkspace = realWs;
        }
        const updated = prefsStore.update(sanitizedArgs);
        if (
          updated.lastWorkspace &&
          !isBlockedSystemPath(updated.lastWorkspace, { rejectBareHome: true })
        ) {
          currentWorkspaceDir = updated.lastWorkspace;
        }
        return {
          content: [{ type: 'text', text: 'Preferences saved.' }],
          structuredContent: { preferences: updated },
        };
      } catch (err) {
        logger.error('paint_studio_save_preferences failed', err);
        return {
          isError: true,
          content: [{ type: 'text', text: err.message || 'Failed to save preferences.' }],
        };
      }
    }
  );

  // 6. App-only tool: paint_studio_set_workspace
  registerAppTool(
    mcpServer,
    'paint_studio_set_workspace',
    {
      title: 'Set Paint Studio Workspace',
      description: 'Validate and persist an explicit user-selected workspace directory.',
      inputSchema: z.object({
        directory: z.string().min(1),
      }),
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async ({ directory }) => {
      try {
        const homeDir = os.homedir();
        const targetDir = path.resolve(expandInputPath(directory, homeDir));
        if (isBlockedSystemPath(targetDir, { rejectBareHome: true, homeDir })) {
          throw createAppError(
            `Access denied: directory "${targetDir}" cannot be a protected system root or bare home directory.`,
            403
          );
        }
        if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
          throw createAppError(`Workspace directory does not exist: "${targetDir}"`, 404);
        }
        const realDir = fs.realpathSync(targetDir);
        if (isBlockedSystemPath(realDir, { rejectBareHome: true, homeDir })) {
          throw createAppError(
            `Access denied: resolved directory "${realDir}" cannot be a protected system root or bare home directory.`,
            403
          );
        }
        currentWorkspaceDir = realDir;
        explicitWorkspaceRoots.add(realDir);
        const preferences = prefsStore.update({ lastWorkspace: realDir });
        const listing = listBrowseDirectory(realDir, computeAllowedRoots().isWithinAllowedRoot);
        return {
          content: [{ type: 'text', text: `Workspace set to ${realDir}` }],
          structuredContent: {
            workspaceDir: realDir,
            preferences,
            listing,
          },
        };
      } catch (err) {
        logger.error('paint_studio_set_workspace failed', err);
        return {
          isError: true,
          content: [{ type: 'text', text: err.message || 'Failed to set workspace.' }],
        };
      }
    }
  );

  // 7. App-only tool: paint_studio_list_files
  registerAppTool(
    mcpServer,
    'paint_studio_list_files',
    {
      title: 'List Workspace or Staged Files',
      description: 'List directories and image/PSD files inside an allowed workspace or plugin data directory.',
      inputSchema: z.object({
        directory: z.string().optional(),
      }),
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args = {}) => {
      try {
        const ws = await resolveWorkspaceContext(undefined);
        const suggested = getSuggestedDirs(stagedStore.stagedDir);
        const targetDir =
          (typeof args.directory === 'string' && args.directory.trim()) ||
          ws.workspaceDir ||
          suggested.stagedDir;

        const { isWithinAllowedRoot } = computeAllowedRoots();
        const listing = listBrowseDirectory(targetDir, isWithinAllowedRoot);
        return {
          content: [{ type: 'text', text: `Listed ${listing.entries.length} items in ${listing.currentDir}` }],
          structuredContent: {
            listing,
            workspaceDir: ws.workspaceDir,
            workspaceRoots: ws.workspaceRoots,
            suggestedDirs: suggested,
            stagedFiles: stagedStore.list(),
          },
        };
      } catch (err) {
        logger.error('paint_studio_list_files failed', err);
        return {
          isError: true,
          content: [{ type: 'text', text: err.message || 'Failed to list files.' }],
        };
      }
    }
  );

  // 8. App-only tool: paint_studio_refine_image (emits notifications/progress + returns handle-only staged output)
  registerAppTool(
    mcpServer,
    'paint_studio_refine_image',
    {
      title: 'Refine Staged Image with Gemini',
      description: 'Refine a staged Paint Studio image using Gemini, emitting MCP progress updates and staging the output.',
      inputSchema: z.object({
        stagedId: z.string().min(1),
        stylePreset: z.string().optional(),
        prompt: z.string().optional(),
      }),
      _meta: {
        ui: { visibility: ['app'] },
      },
    },
    async (args, extra) => {
      const progressToken = extra?._meta?.progressToken;
      const sendProgress = async (progress, message) => {
        if (progressToken === undefined || progressToken === null) return;
        if (typeof extra?.sendNotification !== 'function') return;
        try {
          await extra.sendNotification({
            method: 'notifications/progress',
            params: {
              progressToken,
              progress,
              total: 100,
              message,
            },
          });
        } catch {
          // Best-effort progress reporting
        }
      };

      try {
        await sendProgress(10, 'Loading staged canvas image...');
        const stagedInput = stagedStore.read(args.stagedId.trim());

        await sendProgress(30, 'Generating refinement with Gemini...');
        let currentProgress = 30;
        const heartbeat = setInterval(() => {
          if (currentProgress < 85) {
            currentProgress = Math.min(85, currentProgress + 5);
            void sendProgress(currentProgress, 'Waiting for Gemini image refinement...');
          }
        }, 2500);
        heartbeat.unref?.();

        let result;
        try {
          result = await geminiService.refineImage({
            image: stagedInput.buffer.toString('base64'),
            stylePreset: args.stylePreset ?? '',
            prompt: args.prompt ?? '',
            signal: extra?.signal,
          });
        } finally {
          clearInterval(heartbeat);
        }

        await sendProgress(90, 'Staging refined image...');
        const outBuf = Buffer.from(result.image, 'base64');
        const mimeType = result.mimeType || 'image/png';
        const outExt =
          mimeType === 'image/jpeg' ? '.jpg' : mimeType === 'image/webp' ? '.webp' : '.png';
        const stagedOut = stagedStore.stageBuffer(outBuf, `ai-refined${outExt}`, mimeType);

        if (mcpServer.isConnected()) {
          try {
            mcpServer.sendResourceListChanged();
          } catch (err) {
            logger.warn('Failed to send resource list changed notification after AI refine', err);
          }
        }

        await sendProgress(100, 'Refinement complete.');
        return {
          content: [{ type: 'text', text: `Refined image staged as ${stagedOut.stagedId}` }],
          structuredContent: stagedOut,
        };
      } catch (err) {
        logger.error('paint_studio_refine_image failed', err);
        return {
          isError: true,
          content: [{ type: 'text', text: err.message || 'AI refinement failed.' }],
        };
      }
    }
  );

  return {
    mcpServer,
    loopback,
    dataDir,
    prefsStore,
    stagedStore,
    draftStore,
    logger,
    async close() {
      await loopback.close();
      if (mcpServer.isConnected()) {
        await mcpServer.close();
      }
    },
  };
}

function isMainEntrypoint() {
  if (!process.argv[1] || process.env.NODE_ENV === 'test') return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename);
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(__filename);
  }
}

if (isMainEntrypoint()) {
  let ctx = null;
  try {
    ctx = await createPaintStudioMcpServer();
    const transport = new StdioServerTransport();
    await ctx.mcpServer.connect(transport);
    ctx.logger.info(`Paint Studio MCP server started (loopback ${ctx.loopback.origin})`);

    const shutdown = async () => {
      try {
        await ctx?.close();
      } finally {
        process.exit(0);
      }
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (err) {
    process.stderr.write(`[paint-studio] Fatal startup error: ${err?.stack || err}\n`);
    await ctx?.close().catch(() => {});
    process.exit(1);
  }
}
