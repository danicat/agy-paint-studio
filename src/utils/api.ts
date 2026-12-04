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

import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type McpUiDisplayMode,
  type McpUiHostCapabilities,
  type McpUiHostContext,
  type McpUiMessageRequest,
  type McpUiToolCancelledNotification,
  type McpUiToolInputNotification,
  type McpUiToolResultNotification,
  type McpUiUpdateModelContextRequest,
} from '@modelcontextprotocol/ext-apps';

export type StudioMode = 'preview' | 'full';
export type ServerToolRequestOptions = Parameters<App['callServerTool']>[1];
export type ToolProgressCallback = NonNullable<
  NonNullable<ServerToolRequestOptions>['onprogress']
>;

export const MAX_INLINE_BINARY_BYTES = 512 * 1024;
export const MAX_CONCURRENT_SERVER_RPCS = 3;

export interface TransferConfig {
  origin: string;
  token: string;
  stageUrl: string;
  openUrl: string;
  saveUrl: string;
  draftUrl: string;
  refineUrl: string;
}

export type ThemePreference = 'host' | 'light' | 'dark';
export type CanvasPreset = '800x600' | '1024x768' | '1280x720' | '1024x1024' | '1920x1080';

export interface EnvironmentStatus {
  configured: boolean;
  provider: 'gemini-api-key' | 'vertex-adc' | 'unconfigured';
  providerLabel: string;
  model: string;
  project: string | null;
  location: string | null;
  setupHint: string | null;
}

export interface PaintStudioPreferences {
  lastWorkspace: string | null;
  lastSaveDirectory: string | null;
  lastSaveBasename: string | null;
  lastFormat: 'psd' | 'png' | 'jpg' | 'webp' | null;
  brushSize: number | null;
  brushOpacity: number | null;
  primaryColor: string | null;
  secondaryColor: string | null;
  theme?: ThemePreference;
  canvasPreset?: CanvasPreset;
  autosaveDraft?: boolean;
  recentFiles: string[];
}

export interface SuggestedDirs {
  stagedDir: string;
}

export interface InitialFileSpec {
  path: string;
  name: string;
  ext: string;
  size: number;
  mtimeMs?: number;
  asLayer?: boolean;
}

export interface InitialFileError {
  statusCode: number;
  filePath: string;
  displayName: string;
  message: string;
}

export interface DraftMeta {
  updatedAt: string;
  size: number;
  documentName: string | null;
}

export interface StagedFileInfo {
  stagedId: string;
  resourceUri: string;
  filePath: string;
  filename: string;
  mimeType: string;
  size: number;
  modifiedTime?: number;
}

export interface BrowseEntry {
  name: string;
  path: string;
  kind: 'dir' | 'file';
  ext: string;
  size: number;
  modifiedTime: number;
}

export interface BrowseListing {
  currentDir: string;
  parentDir: string | null;
  entries: BrowseEntry[];
}

/**
 * Lightweight handle returned by model-visible `open_paint_studio`.
 * Never carries loopback transfer credentials.
 */
export interface PaintStudioOpenPayload {
  workspaceDir: string | null;
  workspaceRoots: string[];
  suggestedDirs: SuggestedDirs;
  preferences: PaintStudioPreferences;
  initialFile?: InitialFileSpec | null;
  initialFileError?: InitialFileError | null;
  draft?: DraftMeta | null;
  environment?: EnvironmentStatus | null;
  canvasDefaults?: { width: number; height: number } | null;
  uiSupported?: boolean;
}

/**
 * Full app-only state returned by `paint_studio_get_state` (`visibility: ["app"]`).
 */
export interface PaintStudioStatePayload extends PaintStudioOpenPayload {
  transfer: TransferConfig;
  stagedFiles?: StagedFileInfo[];
}

export class FileOpenError extends Error {
  public readonly statusCode: number;
  public readonly filePath: string;
  public readonly displayName: string;

  constructor(statusCode: number, filePath: string, displayName: string, detail: string) {
    super(`Failed to open "${displayName}" (HTTP ${statusCode}): ${detail}`);
    this.name = 'FileOpenError';
    this.statusCode = statusCode;
    this.filePath = filePath;
    this.displayName = displayName;
  }
}

