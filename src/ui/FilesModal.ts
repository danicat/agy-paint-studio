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

import type { CanvasEngine } from '../engine/CanvasEngine.ts';
import {
  callListFiles,
  callSavePreferences,
  callSetWorkspace,
  clearDraftBinary,
  openFileBinary,
  type BrowseEntry,
  type StagedFileInfo,
  type SuggestedDirs,
} from '../utils/api.ts';
import { loadBlobOrFileIntoEngine } from '../utils/imageIO.ts';
import { parsePsd } from '../utils/psd.ts';
import { ICONS } from './icons.ts';
import { NotificationManager } from './Notification.ts';

/**
 * Inline Zone 3 Files & Workspace drawer (zero-popup rule: never blocks canvas
 * with a modal backdrop or covers Zone 4 Agent Dock).
 */
export class FilesModal {
  private engine: CanvasEngine;
  private drawerEl: HTMLElement | null = null;
  private currentDir = '';
  private parentDir: string | null = null;
  private onPickLocalFile: (() => void) | null = null;
  private onFileOpened: ((filename: string) => void) | null = null;
  private onVisibilityChange: ((open: boolean) => void) | null = null;
  private onEscKey: ((e: KeyboardEvent) => void) | null = null;

  constructor(
    engine: CanvasEngine,
    options: {
      container?: HTMLElement | null;
      onPickLocalFile?: () => void;
      onFileOpened?: (filename: string) => void;
      onVisibilityChange?: (open: boolean) => void;
    } = {}
  ) {
    this.engine = engine;
    this.drawerEl = options.container ?? document.getElementById('files-drawer');
    this.onPickLocalFile = options.onPickLocalFile ?? null;
    this.onFileOpened = options.onFileOpened ?? null;
    this.onVisibilityChange = options.onVisibilityChange ?? null;
  }

  public isOpen(): boolean {
    return Boolean(this.drawerEl && !this.drawerEl.hidden);
  }

