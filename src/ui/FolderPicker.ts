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

import { callListFiles, ensureAppState, type BrowseEntry } from '../utils/api.ts';
import { ICONS } from './icons.ts';

export interface FolderPickerOptions {
  container: HTMLElement;
  initialDir?: string | null;
  onChange: (folderPath: string) => void;
}

export interface FolderPickerController {
  getValue: () => string;
  setValue: (dir: string) => void;
}

function formatCompactPath(fullPath: string): string {
  if (!fullPath) return 'No folder selected';
  const parts = fullPath.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 2) return fullPath;
  return `…/${parts.slice(-2).join('/')}`;
}

/**
 * Safe, server-backed folder picker built on `paint_studio_list_files`.
 * Eliminates error-prone raw path text fields by offering one-click permitted
 * root pills (Workspace / Roots / Staged) plus an inline subfolder browser.
 */
export function mountFolderPicker(options: FolderPickerOptions): FolderPickerController {
  const { container, onChange } = options;
  let selectedDir = (options.initialDir || '').trim();
  let browsingDir = selectedDir;
  let parentDir: string | null = null;
  let browserOpen = false;

  container.classList.add('folder-picker');
  container.innerHTML = `
    <div class="folder-picker-pills"></div>
    <div class="folder-picker-current">
      <span class="folder-picker-path"></span>
      <button type="button" class="btn btn-xs btn-outline folder-picker-browse-btn">Browse</button>
    </div>
    <div class="folder-picker-browser" hidden>
      <div class="folder-picker-nav">
        <button type="button" class="btn btn-xs btn-outline folder-picker-up-btn" disabled>Up</button>
        <span class="folder-picker-browsing-path"></span>
        <button type="button" class="btn btn-xs btn-primary folder-picker-select-btn">Use Folder</button>
      </div>
      <div class="folder-picker-list"></div>
    </div>
  `;

  const pillsEl = container.querySelector('.folder-picker-pills') as HTMLElement;
  const pathEl = container.querySelector('.folder-picker-path') as HTMLElement;
  const browseBtn = container.querySelector('.folder-picker-browse-btn') as HTMLButtonElement;
  const browserEl = container.querySelector('.folder-picker-browser') as HTMLElement;
  const upBtn = container.querySelector('.folder-picker-up-btn') as HTMLButtonElement;
  const browsingPathEl = container.querySelector('.folder-picker-browsing-path') as HTMLElement;
  const selectBtn = container.querySelector('.folder-picker-select-btn') as HTMLButtonElement;
  const listEl = container.querySelector('.folder-picker-list') as HTMLElement;

  const syncSelectedDisplay = () => {
    pathEl.textContent = formatCompactPath(selectedDir);
    pathEl.title = selectedDir || 'No folder selected';
    pillsEl.querySelectorAll<HTMLButtonElement>('.folder-root-pill').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.dirPath === selectedDir));
    });
  };

  const applySelection = (nextDir: string, notify = true) => {
    selectedDir = nextDir.trim();
    browsingDir = selectedDir;
    syncSelectedDisplay();
    if (notify && selectedDir) {
      onChange(selectedDir);
    }
  };

  const loadFolderContents = async (targetDir?: string) => {
    listEl.textContent = '';
    const loading = document.createElement('div');
    loading.className = 'folder-picker-empty';
    loading.textContent = 'Loading folders...';
    listEl.appendChild(loading);

    try {
      const res = await callListFiles(targetDir || undefined);
      browsingDir = res.listing.currentDir;
      parentDir = res.listing.parentDir;
      browsingPathEl.textContent = formatCompactPath(browsingDir);
      browsingPathEl.title = browsingDir;
      upBtn.disabled = !parentDir;

      const dirs: BrowseEntry[] = res.listing.entries.filter((e) => e.kind === 'dir');
      listEl.textContent = '';
      if (dirs.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'folder-picker-empty';
        empty.textContent = 'No subfolders here.';
        listEl.appendChild(empty);
        return;
      }

      for (const entry of dirs) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'folder-picker-row';
        row.title = entry.path;

        const iconSpan = document.createElement('span');
        iconSpan.className = 'folder-picker-row-icon';
        iconSpan.innerHTML = ICONS.folder;

        const nameSpan = document.createElement('span');
        nameSpan.className = 'folder-picker-row-name';
        nameSpan.textContent = entry.name;

        const arrowSpan = document.createElement('span');
        arrowSpan.className = 'folder-picker-row-arrow';
        arrowSpan.innerHTML = ICONS.chevronRight;

        row.appendChild(iconSpan);
        row.appendChild(nameSpan);
        row.appendChild(arrowSpan);

        row.addEventListener('click', () => {
          void loadFolderContents(entry.path);
        });
        listEl.appendChild(row);
      }
    } catch (err: unknown) {
      listEl.textContent = '';
      const errEl = document.createElement('div');
      errEl.className = 'folder-picker-empty';
      errEl.textContent = err instanceof Error ? err.message : 'Unable to browse folder.';
      listEl.appendChild(errEl);
    }
  };

  browseBtn.addEventListener('click', () => {
    browserOpen = !browserOpen;
    browserEl.hidden = !browserOpen;
    browseBtn.setAttribute('aria-pressed', String(browserOpen));
    browseBtn.textContent = browserOpen ? 'Hide' : 'Browse';
    if (browserOpen) {
      void loadFolderContents(selectedDir || browsingDir || undefined);
    }
  });

  upBtn.addEventListener('click', () => {
    if (parentDir) {
      void loadFolderContents(parentDir);
    }
  });

  selectBtn.addEventListener('click', () => {
    if (browsingDir) {
      applySelection(browsingDir, true);
      browserOpen = false;
      browserEl.hidden = true;
      browseBtn.setAttribute('aria-pressed', 'false');
      browseBtn.textContent = 'Browse';
    }
  });

  syncSelectedDisplay();

  // Populate quick-select permitted root pills from server app state
  void (async () => {
    try {
      const appState = await ensureAppState();
      const suggested = appState.suggestedDirs;
      const defaultDir =
        selectedDir ||
        appState.preferences.lastSaveDirectory ||
        appState.workspaceDir ||
        suggested.stagedDir;

      if (!selectedDir && defaultDir) {
        applySelection(defaultDir, false);
      }

      const seen = new Set<string>();
      const quickDirs: Array<{ label: string; path: string }> = [];
      if (appState.workspaceDir && !seen.has(appState.workspaceDir)) {
        seen.add(appState.workspaceDir);
        quickDirs.push({ label: 'Workspace', path: appState.workspaceDir });
      }
      for (const root of appState.workspaceRoots || []) {
        if (root && !seen.has(root)) {
          seen.add(root);
          const label = root.split(/[\\/]/).filter(Boolean).pop() || 'Root';
          quickDirs.push({ label, path: root });
        }
      }
      if (suggested.stagedDir && !seen.has(suggested.stagedDir)) {
        seen.add(suggested.stagedDir);
        quickDirs.push({ label: 'Staged', path: suggested.stagedDir });
      }

      pillsEl.textContent = '';
      for (const q of quickDirs) {
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'btn btn-xs btn-outline folder-root-pill';
        pill.dataset.dirPath = q.path;
        pill.textContent = q.label;
        pill.title = q.path;
        pill.setAttribute('aria-pressed', String(q.path === selectedDir));
        pill.addEventListener('click', () => {
          applySelection(q.path, true);
          if (browserOpen) {
            void loadFolderContents(q.path);
          }
        });
        pillsEl.appendChild(pill);
      }
    } catch {
      // Root pills unavailable before bootstrap
    }
  })();

  return {
    getValue: () => selectedDir,
    setValue: (dir: string) => applySelection(dir, false),
  };
}