export interface RpcConcurrencyQueue {
  readonly inFlight: number;
  readonly queued: number;
  enqueue<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T>;
}

function createAbortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) {
    return signal.reason;
  }
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

/**
 * Abort-safe concurrency queue limiting in-flight MCP `tools/call` RPCs
 * (staying under Antigravity's 4-in-flight cap) while holding slots until
 * underlying promises settle even if a request aborts mid-flight.
 */
export function createRpcConcurrencyQueue(
  maxConcurrent = MAX_CONCURRENT_SERVER_RPCS
): RpcConcurrencyQueue {
  const limit = Math.max(1, Math.floor(maxConcurrent));
  let activeCount = 0;
  const queue: Array<{ run: () => void }> = [];

  const pump = () => {
    while (activeCount < limit && queue.length > 0) {
      const next = queue.shift()!;
      next.run();
    }
  };

  return {
    get inFlight() {
      return activeCount;
    },
    get queued() {
      return queue.length;
    },
    enqueue<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      if (signal?.aborted) {
        return Promise.reject(createAbortError(signal));
      }

      return new Promise<T>((resolve, reject) => {
        let started = false;
        let settled = false;

        const cleanupAbort = () => {
          if (signal) {
            signal.removeEventListener('abort', onAbortWhileQueued);
          }
        };

        const onAbortWhileQueued = () => {
          if (started || settled) return;
          settled = true;
          const idx = queue.indexOf(entry);
          if (idx !== -1) {
            queue.splice(idx, 1);
          }
          cleanupAbort();
          reject(createAbortError(signal));
        };

        const entry = {
          run: () => {
            if (settled) return;
            started = true;
            cleanupAbort();
            if (signal?.aborted) {
              settled = true;
              reject(createAbortError(signal));
              pump();
              return;
            }
            activeCount++;
            let taskPromise: Promise<T>;
            try {
              taskPromise = Promise.resolve(task());
            } catch (err) {
              settled = true;
              activeCount--;
              pump();
              reject(err);
              return;
            }
            taskPromise.then(
              (value) => {
                settled = true;
                activeCount--;
                pump();
                resolve(value);
              },
              (err) => {
                settled = true;
                activeCount--;
                pump();
                reject(err);
              }
            );
          },
        };

        if (signal) {
          signal.addEventListener('abort', onAbortWhileQueued, { once: true });
        }

        if (activeCount < limit) {
          entry.run();
        } else {
          queue.push(entry);
        }
      });
    },
  };
}

/**
 * Encode raw binary bytes to base64 using 32 KiB chunks to avoid call-stack
 * limits and quadratic string concatenation.
 */
export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.byteLength; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.byteLength));
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