  public open(initialDir?: string): void {
    const drawer = this.drawerEl ?? document.getElementById('files-drawer');
    if (!drawer) return;
    this.drawerEl = drawer;

    drawer.innerHTML = `
      <div class="drawer-header">
        <div class="drawer-title-wrap">
          ${ICONS.folder}
          <span>Open File</span>
        </div>
        <button type="button" id="files-drawer-close" class="icon-btn" title="Close (Esc)" aria-label="Close files drawer">
          ${ICONS.close}
        </button>
      </div>
      <div class="drawer-body">
        <div class="files-quick-bar">
          <div id="files-quick-pills" class="files-quick-pills"></div>
          <button type="button" id="files-local-picker-btn" class="btn btn-xs btn-outline">Local...</button>
        </div>

        <div class="files-path-bar">
          <button type="button" id="files-up-btn" class="btn btn-xs btn-outline" title="Parent folder" disabled>Up</button>
          <input type="text" id="files-path-input" class="input-text" placeholder="Workspace folder..." spellcheck="false" aria-label="Folder path" />
          <button type="button" id="files-go-btn" class="btn btn-xs btn-outline">Go</button>
        </div>

        <div style="display:flex;justify-content:flex-end;">
          <button type="button" id="files-set-ws-btn" class="btn btn-xs btn-outline" title="Remember folder as workspace">Set Workspace</button>
        </div>

        <div id="files-list-container" class="files-list">
          <div class="files-status">Loading files...</div>
        </div>
      </div>
    `;

    drawer.hidden = false;
    this.onVisibilityChange?.(true);

    drawer.querySelector('#files-drawer-close')?.addEventListener('click', () => this.close());

    drawer.querySelector('#files-local-picker-btn')?.addEventListener('click', () => {
      this.close();
      this.onPickLocalFile?.();
    });

    drawer.querySelector('#files-up-btn')?.addEventListener('click', () => {
      if (this.parentDir) {
        void this.loadDirectory(this.parentDir);
      }
    });

    const pathInput = drawer.querySelector('#files-path-input') as HTMLInputElement | null;
    drawer.querySelector('#files-go-btn')?.addEventListener('click', () => {
      const target = pathInput?.value.trim();
      if (target) void this.loadDirectory(target);
    });
    pathInput?.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const target = pathInput.value.trim();
        if (target) void this.loadDirectory(target);
      }
    });

    drawer.querySelector('#files-set-ws-btn')?.addEventListener('click', () => {
      const target = pathInput?.value.trim() || this.currentDir;
      if (target) {
        void this.handleSetWorkspace(target);
      }
    });

    this.unbindEsc();
    this.onEscKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && this.isOpen()) {
        e.preventDefault();
        this.close();
      }
    };
    window.addEventListener('keydown', this.onEscKey);

    void this.loadDirectory(initialDir);
  }

  public close(): void {
    this.unbindEsc();
    if (this.drawerEl && !this.drawerEl.hidden) {
      this.drawerEl.hidden = true;
      this.onVisibilityChange?.(false);
    }
  }

  private unbindEsc(): void {
    if (this.onEscKey) {
      window.removeEventListener('keydown', this.onEscKey);
      this.onEscKey = null;
    }
  }

  private renderQuickPills(
    workspaceDir: string | null,
    workspaceRoots: string[],
    suggested: SuggestedDirs,
    stagedFiles: StagedFileInfo[]
  ): void {
    const pillsEl = this.drawerEl?.querySelector('#files-quick-pills');
    if (!pillsEl) return;
    pillsEl.textContent = '';

    const seen = new Set<string>();
    const targets: Array<{ label: string; dir: string }> = [];
    if (workspaceDir && !seen.has(workspaceDir)) {
      seen.add(workspaceDir);
      targets.push({ label: 'Workspace', dir: workspaceDir });
    }
    for (const root of workspaceRoots || []) {
      if (root && !seen.has(root)) {
        seen.add(root);
        const label = root.split(/[\\/]/).filter(Boolean).pop() || 'Root';
        targets.push({ label, dir: root });
      }
    }
    if (suggested.stagedDir && !seen.has(suggested.stagedDir)) {
      seen.add(suggested.stagedDir);
      targets.push({
        label: stagedFiles.length > 0 ? `Staged (${stagedFiles.length})` : 'Staged',
        dir: suggested.stagedDir,
      });
    }

    for (const item of targets) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `btn btn-xs btn-outline${this.currentDir === item.dir ? ' active' : ''}`;
      btn.textContent = item.label;
      btn.title = item.dir;
      btn.addEventListener('click', () => {
        void this.loadDirectory(item.dir);
      });
      pillsEl.appendChild(btn);
    }
  }

  private async handleSetWorkspace(directory: string): Promise<void> {
    try {
      const result = await callSetWorkspace(directory);
      this.currentDir = result.listing.currentDir;
      this.parentDir = result.listing.parentDir;
      NotificationManager.success(`Workspace set to ${result.workspaceDir}`);
      await this.loadDirectory(result.workspaceDir);
    } catch (err: unknown) {
      NotificationManager.error(
        'Failed to Set Workspace',
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  private async loadDirectory(directory?: string): Promise<void> {
    const listEl = this.drawerEl?.querySelector('#files-list-container') as HTMLElement | null;
    const pathInput = this.drawerEl?.querySelector('#files-path-input') as HTMLInputElement | null;
    const upBtn = this.drawerEl?.querySelector('#files-up-btn') as HTMLButtonElement | null;
    if (!listEl) return;

    listEl.innerHTML = '<div class="files-status">Loading files...</div>';

    try {
      const res = await callListFiles(directory);
      this.currentDir = res.listing.currentDir;
      this.parentDir = res.listing.parentDir;

      if (pathInput) pathInput.value = this.currentDir;
      if (upBtn) upBtn.disabled = !this.parentDir;

      this.renderQuickPills(
        res.workspaceDir,
        res.workspaceRoots || [],
        res.suggestedDirs,
        res.stagedFiles
      );
      this.renderEntries(listEl, res.listing.entries);
    } catch (err: unknown) {
      listEl.textContent = '';
      const errEl = document.createElement('div');
      errEl.className = 'files-error';
      errEl.textContent = err instanceof Error ? err.message : String(err);
      listEl.appendChild(errEl);
    }
  }

  private renderEntries(listEl: HTMLElement, entries: BrowseEntry[]): void {
    listEl.textContent = '';
    if (entries.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'files-status';
      emptyEl.textContent = 'No folders or supported image/PSD files here.';
      listEl.appendChild(emptyEl);
      return;
    }

    for (const entry of entries) {
      const row = document.createElement('div');
      row.className = 'file-item';

      const iconBox = document.createElement('div');
      iconBox.className = 'file-item-thumb';
      const badge = document.createElement('span');
      if (entry.kind === 'dir') {
        badge.className = 'dir-badge';
        badge.textContent = 'DIR';
      } else if (entry.ext === '.psd') {
        badge.className = 'psd-badge';
        badge.textContent = 'PSD';
      } else {
        badge.className = 'img-badge';
        badge.textContent = entry.ext.replace('.', '').toUpperCase();
      }
      iconBox.appendChild(badge);

      const info = document.createElement('div');
      info.className = 'file-item-info';

      const nameEl = document.createElement('div');
      nameEl.className = 'file-item-name';
      nameEl.textContent = entry.name;
      nameEl.title = entry.path;

      const metaEl = document.createElement('div');
      metaEl.className = 'file-item-meta';
      metaEl.textContent =
        entry.kind === 'dir' ? 'Folder' : this.formatSize(entry.size);

      info.appendChild(nameEl);
      info.appendChild(metaEl);

      const actions = document.createElement('div');
      actions.className = 'file-item-actions';

      if (entry.kind === 'dir') {
        const openDirBtn = document.createElement('button');
        openDirBtn.type = 'button';
        openDirBtn.className = 'btn btn-xs btn-outline';
        openDirBtn.textContent = 'Open';
        openDirBtn.addEventListener('click', () => {
          void this.loadDirectory(entry.path);
        });
        actions.appendChild(openDirBtn);
      } else {
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'btn btn-xs btn-outline';
        openBtn.textContent = 'Open';
        openBtn.addEventListener('click', () => {
          void this.openFile(entry, false);
        });
        actions.appendChild(openBtn);

        if (entry.ext !== '.psd') {
          const layerBtn = document.createElement('button');
          layerBtn.type = 'button';
          layerBtn.className = 'btn btn-xs btn-outline';
          layerBtn.textContent = '+L';
          layerBtn.title = 'Insert as layer';
          layerBtn.setAttribute('aria-label', `Insert ${entry.name} as layer`);
          layerBtn.addEventListener('click', () => {
            void this.openFile(entry, true);
          });
          actions.appendChild(layerBtn);
        }
      }

      row.appendChild(iconBox);
      row.appendChild(info);
      row.appendChild(actions);
      listEl.appendChild(row);
    }
  }

  private async openFile(entry: BrowseEntry, asNewLayer: boolean): Promise<void> {
    try {
      NotificationManager.info(`Opening "${entry.name}"...`);
      const res = await openFileBinary(entry.path);
      if (entry.ext === '.psd') {
        const buffer = await res.arrayBuffer();
        parsePsd(buffer, this.engine);
        this.engine.fitToViewport();
        NotificationManager.success(`Opened PSD "${entry.name}" (${this.engine.layers.length} layers)`);
      } else {
        const blob = await res.blob();
        const { width, height } = await loadBlobOrFileIntoEngine(this.engine, blob, entry.name, {
          asNewLayer,
          fitToViewport: !asNewLayer,
        });
        NotificationManager.success(
          asNewLayer
            ? `Inserted "${entry.name}" as layer`
            : `Opened "${entry.name}" (${width}×${height})`
        );
      }
      if (!asNewLayer) {
        if (this.onFileOpened) {
          this.onFileOpened(entry.name);
        } else {
          void clearDraftBinary().catch(() => {});
        }
      }
      void callSavePreferences({ addRecentFile: entry.path }).catch(() => {});
      this.close();
    } catch (err: unknown) {
      NotificationManager.error(
        'Open File Failed',
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  private formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
}
