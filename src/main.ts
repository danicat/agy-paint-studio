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

import './style.css';
import { CanvasEngine } from './engine/CanvasEngine.ts';
import { AgentDock } from './ui/AgentDock.ts';
import { mountAiRefineBar } from './ui/AiRefineBar.ts';
import { Header } from './ui/Header.ts';
import { LayerPanel } from './ui/LayerPanel.ts';
import { NotificationManager } from './ui/Notification.ts';
import { PropertyBar } from './ui/PropertyBar.ts';
import { SettingsDialog } from './ui/SettingsDialog.ts';
import { Toolbar } from './ui/Toolbar.ts';
import { installClipboardAndDropHandlers } from './utils/clipboard.ts';
import { loadBlobOrFileIntoEngine } from './utils/imageIO.ts';
import { parsePsd, serializePsd } from './utils/psd.ts';
import {
  FileOpenError,
  callSavePreferences,
  clearDraftBinary,
  ensureAppState,
  getHostContext,
  getStudioMode,
  initMcpApp,
  loadDraftBinary,
  openFileBinary,
  saveDraftBinary,
  setUserThemePreference,
  type InitialFileSpec,
  type PaintStudioOpenPayload,
  type StudioMode,
} from './utils/api.ts';

function applyStudioModeClasses(mode: StudioMode): void {
  const modeClass = mode === 'preview' ? 'studio-mode-preview' : 'studio-mode-full';
  for (const el of [
    document.body,
    document.getElementById('app'),
    document.getElementById('app-root'),
  ]) {
    if (!el) continue;
    el.classList.remove('studio-mode-preview', 'studio-mode-full');
    el.classList.add('studio-container', modeClass);
  }
}

async function loadInitialFile(engine: CanvasEngine, fileSpec: InitialFileSpec): Promise<void> {
  NotificationManager.info(`Opening "${fileSpec.name}"...`);
  const res = await openFileBinary(fileSpec.path);
  if (fileSpec.ext === '.psd' || fileSpec.name.toLowerCase().endsWith('.psd')) {
    const buffer = await res.arrayBuffer();
    parsePsd(buffer, engine);
    engine.fitToViewport();
    NotificationManager.success(`Opened PSD "${fileSpec.name}" with layers`);
    return;
  }

  const blob = await res.blob();
  const { width, height } = await loadBlobOrFileIntoEngine(engine, blob, fileSpec.name, {
    asNewLayer: Boolean(fileSpec.asLayer),
    fitToViewport: !fileSpec.asLayer,
  });
  NotificationManager.success(
    fileSpec.asLayer
      ? `Inserted "${fileSpec.name}" as layer`
      : `Opened "${fileSpec.name}" (${width}×${height})`
  );
}