const isStrictAppMode = Boolean(
  (typeof import.meta !== 'undefined' &&
    (import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV) ||
    (globalThis as unknown as { process?: { env?: { NODE_ENV?: string } } }).process?.env
      ?.NODE_ENV === 'test'
);

declare const __APP_VERSION__: string | undefined;
const APP_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0-dev';

export const mcpApp = new App(
  { name: 'Paint Studio', version: APP_VERSION },
  { availableDisplayModes: ['inline', 'fullscreen'] },
  { autoResize: true, strict: isStrictAppMode }
);

const serverRpcQueue = createRpcConcurrencyQueue(MAX_CONCURRENT_SERVER_RPCS);

let currentState: PaintStudioStatePayload | null = null;
let pendingStateFetch: Promise<PaintStudioStatePayload> | null = null;
const stateListeners = new Set<(state: PaintStudioStatePayload) => void>();

let userThemePreference: ThemePreference = 'host';
let lastHostTheme: 'light' | 'dark' | null = null;

export function getUserThemePreference(): ThemePreference {
  return userThemePreference;
}

export function setUserThemePreference(theme: ThemePreference): void {
  userThemePreference = theme;
  if (typeof document === 'undefined' || !document.documentElement) return;
  if (theme === 'host') {
    document.documentElement.dataset.themeSource = 'host';
    const hostTheme = lastHostTheme ?? mcpApp.getHostContext()?.theme;
    if (hostTheme) {
      applyDocumentTheme(hostTheme);
    } else {
      document.documentElement.removeAttribute('data-theme');
      document.documentElement.style.colorScheme = 'light dark';
    }
  } else {
    document.documentElement.dataset.themeSource = 'user';
    applyDocumentTheme(theme);
  }
}

export function callServerToolQueued(
  params: Parameters<App['callServerTool']>[0],
  options?: ServerToolRequestOptions
): ReturnType<App['callServerTool']> {
  return serverRpcQueue.enqueue(
    () => mcpApp.callServerTool(params, options),
    options?.signal
  );
}

export function applyHostContext(ctx?: McpUiHostContext | null): void {
  if (!ctx) return;
  if (ctx.theme) {
    lastHostTheme = ctx.theme;
    if (userThemePreference === 'host') {
      if (typeof document !== 'undefined' && document.documentElement) {
        document.documentElement.dataset.themeSource = 'host';
      }
      applyDocumentTheme(ctx.theme);
    }
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
  if (ctx.styles?.css?.fonts) {
    applyHostFonts(ctx.styles.css.fonts);
  }
}

export async function initMcpApp(handlers: {
  onToolInput?: (params: McpUiToolInputNotification['params']) => void;
  onToolResult?: (params: McpUiToolResultNotification['params']) => void;
  onToolCancelled?: (params: McpUiToolCancelledNotification['params']) => void;
  onHostContextChanged?: (params: McpUiHostContext) => void;
  onTeardown?: () => void | Promise<void>;
}): Promise<void> {
  // Register all v2 event listeners and teardown handler BEFORE connect()
  mcpApp.addEventListener('toolinput', (params) => {
    handlers.onToolInput?.(params);
  });

  mcpApp.addEventListener('toolresult', (params) => {
    const structured = params.structuredContent as Partial<PaintStudioOpenPayload> | undefined;
    if (structured && currentState) {
      setAppState({
        ...currentState,
        workspaceDir: structured.workspaceDir ?? currentState.workspaceDir,
        workspaceRoots: structured.workspaceRoots ?? currentState.workspaceRoots,
        suggestedDirs: structured.suggestedDirs ?? currentState.suggestedDirs,
        preferences: structured.preferences ?? currentState.preferences,
        initialFile: structured.initialFile,
        initialFileError: structured.initialFileError,
        draft: structured.draft ?? currentState.draft,
        environment: structured.environment ?? currentState.environment,
        canvasDefaults: structured.canvasDefaults ?? null,
      });
    }
    handlers.onToolResult?.(params);
  });

  mcpApp.addEventListener('toolcancelled', (params) => {
    handlers.onToolCancelled?.(params);
  });

  mcpApp.addEventListener('hostcontextchanged', (ctx) => {
    applyHostContext(ctx);
    handlers.onHostContextChanged?.(ctx);
  });

  mcpApp.onteardown = async () => {
    try {
      await handlers.onTeardown?.();
    } catch (err) {
      console.warn('[Paint Studio] Teardown flush failed:', err);
    }
    return {};
  };

  await mcpApp.connect();
  applyHostContext(mcpApp.getHostContext());
}

export function getHostCapabilities(): McpUiHostCapabilities | undefined {
  return mcpApp.getHostCapabilities();
}

export function getHostContext(): McpUiHostContext | undefined {
  return mcpApp.getHostContext();
}

export async function requestDisplayMode(mode: McpUiDisplayMode): Promise<McpUiDisplayMode> {
  const result = await mcpApp.requestDisplayMode({ mode });
  return result.mode;
}

export function setAppState(next: PaintStudioStatePayload): void {
  currentState = next;
  for (const listener of stateListeners) {
    listener(next);
  }
}

export function getAppState(): PaintStudioStatePayload | null {
  return currentState;
}

export function onAppStateChange(listener: (state: PaintStudioStatePayload) => void): () => void {
  stateListeners.add(listener);
  return () => stateListeners.delete(listener);
}

export function getTransferConfig(): TransferConfig {
  if (!currentState?.transfer?.token || !currentState?.transfer?.stageUrl) {
    throw new Error(
      'Paint Studio loopback transfer channel is not initialized yet. Wait for app state bootstrap to complete.'
    );
  }
  return currentState.transfer;
}

export async function ensureAppState(): Promise<PaintStudioStatePayload> {
  if (currentState?.transfer?.token) {
    return currentState;
  }
  if (!pendingStateFetch) {
    pendingStateFetch = callGetState().finally(() => {
      pendingStateFetch = null;
    });
  }
  return pendingStateFetch;
}

export function parseApiErrorMessage(bodyText: string, status: number, statusText = ''): string {
  const trimmed = bodyText.trim();
  if (trimmed) {
    try {
      const parsed = JSON.parse(trimmed) as { error?: unknown };
      if (parsed && typeof parsed === 'object' && typeof parsed.error === 'string' && parsed.error.trim()) {
        return parsed.error.trim();
      }
    } catch {
      // Plain text body
    }
    return trimmed;
  }
  return `HTTP ${status}${statusText ? `: ${statusText}` : ''}`;
}

function extractToolTextError(result: { content?: Array<{ type: string; text?: string }> }): string {
  const textPart = result.content?.find((c) => c.type === 'text' && typeof c.text === 'string');
  return textPart?.text || 'Server tool call failed.';
}

export async function callGetState(
  options?: ServerToolRequestOptions
): Promise<PaintStudioStatePayload> {
  const res = await callServerToolQueued(
    {
      name: 'paint_studio_get_state',
      arguments: {},
    },
    options
  );
  if (res.isError) {
    throw new Error(extractToolTextError(res));
  }
  const structured = res.structuredContent as unknown as PaintStudioStatePayload | undefined;
  if (!structured?.transfer?.token) {
    throw new Error('paint_studio_get_state returned invalid state payload.');
  }
  setAppState(structured);
  return structured;
}

export async function callSavePreferences(
  patch: Partial<PaintStudioPreferences> & { addRecentFile?: string },
  options?: ServerToolRequestOptions
): Promise<PaintStudioPreferences> {
  const res = await callServerToolQueued(
    {
      name: 'paint_studio_save_preferences',
      arguments: patch as Record<string, unknown>,
    },
    options
  );
  if (res.isError) {
    throw new Error(extractToolTextError(res));
  }
  const structured = res.structuredContent as { preferences?: PaintStudioPreferences } | undefined;
  if (!structured?.preferences) {
    throw new Error('paint_studio_save_preferences returned invalid response.');
  }
  if (currentState) {
    currentState = {
      ...currentState,
      preferences: structured.preferences,
      workspaceDir: structured.preferences.lastWorkspace ?? currentState.workspaceDir,
    };
  }
  return structured.preferences;
}

export async function callListFiles(
  directory?: string,
  options?: ServerToolRequestOptions
): Promise<{
  listing: BrowseListing;
  workspaceDir: string | null;
  workspaceRoots: string[];
  suggestedDirs: SuggestedDirs;
  stagedFiles: StagedFileInfo[];
}> {
  const res = await callServerToolQueued(
    {
      name: 'paint_studio_list_files',
      arguments: directory ? { directory } : {},
    },
    options
  );
  if (res.isError) {
    throw new Error(extractToolTextError(res));
  }
  return res.structuredContent as unknown as {
    listing: BrowseListing;
    workspaceDir: string | null;
    workspaceRoots: string[];
    suggestedDirs: SuggestedDirs;
    stagedFiles: StagedFileInfo[];
  };
}

export async function callSetWorkspace(
  directory: string,
  options?: ServerToolRequestOptions
): Promise<{
  workspaceDir: string;
  preferences: PaintStudioPreferences;
  listing: BrowseListing;
}> {
  const res = await callServerToolQueued(
    {
      name: 'paint_studio_set_workspace',
      arguments: { directory },
    },
    options
  );
  if (res.isError) {
    throw new Error(extractToolTextError(res));
  }
  const payload = res.structuredContent as unknown as {
    workspaceDir: string;
    preferences: PaintStudioPreferences;
    listing: BrowseListing;
  };
  if (currentState) {
    setAppState({
      ...currentState,
      workspaceDir: payload.workspaceDir,
      preferences: payload.preferences,
    });
  }
  return payload;
}

export async function callRefineImage(
  params: { stagedId: string; stylePreset?: string; prompt?: string },
  options?: {
    onprogress?: ToolProgressCallback;
    signal?: AbortSignal;
    timeout?: number;
  }
): Promise<StagedFileInfo> {
  const requestOptions: ServerToolRequestOptions = {
    signal: options?.signal,
    onprogress: options?.onprogress,
    resetTimeoutOnProgress: Boolean(options?.onprogress),
    timeout: options?.timeout ?? 120_000,
  };
  const res = await callServerToolQueued(
    {
      name: 'paint_studio_refine_image',
      arguments: {
        stagedId: params.stagedId,
        stylePreset: params.stylePreset || undefined,
        prompt: params.prompt || undefined,
      },
    },
    requestOptions
  );
  if (res.isError) {
    throw new Error(extractToolTextError(res));
  }
  const structured = res.structuredContent as unknown as StagedFileInfo | undefined;
  if (!structured?.filePath || !structured?.stagedId) {
    throw new Error('paint_studio_refine_image returned invalid staged handle.');
  }
  return structured;
}

export async function stageBinary(
  bytes: Blob | Uint8Array | ArrayBuffer,
  filename: string,
  mimeType: string
): Promise<StagedFileInfo> {
  const state = await ensureAppState();
  const body: BodyInit =
    bytes instanceof Uint8Array
      ? new Uint8Array(bytes).buffer
      : bytes;
  const res = await fetch(state.transfer.stageUrl, {
    method: 'POST',
    headers: {
      'Content-Type': mimeType,
      'X-Paint-Studio-Token': state.transfer.token,
      'X-Filename': encodeURIComponent(filename),
    },
    body,
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(parseApiErrorMessage(text, res.status, res.statusText));
  }
  return (await res.json()) as StagedFileInfo;
}

export async function openFileBinary(filePath: string): Promise<Response> {
  const state = await ensureAppState();
  const url = `${state.transfer.openUrl}?path=${encodeURIComponent(filePath)}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      'X-Paint-Studio-Token': state.transfer.token,
    },
  });
  if (!res.ok) {
    const bodyText = await res.text();
    const detail = parseApiErrorMessage(bodyText, res.status, res.statusText);
    const displayName = filePath.split(/[\\/]/).pop() || filePath;
    throw new FileOpenError(res.status, filePath, displayName, detail);
  }
  return res;
}

export async function saveFileBinary(
  bytes: Blob | Uint8Array | ArrayBuffer,
  options: { directory?: string; filename?: string; filePath?: string; mimeType: string }
): Promise<{ success: boolean; filename: string; path: string; size: number }> {
  const state = await ensureAppState();
  const headers: Record<string, string> = {
    'Content-Type': options.mimeType,
    'X-Paint-Studio-Token': state.transfer.token,
  };
  if (options.directory && options.filename) {
    headers['X-Directory'] = encodeURIComponent(options.directory);
    headers['X-Filename'] = encodeURIComponent(options.filename);
  } else if (options.filePath) {
    headers['X-File-Path'] = encodeURIComponent(options.filePath);
  }

  const body: BodyInit =
    bytes instanceof Uint8Array
      ? new Uint8Array(bytes).buffer
      : bytes;

  const res = await fetch(state.transfer.saveUrl, {
    method: 'POST',
    headers,
    body,
  });

  if (!res.ok) {
    const bodyText = await res.text();
    throw new Error(parseApiErrorMessage(bodyText, res.status, res.statusText));
  }
  return (await res.json()) as { success: boolean; filename: string; path: string; size: number };
}

export async function saveDraftBinary(
  psdBytes: Blob | Uint8Array | ArrayBuffer,
  documentName?: string | null
): Promise<DraftMeta> {
  const state = await ensureAppState();
  const headers: Record<string, string> = {
    'Content-Type': 'image/vnd.adobe.photoshop',
    'X-Paint-Studio-Token': state.transfer.token,
  };
  if (documentName?.trim()) {
    headers['X-Document-Name'] = encodeURIComponent(documentName.trim());
  }
  const body: BodyInit =
    psdBytes instanceof Uint8Array ? new Uint8Array(psdBytes).buffer : psdBytes;
  const res = await fetch(state.transfer.draftUrl, {
    method: 'POST',
    headers,
    body,
  });
  if (!res.ok) {
    const bodyText = await res.text();
    throw new Error(parseApiErrorMessage(bodyText, res.status, res.statusText));
  }
  return (await res.json()) as DraftMeta;
}

export async function loadDraftBinary(): Promise<{ buffer: ArrayBuffer; documentName: string | null } | null> {
  const state = await ensureAppState();
  const res = await fetch(state.transfer.draftUrl, {
    method: 'GET',
    headers: {
      'X-Paint-Studio-Token': state.transfer.token,
    },
  });
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    const bodyText = await res.text();
    throw new Error(parseApiErrorMessage(bodyText, res.status, res.statusText));
  }
  const rawName = res.headers.get('x-document-name');
  const documentName = rawName ? decodeURIComponent(rawName) : null;
  const buffer = await res.arrayBuffer();
  return { buffer, documentName };
}

export async function clearDraftBinary(): Promise<void> {
  const state = await ensureAppState();
  const res = await fetch(state.transfer.draftUrl, {
    method: 'DELETE',
    headers: {
      'X-Paint-Studio-Token': state.transfer.token,
    },
  });
  if (!res.ok && res.status !== 404) {
    const bodyText = await res.text();
    throw new Error(parseApiErrorMessage(bodyText, res.status, res.statusText));
  }
}

export async function refineStagedImage(
  stagedId: string,
  stylePreset: string,
  prompt?: string,
  options?: {
    onprogress?: ToolProgressCallback;
    signal?: AbortSignal;
  }
): Promise<Blob> {
  const refinedHandle = await callRefineImage(
    { stagedId, stylePreset, prompt },
    {
      onprogress: options?.onprogress,
      signal: options?.signal,
    }
  );
  const res = await openFileBinary(refinedHandle.filePath);
  return await res.blob();
}

export async function downloadViaHostOrBrowser(options: {
  blob: Blob;
  filename: string;
  mimeType: string;
  triggerBrowserFallback: () => void;
  app?: Pick<App, 'getHostCapabilities' | 'downloadFile'>;
  stageForLink?: (
    blob: Blob,
    filename: string,
    mimeType: string
  ) => Promise<{ resourceUri: string }>;
}): Promise<'host' | 'cancelled' | 'browser'> {
  const appClient = options.app ?? mcpApp;
  const caps = appClient.getHostCapabilities();
  if (caps?.downloadFile) {
    try {
      let res: { isError?: boolean } | undefined;
      // For payloads > 512 KiB, stage over loopback and pass a resource_link to stay well under WebSocket caps
      if (options.blob.size > MAX_INLINE_BINARY_BYTES) {
        const stageFn = options.stageForLink ?? stageBinary;
        const staged = await stageFn(options.blob, options.filename, options.mimeType);
        res = await appClient.downloadFile({
          contents: [
            {
              type: 'resource_link',
              uri: staged.resourceUri,
              name: options.filename,
              mimeType: options.mimeType,
            },
          ],
        });
      } else {
        const bytes = new Uint8Array(await options.blob.arrayBuffer());
        res = await appClient.downloadFile({
          contents: [
            {
              type: 'resource',
              resource: {
                uri: `file:///${encodeURIComponent(options.filename)}`,
                mimeType: options.mimeType,
                blob: uint8ArrayToBase64(bytes),
              },
            },
          ],
        });
      }
      // SEP-1865: isError: true signals user cancellation or host policy denial — do not fall through to browser download
      if (res?.isError) {
        return 'cancelled';
      }
      return 'host';
    } catch (err) {
      console.warn('[Paint Studio] ui/download-file unavailable, falling back to browser download:', err);
    }
  }

  options.triggerBrowserFallback();
  return 'browser';
}

