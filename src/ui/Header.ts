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

import type { McpUiHostContext } from '@modelcontextprotocol/ext-apps';
import logoSvg from '../../assets/logo.svg?raw';
import type { CanvasEngine } from '../engine/CanvasEngine.ts';
import { SelectionTool } from '../engine/tools/SelectionTool.ts';
import {
  clearDraftBinary,
  getHostContext,
  requestDisplayMode,
} from '../utils/api.ts';
import { loadBlobOrFileIntoEngine } from '../utils/imageIO.ts';
import { importPsdFile } from '../utils/psd.ts';
import { installToolbarFocusgroupFallback, upgradeToolbarTooltips } from './a11y.ts';
import { CanvasDrawer } from './CanvasDrawer.ts';
import { FilesModal } from './FilesModal.ts';
import { ICONS } from './icons.ts';
import { shouldIgnoreCanvasShortcut } from './Modal.ts';
import { NotificationManager } from './Notification.ts';
import {
  closeSaveExportDrawer,
  isSaveExportDrawerOpen,
  openSaveExportModal,
  type SaveExportState,
  type SaveFormat,
} from './SaveExportModal.ts';

export type StageDrawerName = 'layers' | 'canvas' | 'files' | 'save';

export interface HeaderOptions {
  onDocumentReset?: () => void;
  onOpenSettings?: () => void;
  onNewCanvas?: (width: number, height: number) => void;
  onResizeCanvas?: (width: number, height: number) => void;
}

/**
 * Zone 1: Compact Single-Row Top Bar (40px).
 *
 * Left: Logo SVG + wordmark (hidden <480px) + bare active filename pill only.
 * Right: Icon-only toolbar [Undo, Redo | Open, Layers, Save, Fullscreen?, Settings].
 * Coordinates exclusive inline Zone 3 drawers (layers / files / save) with zero popups.
 */
export class Header {
  private engine: CanvasEngine;
  private container: HTMLElement;
  private canvasDrawer: CanvasDrawer;
  private filesDrawer: FilesModal;
  private saveExportState: SaveExportState = {
    lastSaveDirectory: '',
    lastSaveBasename: '',
  };
  private currentDocumentName: string | null = null;
  private onDocumentReset: (() => void) | null = null;
  private onOpenSettings: (() => void) | null = null;
  private isFullscreen = false;
  private activeDrawer: StageDrawerName | null = null;

  constructor(engine: CanvasEngine, container: HTMLElement, options: HeaderOptions = {}) {
    this.engine = engine;
    this.container = container;
    this.onDocumentReset = options.onDocumentReset ?? null;
    this.onOpenSettings = options.onOpenSettings ?? null;

    this.render();

    this.canvasDrawer = new CanvasDrawer({
      engine,
      onNewCanvas: (w, h) => {
        if (options.onNewCanvas) {
          options.onNewCanvas(w, h);
        } else {
          this.engine.resizeDocument(w, h);
          this.engine.initDefaultDocument();
          this.engine.fitToViewport();
          this.setCurrentDocumentName(null);
          this.notifyDocumentReset();
        }
      },
      onResizeCanvas: (w, h) => {
        if (options.onResizeCanvas) {
          options.onResizeCanvas(w, h);
        } else {
          this.engine.resizeDocument(w, h);
          this.engine.fitToViewport();
        }
      },
      onVisibilityChange: (open) => {
        if (!open && this.activeDrawer === 'canvas') {
          this.activeDrawer = null;
        } else if (open) {
          this.activeDrawer = 'canvas';
        }
        this.syncDrawerButtons();
      },
    });

    this.filesDrawer = new FilesModal(engine, {
      onPickLocalFile: () => {
        const input = this.container.querySelector('#hidden-open-any-input') as HTMLInputElement | null;
        input?.click();
      },
      onFileOpened: (filename) => {
        this.setCurrentDocumentName(filename);
        this.notifyDocumentReset();
        this.syncDrawerButtons();
      },
      onVisibilityChange: (open) => {
        if (!open && this.activeDrawer === 'files') {
          this.activeDrawer = null;
        } else if (open) {
          this.activeDrawer = 'files';
        }
        this.syncDrawerButtons();
      },
    });

    this.bindEvents();

    this.engine.addHistoryChangeListener(() => {
      this.syncHistoryButtons();
    });
    this.syncHistoryButtons();
    this.syncHostContext(getHostContext());

    const actionsToolbar = this.container.querySelector('.header-actions') as HTMLElement | null;
    if (actionsToolbar) {
      installToolbarFocusgroupFallback(actionsToolbar);
    }
    upgradeToolbarTooltips(this.container);
  }

  private notifyDocumentReset(): void {
    if (this.onDocumentReset) {
      this.onDocumentReset();
    } else {
      void clearDraftBinary().catch(() => {});
    }
  }