async function initStudio(): Promise<void> {
  try {
    const mode = getStudioMode();
    applyStudioModeClasses(mode);

    const viewportContainer = document.getElementById('canvas-viewport-container');
    const workspaceBody = document.getElementById('workspace-body');
    const headerBar = document.getElementById('header-bar');
    const propertyBarContainer = document.getElementById('property-bar');
    const aiRefineBarContainer = document.getElementById('ai-refine-bar');
    const toolbarContainer = document.getElementById('toolbar-container');
    const layersContainer = document.getElementById('layers-container');
    const agentDockContainer = document.getElementById('agent-dock');

    if (
      !viewportContainer ||
      !headerBar ||
      !toolbarContainer ||
      !layersContainer ||
      !agentDockContainer
    ) {
      throw new Error(
        'Required DOM containers not found for Paint Studio. Missing elements: ' +
          [
            !viewportContainer && '#canvas-viewport-container',
            !headerBar && '#header-bar',
            !toolbarContainer && '#toolbar-container',
            !layersContainer && '#layers-container',
            !agentDockContainer && '#agent-dock',
          ]
            .filter(Boolean)
            .join(', ')
      );
    }

    let userHasEdited = false;
    let applyingInitialPrefs = false;
    let suppressDraftAutosave = false;
    let autosaveEnabled = true;
    let draftRestored = false;
    let receivedToolResult = false;
    let connected = false;

    let prefTimer: ReturnType<typeof setTimeout> | null = null;
    let draftTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingDraftSave: Promise<unknown> | null = null;

    const clearPendingDraft = () => {
      if (draftTimer) {
        clearTimeout(draftTimer);
        draftTimer = null;
      }
      userHasEdited = false;
      if (connected) {
        void clearDraftBinary().catch((err) => {
          console.warn('[Paint Studio] Failed to clear saved draft:', err);
        });
      }
    };

    const engine = new CanvasEngine(viewportContainer, 800, 600);

    let settingsDialog: SettingsDialog | null = null;
    let agentDock: AgentDock | null = null;

    const header = new Header(engine, headerBar, {
      onDocumentReset: clearPendingDraft,
      onOpenSettings: () => settingsDialog?.open(),
      onNewCanvas: (w, h) => {
        suppressDraftAutosave = true;
        try {
          engine.resizeDocument(w, h);
          engine.initDefaultDocument();
          engine.fitToViewport();
        } finally {
          suppressDraftAutosave = false;
        }
        header.setCurrentDocumentName(null);
        clearPendingDraft();
        agentDock?.refreshChips();
        NotificationManager.success(`Created new canvas (${w}×${h})`);
      },
      onResizeCanvas: (w, h) => {
        engine.resizeDocument(w, h);
        engine.fitToViewport();
        agentDock?.refreshChips();
        NotificationManager.success(`Resized canvas to ${w}×${h}`);
      },
    });

    let propertyBar: PropertyBar | null = null;
    const aiRefine = aiRefineBarContainer
      ? mountAiRefineBar(aiRefineBarContainer, engine, {
          onVisibilityChange: (open) => {
            propertyBar?.setAiRefineExpanded(open);
          },
        })
      : null;

    const clipboardHandlers = installClipboardAndDropHandlers({
      engine,
      dropTarget: workspaceBody ?? viewportContainer,
      getDocumentName: () => header.getCurrentDocumentName(),
      setDocumentName: (name) => header.setCurrentDocumentName(name),
      onDocumentReplaced: clearPendingDraft,
      onCanvasChanged: () => agentDock?.refreshChips(),
    });

    propertyBar = propertyBarContainer
      ? new PropertyBar(engine, propertyBarContainer, {
          onToggleAiRefine: () => aiRefine?.toggle() ?? false,
          onPasteTrigger: () => clipboardHandlers.triggerPasteAction(),
        })
      : null;

    const persistPreferencesNow = async (): Promise<void> => {
      if (!connected || applyingInitialPrefs) return;
      await callSavePreferences({
        brushSize: engine.brushSize,
        brushOpacity: engine.brushOpacity,
        primaryColor: engine.primaryColor,
        secondaryColor: engine.secondaryColor,
      });
    };

    const schedulePrefPersist = () => {
      if (!connected || applyingInitialPrefs) return;
      if (prefTimer) clearTimeout(prefTimer);
      prefTimer = setTimeout(() => {
        prefTimer = null;
        void persistPreferencesNow().catch((err) => {
          console.warn('[Paint Studio] Failed to persist preferences:', err);
        });
      }, 450);
    };

    const toolbar = new Toolbar(engine, toolbarContainer, {
      onToolSizeAdjusted: schedulePrefPersist,
      onToggleAiRefine: () => {
        aiRefine?.toggle();
      },
    });

    new LayerPanel(engine, layersContainer, {
      onClose: () => header.setDrawer(null),
    });

    agentDock = new AgentDock(engine, agentDockContainer, {
      getDocumentName: () => header.getCurrentDocumentName(),
    });

    settingsDialog = new SettingsDialog({
      onAutosaveChanged: (enabled) => {
        autosaveEnabled = enabled;
        if (!enabled && draftTimer) {
          clearTimeout(draftTimer);
          draftTimer = null;
        }
      },
      onDraftCleared: () => {
        userHasEdited = false;
      },
      onSaveDirectoryChanged: (dir) => {
        header.setDefaultSaveDirectory(dir);
      },
    });

    requestAnimationFrame(() => {
      engine.fitToViewport();
    });

    let currentMode = mode;
    window.addEventListener('resize', () => {
      const nextMode = getStudioMode();
      if (nextMode !== currentMode) {
        currentMode = nextMode;
        applyStudioModeClasses(nextMode);
        requestAnimationFrame(() => {
          engine.fitToViewport();
        });
      }
    });

    const persistDraftNow = async (): Promise<void> => {
      if (!connected || suppressDraftAutosave || !autosaveEnabled || !userHasEdited) return;
      try {
        const psdBuffer = serializePsd(engine);
        const blob = new Blob([psdBuffer], { type: 'image/vnd.adobe.photoshop' });
        const savePromise = saveDraftBinary(blob, header.getCurrentDocumentName());
        pendingDraftSave = savePromise;
        try {
          await savePromise;
        } finally {
          if (pendingDraftSave === savePromise) {
            pendingDraftSave = null;
          }
        }
      } catch (err) {
        console.warn('[Paint Studio] Draft autosave failed:', err);
      }
    };

    const scheduleDraftAutosave = () => {
      if (!connected || suppressDraftAutosave || !autosaveEnabled || !userHasEdited) return;
      if (draftTimer) clearTimeout(draftTimer);
      draftTimer = setTimeout(() => {
        draftTimer = null;
        void persistDraftNow();
      }, 1200);
    };

    const flushPendingSaves = async (): Promise<void> => {
      const flushes: Promise<unknown>[] = [];
      if (prefTimer) {
        clearTimeout(prefTimer);
        prefTimer = null;
        flushes.push(persistPreferencesNow().catch(() => {}));
      }
      if (draftTimer) {
        clearTimeout(draftTimer);
        draftTimer = null;
        flushes.push(persistDraftNow());
      } else if (pendingDraftSave) {
        flushes.push(pendingDraftSave.catch(() => {}));
      }
      if (flushes.length > 0) {
        await Promise.allSettled(flushes);
      }
    };

    engine.addHistoryChangeListener(() => {
      if (suppressDraftAutosave) return;
      if (engine.history.canUndo()) {
        userHasEdited = true;
        scheduleDraftAutosave();
      }
    });

    const applyPayload = async (payload: PaintStudioOpenPayload) => {
      const prefs = payload.preferences;
      if (prefs && !applyingInitialPrefs) {
        applyingInitialPrefs = true;
        try {
          autosaveEnabled = prefs.autosaveDraft !== false;
          if (prefs.theme === 'host' || prefs.theme === 'light' || prefs.theme === 'dark') {
            setUserThemePreference(prefs.theme);
          }
          header.applySavedDefaults({
            lastSaveDirectory: prefs.lastSaveDirectory,
            lastSaveBasename: prefs.lastSaveBasename,
          });
          if (!userHasEdited) {
            if (typeof prefs.brushSize === 'number') {
              engine.brushSize = prefs.brushSize;
            }
            if (typeof prefs.brushOpacity === 'number') {
              engine.brushOpacity = prefs.brushOpacity;
            }
            if (prefs.primaryColor) {
              engine.primaryColor = prefs.primaryColor;
            }
            if (prefs.secondaryColor) {
              engine.secondaryColor = prefs.secondaryColor;
            }
            toolbar.updateColorSwatches();
            propertyBar?.syncActiveTool(engine.activeTool);
          }
        } finally {
          applyingInitialPrefs = false;
        }
      }

      if (payload.initialFileError) {
        NotificationManager.fileNotFound({
          displayName: payload.initialFileError.displayName,
          filePath: payload.initialFileError.filePath,
          onOpenBlankCanvas: () => {
            suppressDraftAutosave = true;
            try {
              engine.resizeDocument(
                payload.canvasDefaults?.width ?? 800,
                payload.canvasDefaults?.height ?? 600
              );
              engine.initDefaultDocument();
              engine.fitToViewport();
            } finally {
              suppressDraftAutosave = false;
            }
            header.setCurrentDocumentName(null);
            clearPendingDraft();
            agentDock.refreshChips();
          },
        });
        return;
      }

      if (payload.initialFile) {
        const isLayerInsert = Boolean(payload.initialFile.asLayer);
        if (!isLayerInsert) {
          suppressDraftAutosave = true;
        }
        try {
          await loadInitialFile(engine, payload.initialFile);
          if (!isLayerInsert) {
            header.setCurrentDocumentName(payload.initialFile.name);
            clearPendingDraft();
          }
          agentDock.refreshChips();
        } catch (err) {
          if (err instanceof FileOpenError && err.statusCode === 404) {
            NotificationManager.fileNotFound({
              displayName: err.displayName,
              filePath: err.filePath,
              onOpenBlankCanvas: () => {
                suppressDraftAutosave = true;
                try {
                  engine.resizeDocument(800, 600);
                  engine.initDefaultDocument();
                  engine.fitToViewport();
                } finally {
                  suppressDraftAutosave = false;
                }
                header.setCurrentDocumentName(null);
                clearPendingDraft();
                agentDock.refreshChips();
              },
            });
          } else {
            NotificationManager.error(
              'Failed to Open File',
              err instanceof Error ? err.message : String(err)
            );
          }
        } finally {
          if (!isLayerInsert) {
            suppressDraftAutosave = false;
          }
        }
        return;
      }

      if (
        !userHasEdited &&
        !payload.initialFile &&
        payload.canvasDefaults &&
        (payload.canvasDefaults.width !== engine.width ||
          payload.canvasDefaults.height !== engine.height)
      ) {
        suppressDraftAutosave = true;
        try {
          engine.resizeDocument(payload.canvasDefaults.width, payload.canvasDefaults.height);
          engine.initDefaultDocument();
          engine.fitToViewport();
        } finally {
          suppressDraftAutosave = false;
        }
        clearPendingDraft();
        agentDock.refreshChips();
        return;
      }

      // Restore autosaved multi-layer draft on clean {} reopen when no file or explicit size was requested
      if (
        !userHasEdited &&
        !draftRestored &&
        autosaveEnabled &&
        !payload.initialFile &&
        !payload.canvasDefaults &&
        payload.draft
      ) {
        draftRestored = true;
        suppressDraftAutosave = true;
        try {
          const loaded = await loadDraftBinary();
          if (loaded) {
            parsePsd(loaded.buffer, engine);
            engine.fitToViewport();
            if (loaded.documentName) {
              header.setCurrentDocumentName(loaded.documentName);
            }
            agentDock.refreshChips();
            NotificationManager.info('Restored unsaved canvas draft');
          }
        } catch (err) {
          console.warn('[Paint Studio] Failed to restore canvas draft:', err);
        } finally {
          suppressDraftAutosave = false;
        }
      }
    };

    let pendingToolResultPayload: PaintStudioOpenPayload | null = null;

    // Register all MCP App v2 listeners and teardown handler BEFORE connect()
    await initMcpApp({
      onToolInput: ({ arguments: args }) => {
        const fileArg = typeof args?.file === 'string' ? args.file.trim() : '';
        if (fileArg) {
          const name = fileArg.split(/[\\/]/).pop() || fileArg;
          NotificationManager.info(`Loading "${name}"...`);
        }
      },
      onToolResult: (result) => {
        receivedToolResult = true;
        if (result.isError) {
          const textPart = result.content?.find((c) => c.type === 'text');
          const msg =
            textPart && 'text' in textPart && typeof textPart.text === 'string'
              ? textPart.text
              : 'Tool execution failed.';
          NotificationManager.error('Paint Studio Error', msg);
          return;
        }
        const structured = result.structuredContent as unknown as PaintStudioOpenPayload | undefined;
        if (structured) {
          if (connected) {
            void applyPayload(structured);
          } else {
            pendingToolResultPayload = structured;
          }
        }
      },
      onToolCancelled: (params) => {
        NotificationManager.info(
          params.reason ? `Cancelled: ${params.reason}` : 'Operation cancelled'
        );
      },
      onHostContextChanged: (ctx) => {
        header.syncHostContext(ctx);
        agentDock.syncCapabilities();
        if (ctx.displayMode !== undefined) {
          requestAnimationFrame(() => {
            engine.fitToViewport();
          });
        }
      },
      onTeardown: flushPendingSaves,
    });

    connected = true;
    header.syncHostContext(getHostContext());
    agentDock.syncCapabilities();

    // Always bootstrap transfer token & state strictly from visibility:["app"] paint_studio_get_state
    const appState = await ensureAppState();

    // Eagerly persist tool preferences as edits occur (complementing onteardown for hosts without teardown)
    engine.addColorChangeListener(schedulePrefPersist);
    propertyBarContainer?.addEventListener('change', schedulePrefPersist);

    if (pendingToolResultPayload) {
      const queued = pendingToolResultPayload;
      pendingToolResultPayload = null;
      await applyPayload(queued);
    } else if (!receivedToolResult) {
      await applyPayload(appState);
    }
  } catch (err: unknown) {
    console.error('[Paint Studio] Initialization error:', err);
    NotificationManager.fatal('Application Initialization Failed', err);
  }
}

if (document.readyState === 'loading') {
  window.addEventListener(
    'DOMContentLoaded',
    () => {
      void initStudio();
    },
    { once: true }
  );
} else {
  void initStudio();
}

window.addEventListener('error', (event) => {
  console.error('[Paint Studio] Uncaught Window Error:', event);
  NotificationManager.fatal('Uncaught Runtime Error', event.error || event.message);
});

window.addEventListener('unhandledrejection', (event) => {
  console.error('[Paint Studio] Unhandled Promise Rejection:', event);
  NotificationManager.fatal('Unhandled Promise Rejection', event.reason);
});