export function supportsContextResourceLink(caps?: McpUiHostCapabilities | null): boolean {
  const ctxCap = caps?.updateModelContext;
  if (!ctxCap) return false;
  const keys = Object.keys(ctxCap);
  return Boolean(ctxCap.resourceLink) || keys.length === 0;
}

export async function sendChatMessage(
  text: string,
  options?: {
    imageBlob?: Blob;
    mimeType?: string;
    resourceLink?: { uri: string; name: string; mimeType: string; description?: string };
    app?: Pick<App, 'getHostCapabilities' | 'sendMessage'>;
  }
): Promise<void> {
  const appClient = options?.app ?? mcpApp;
  const caps = appClient.getHostCapabilities();
  if (!caps?.message) {
    throw new Error('This host view does not support sending chat messages.');
  }

  const content: McpUiMessageRequest['params']['content'] = [{ type: 'text', text }];

  if (
    caps.message.image &&
    options?.imageBlob &&
    options.imageBlob.size > 0 &&
    options.imageBlob.size <= MAX_INLINE_BINARY_BYTES
  ) {
    const bytes = new Uint8Array(await options.imageBlob.arrayBuffer());
    content.push({
      type: 'image',
      data: uint8ArrayToBase64(bytes),
      mimeType: options.mimeType || options.imageBlob.type || 'image/png',
    });
  } else if (caps.message.resourceLink && options?.resourceLink) {
    content.push({
      type: 'resource_link',
      uri: options.resourceLink.uri,
      name: options.resourceLink.name,
      mimeType: options.resourceLink.mimeType,
      description: options.resourceLink.description,
    });
  }

  const result = await appClient.sendMessage({
    role: 'user',
    content,
  });
  if (result?.isError) {
    throw new Error('Host rejected the chat message.');
  }
}