  public setCurrentDocumentName(name: string | null): void {
    this.currentDocumentName = name ? name.trim() || null : null;
    const pill = this.container.querySelector('#active-file-pill') as HTMLElement | null;
    if (pill) {
      const bareName = this.currentDocumentName
        ? this.currentDocumentName.split(/[\\/]/).pop() || this.currentDocumentName
        : 'Untitled';
      pill.textContent = bareName;
      pill.title = bareName;
    }
  }

  public getCurrentDocumentName(): string | null {
    return this.currentDocumentName || this.saveExportState.lastSaveBasename || null;
  }

  public applySavedDefaults(defaults: {
    lastSaveDirectory?: string | null;
    lastSaveBasename?: string | null;
  }): void {
    if (!this.saveExportState.lastSaveDirectory && defaults.lastSaveDirectory) {
      this.saveExportState.lastSaveDirectory = defaults.lastSaveDirectory;
    }
    if (!this.saveExportState.lastSaveBasename && defaults.lastSaveBasename) {
      this.saveExportState.lastSaveBasename = defaults.lastSaveBasename;
    }
  }

  public setDefaultSaveDirectory(dir: string): void {
    this.saveExportState.lastSaveDirectory = dir.trim();
  }

  public closeAllDrawers(): void {
    this.setDrawer(null);
  }

  public setDrawer(next: StageDrawerName | null, saveFormat: SaveFormat = 'psd'): void {
    const layersEl = document.getElementById('layers-container');

    if (next !== 'canvas' && this.canvasDrawer.isOpen()) {
      this.canvasDrawer.close();
    }
    if (next !== 'files' && this.filesDrawer.isOpen()) {
      this.filesDrawer.close();
    }
    if (next !== 'save' && isSaveExportDrawerOpen()) {
      closeSaveExportDrawer();
    }
    if (next !== 'layers' && layersEl && !layersEl.hidden) {
      layersEl.hidden = true;
    }

    this.activeDrawer = next;

    if (next === 'layers' && layersEl) {
      layersEl.hidden = false;
    } else if (next === 'canvas') {
      this.canvasDrawer.open();
    } else if (next === 'files') {
      this.filesDrawer.open();
    } else if (next === 'save') {
      openSaveExportModal({
        engine: this.engine,
        initialFormat: saveFormat,
        state: this.saveExportState,
        onSaved: (filename) => {
          this.setCurrentDocumentName(filename);
          this.notifyDocumentReset();
        },
        onVisibilityChange: (open) => {
          if (!open && this.activeDrawer === 'save') {
            this.activeDrawer = null;
          } else if (open) {
            this.activeDrawer = 'save';
          }
          this.syncDrawerButtons();
        },
      });
    }

    this.syncDrawerButtons();
    requestAnimationFrame(() => {
      this.engine.fitToViewport();
    });
  }

  private toggleDrawer(drawer: StageDrawerName, saveFormat: SaveFormat = 'psd'): void {
    if (this.activeDrawer === drawer) {
      this.setDrawer(null);
    } else {
      this.setDrawer(drawer, saveFormat);
    }
  }

  private syncDrawerButtons(): void {
    const canvasBtn = this.container.querySelector('#canvas-size-btn');
    const openBtn = this.container.querySelector('#open-file-btn');
    const layersBtn = this.container.querySelector('#layers-toggle-btn');
    const saveBtn = this.container.querySelector('#save-psd-btn');

    canvasBtn?.setAttribute('aria-pressed', String(this.activeDrawer === 'canvas'));
    openBtn?.setAttribute('aria-pressed', String(this.activeDrawer === 'files'));
    layersBtn?.setAttribute('aria-pressed', String(this.activeDrawer === 'layers'));
    saveBtn?.setAttribute('aria-pressed', String(this.activeDrawer === 'save'));
  }

  private syncHistoryButtons(): void {
    const undoBtn = this.container.querySelector('#undo-btn') as HTMLButtonElement | null;
    const redoBtn = this.container.querySelector('#redo-btn') as HTMLButtonElement | null;
    const canUndo = this.engine.history.canUndo();
    const canRedo = this.engine.history.canRedo();

    if (undoBtn) {
      undoBtn.setAttribute('aria-disabled', String(!canUndo));
    }
    if (redoBtn) {
      redoBtn.setAttribute('aria-disabled', String(!canRedo));
    }
  }