export async function attachToModelContext(options: {
  text?: string;
  resourceUri: string;
  name: string;
  mimeType: string;
  description?: string;
  imageBlob?: Blob;
  app?: Pick<App, 'getHostCapabilities' | 'updateModelContext'>;
}): Promise<void> {
  const appClient = options.app ?? mcpApp;
  const caps = appClient.getHostCapabilities();
  if (!caps?.updateModelContext) {
    throw new Error('This host view does not support updating model context.');
  }

  const content: NonNullable<McpUiUpdateModelContextRequest['params']['content']> = [];

  if (supportsContextResourceLink(caps)) {
    content.push({
      type: 'resource_link',
      uri: options.resourceUri,
      name: options.name,
      mimeType: options.mimeType,
      description: options.description,
    });
  }

  if (
    caps.updateModelContext.image &&
    options.imageBlob &&
    options.imageBlob.size > 0 &&
    options.imageBlob.size <= MAX_INLINE_BINARY_BYTES
  ) {
    const bytes = new Uint8Array(await options.imageBlob.arrayBuffer());
    content.push({
      type: 'image',
      data: uint8ArrayToBase64(bytes),
      mimeType: options.mimeType || options.imageBlob.type || 'image/png',
    });
  }

  const trimmedText = options.text?.trim();
  if (trimmedText) {
    content.push({ type: 'text', text: trimmedText });
  } else if (content.length === 0) {
    content.push({
      type: 'text',
      text: `${options.name}\nResource: ${options.resourceUri}`,
    });
  }

  await appClient.updateModelContext({ content });
}

export async function clearModelContext(
  app?: Pick<App, 'getHostCapabilities' | 'updateModelContext'>
): Promise<void> {
  const appClient = app ?? mcpApp;
  const caps = appClient.getHostCapabilities();
  if (!caps?.updateModelContext) return;
  await appClient.updateModelContext({ content: [] });
}

export function getStudioMode(): StudioMode {
  return window.innerWidth >= 720 ? 'full' : 'preview';
}