  public syncHostContext(ctx?: McpUiHostContext | null): void {
    const hostCtx = ctx ?? getHostContext();
    const fullscreenBtn = this.container.querySelector('#fullscreen-btn') as HTMLButtonElement | null;
    if (!fullscreenBtn) return;

    const available = hostCtx?.availableDisplayModes ?? getHostContext()?.availableDisplayModes ?? [];
    const canFullscreen = available.includes('fullscreen');
    fullscreenBtn.style.display = canFullscreen ? '' : 'none';

    const displayMode = hostCtx?.displayMode ?? getHostContext()?.displayMode;
    this.isFullscreen = displayMode === 'fullscreen';
    fullscreenBtn.setAttribute('aria-pressed', String(this.isFullscreen));
    const label = this.isFullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen';
    fullscreenBtn.setAttribute('aria-label', label);
    fullscreenBtn.setAttribute('data-tip', label);
    fullscreenBtn.innerHTML = this.isFullscreen ? ICONS.compress : ICONS.expand;
    document.getElementById('app-root')?.classList.toggle('display-mode-fullscreen', this.isFullscreen);
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="header-left">
        <div class="app-brand" title="Paint Studio">
          <div class="brand-logo">${logoSvg}</div>
          <span class="app-title">Paint Studio</span>
        </div>
        <span id="active-file-pill" class="active-file-pill" title="Untitled">Untitled</span>

        <input type="file" id="hidden-open-any-input" accept="image/*,.psd,application/octet-stream" style="display: none;">
        <input type="file" id="hidden-import-layer-input" accept="image/*" style="display: none;">
      </div>

      <div class="header-actions" role="toolbar" focusgroup="toolbar wrap" aria-label="Canvas actions">
        <button
          type="button"
          id="undo-btn"
          class="icon-btn"
          title="Undo (⌘Z)"
          aria-label="Undo"
          aria-disabled="true"
          data-tip="Undo"
          data-kbd="⌘Z"
          data-axis="block-end"
        >${ICONS.undo}</button>
        <button
          type="button"
          id="redo-btn"
          class="icon-btn"
          title="Redo (⇧⌘Z)"
          aria-label="Redo"
          aria-disabled="true"
          data-tip="Redo"
          data-kbd="⇧⌘Z"
          data-axis="block-end"
        >${ICONS.redo}</button>

        <span class="h-sep" aria-hidden="true"></span>

        <button
          type="button"
          id="canvas-size-btn"
          class="icon-btn"
          title="Canvas Size / New (⌘N)"
          aria-label="Canvas size or new canvas"
          aria-pressed="false"
          data-tip="Canvas Size / New"
          data-kbd="⌘N"
          data-axis="block-end"
        >${ICONS.canvasSize}</button>
        <button
          type="button"
          id="open-file-btn"
          class="icon-btn"
          title="Open File or Workspace (⌘O)"
          aria-label="Open file or workspace"
          aria-pressed="false"
          data-tip="Open File"
          data-kbd="⌘O"
          data-axis="block-end"
        >${ICONS.folder}</button>
        <button
          type="button"
          id="layers-toggle-btn"
          class="icon-btn"
          title="Toggle Layers Drawer"
          aria-label="Toggle layers drawer"
          aria-pressed="false"
          data-tip="Layers"
          data-axis="block-end"
        >${ICONS.layers}</button>
        <button
          type="button"
          id="save-psd-btn"
          class="icon-btn"
          title="Save & Export (⌘S)"
          aria-label="Save and export"
          aria-pressed="false"
          data-tip="Save / Export"
          data-kbd="⌘S"
          data-axis="block-end"
        >${ICONS.save}</button>
        <button
          type="button"
          id="fullscreen-btn"
          class="icon-btn"
          title="Enter Fullscreen"
          aria-label="Enter Fullscreen"
          aria-pressed="false"
          data-tip="Enter Fullscreen"
          data-axis="block-end"
          style="display: none;"
        >${ICONS.expand}</button>
        <button
          type="button"
          id="settings-btn"
          class="icon-btn"
          title="Settings (⌘,)"
          aria-label="Paint Studio Settings"
          data-tip="Settings"
          data-kbd="⌘,"
          data-axis="block-end"
        >${ICONS.settings}</button>
      </div>
    `;
  }

  private bindEvents(): void {
    this.container.querySelector('#undo-btn')?.addEventListener('click', () => {
      if (this.engine.history.canUndo()) {
        this.engine.undo();
      }
    });
    this.container.querySelector('#redo-btn')?.addEventListener('click', () => {
      if (this.engine.history.canRedo()) {
        this.engine.redo();
      }
    });

    this.container.querySelector('#canvas-size-btn')?.addEventListener('click', () => {
      this.toggleDrawer('canvas');
    });
    this.container.querySelector('#open-file-btn')?.addEventListener('click', () => {
      this.toggleDrawer('files');
    });
    this.container.querySelector('#layers-toggle-btn')?.addEventListener('click', () => {
      this.toggleDrawer('layers');
    });
    this.container.querySelector('#save-psd-btn')?.addEventListener('click', () => {
      this.toggleDrawer('save', 'psd');
    });
    this.container.querySelector('#settings-btn')?.addEventListener('click', () => {
      this.onOpenSettings?.();
    });

    const fullscreenBtn = this.container.querySelector('#fullscreen-btn') as HTMLButtonElement | null;
    fullscreenBtn?.addEventListener('click', async () => {
      if (fullscreenBtn.disabled) return;
      const targetMode = this.isFullscreen ? 'inline' : 'fullscreen';
      fullscreenBtn.disabled = true;
      try {
        const actualMode = await requestDisplayMode(targetMode);
        this.syncHostContext({
          ...getHostContext(),
          displayMode: actualMode,
        });
        requestAnimationFrame(() => {
          this.engine.fitToViewport();
        });
      } catch (err: unknown) {
        NotificationManager.error(
          'Display Mode Error',
          err instanceof Error ? err.message : String(err)
        );
      } finally {
        fullscreenBtn.disabled = false;
      }
    });

    const openAnyInput = this.container.querySelector('#hidden-open-any-input') as HTMLInputElement | null;
    const importLayerInput = this.container.querySelector('#hidden-import-layer-input') as HTMLInputElement | null;

    openAnyInput?.addEventListener('change', async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      try {
        if (file.name.toLowerCase().endsWith('.psd')) {
          await importPsdFile(file, this.engine);
          this.setCurrentDocumentName(file.name);
          this.notifyDocumentReset();
          this.closeAllDrawers();
          NotificationManager.success(`Opened PSD "${file.name}" (${this.engine.layers.length} layers)`);
        } else {
          await this.handleImageUpload(file, false);
          this.closeAllDrawers();
        }
      } catch (err: unknown) {
        NotificationManager.error('Failed to Open File', err instanceof Error ? err.message : String(err));
      } finally {
        openAnyInput.value = '';
      }
    });

    importLayerInput?.addEventListener('change', (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (file) {
        void this.handleImageUpload(file, true);
        importLayerInput.value = '';
      }
    });

    const clearActiveLayer = () => {
      const active = this.engine.getActiveLayer();
      if (!active) return;
      if (active.locked) {
        NotificationManager.info(`Layer "${active.name}" is locked.`);
        return;
      }
      active.clear();
      this.engine.render();
      this.engine.commitHistory();
      NotificationManager.info(`Cleared active layer "${active.name}"`);
    };

    window.addEventListener('keydown', (e: KeyboardEvent) => {
      const isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
      const isCmdOrCtrl = isMac ? e.metaKey : e.ctrlKey;

      // Cmd+, opens Settings even if focus is on a toolbar button (unless typing inside an input)
      if (isCmdOrCtrl && e.key === ',') {
        if (!shouldIgnoreCanvasShortcut(e)) {
          e.preventDefault();
          this.onOpenSettings?.();
        }
        return;
      }

      if (e.key === 'Escape' && this.activeDrawer === 'layers') {
        if (!shouldIgnoreCanvasShortcut(e)) {
          e.preventDefault();
          this.setDrawer(null);
        }
        return;
      }

      if (shouldIgnoreCanvasShortcut(e)) return;

      const key = e.key.toLowerCase();
      if (isCmdOrCtrl) {
        if (key === 's' && !e.shiftKey) {
          e.preventDefault();
          this.setDrawer('save', 'psd');
        } else if (key === 'e' && e.shiftKey) {
          e.preventDefault();
          this.setDrawer('save', 'png');
        } else if (key === 'o' && !e.shiftKey) {
          e.preventDefault();
          this.setDrawer('files');
        } else if (key === 'n' && !e.shiftKey) {
          e.preventDefault();
          this.setDrawer('canvas');
        } else if (key === 'i' && e.shiftKey) {
          e.preventDefault();
          importLayerInput?.click();
        } else if (key === '0') {
          e.preventDefault();
          this.engine.resetZoom();
        } else if (key === '9') {
          e.preventDefault();
          this.engine.fitToViewport();
        }
        return;
      }

      if (
        !e.altKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        (e.key === 'Backspace' || e.key === 'Delete') &&
        !(this.engine.activeTool instanceof SelectionTool)
      ) {
        e.preventDefault();
        clearActiveLayer();
      }
    });
  }

  private async handleImageUpload(file: File, asNewLayer: boolean): Promise<void> {
    try {
      const { width, height } = await loadBlobOrFileIntoEngine(
        this.engine,
        file,
        file.name,
        { asNewLayer, fitToViewport: !asNewLayer }
      );
      if (!asNewLayer) {
        this.setCurrentDocumentName(file.name);
        this.notifyDocumentReset();
      }
      NotificationManager.success(
        asNewLayer
          ? `Imported "${file.name}" as layer`
          : `Opened "${file.name}" (${width}×${height})`
      );
    } catch (err: unknown) {
      NotificationManager.error('Image Load Failed', err instanceof Error ? err.message : String(err));
    }
  }
}
