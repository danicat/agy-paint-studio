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

import logoSvg from '../../assets/logo.svg?raw';
import {
  callGetState,
  callSavePreferences,
  clearDraftBinary,
  getAppState,
  getUserThemePreference,
  setUserThemePreference,
  type CanvasPreset,
  type EnvironmentStatus,
  type ThemePreference,
} from '../utils/api.ts';
import { mountFolderPicker } from './FolderPicker.ts';
import { ICONS } from './icons.ts';
import { NotificationManager } from './Notification.ts';

export interface SettingsDialogOptions {
  onAutosaveChanged: (enabled: boolean) => void;
  onDraftCleared: () => void;
  onSaveDirectoryChanged?: (directory: string) => void;
}

const CANVAS_PRESETS: Array<{ value: CanvasPreset; label: string }> = [
  { value: '800x600', label: '800 × 600' },
  { value: '1024x768', label: '1024 × 768' },
  { value: '1280x720', label: '1280 × 720 (16:9)' },
  { value: '1024x1024', label: '1024 × 1024' },
  { value: '1920x1080', label: '1920 × 1080' },
];

/**
 * Sole sanctioned `<dialog closedby="any">` popup in the Antigravity Studio UI.
 *
 * Strictly enforces the 3-Layer Configuration Boundary:
 * 1. Environment (Read-Only): active Gemini auth provider & model.
 * 2. Workspace: server-backed export folder picker, default canvas preset, autosave.
 * 3. Appearance: Theme override (Follow Host | Light | Dark).
 */
export class SettingsDialog {
  private dialog: HTMLDialogElement | null = null;
  private options: SettingsDialogOptions;

  constructor(options: SettingsDialogOptions) {
    this.options = options;
  }

  public open(): void {
    this.close();

    const state = getAppState();
    const prefs = state?.preferences;
    const env = state?.environment ?? null;
    const wsName = state?.workspaceDir
      ? state.workspaceDir.split(/[\\/]/).filter(Boolean).pop() || state.workspaceDir
      : 'No workspace';

    const activeTheme: ThemePreference = prefs?.theme ?? getUserThemePreference();
    const activePreset: CanvasPreset = prefs?.canvasPreset ?? '800x600';
    const autosaveEnabled = prefs?.autosaveDraft !== false;

    const dialog = document.createElement('dialog');
    dialog.id = 'paint-studio-settings-dialog';
    dialog.className = 'settings-dialog';
    dialog.setAttribute('closedby', 'any');
    dialog.setAttribute('aria-labelledby', 'settings-dialog-title');

    const dialogLogoSvg = logoSvg.replaceAll('ps-sticker-halo', 'ps-sticker-halo-settings');

    dialog.innerHTML = `
      <div class="settings-header">
        <div class="settings-title-wrap">
          <span class="brand-logo">${dialogLogoSvg}</span>
          <h2 id="settings-dialog-title" style="font-size:14px;font-weight:600;margin:0;">Paint Studio Settings</h2>
        </div>
        <button type="button" id="settings-close-btn" class="icon-btn" title="Close (Esc)" aria-label="Close settings">
          ${ICONS.close}
        </button>
      </div>

      <div class="settings-body">
        <!-- Layer 1: Host & Launch Config (Read-Only) -->
        <section class="settings-section" aria-label="Environment configuration">
          <div class="settings-section-title">Environment (Read-Only)</div>
          <div class="settings-readonly-card">
            <div class="settings-row">
              <span>Gemini Auth</span>
              <span id="settings-env-auth" class="settings-status-pill"></span>
            </div>
            <div class="settings-row">
              <span>Refine Model</span>
              <span id="settings-env-model" class="settings-status-pill"></span>
            </div>
          </div>
          <p id="settings-env-hint" class="settings-hint"></p>
        </section>

        <!-- Layer 2: Workspace Preferences -->
        <section class="settings-section" aria-label="Workspace settings">
          <div class="settings-section-title" id="settings-ws-heading"></div>

          <div style="display:flex;flex-direction:column;gap:5px;">
            <span style="font-size:12px;color:var(--ui-text-primary);">Default export folder</span>
            <div id="settings-export-folder-picker"></div>
          </div>

          <label class="settings-row">
            <span>Default new canvas size</span>
            <select id="settings-canvas-preset" class="select-box" style="font-family:var(--ui-font-mono);font-size:11px;">
              ${CANVAS_PRESETS.map((p) => `<option value="${p.value}">${p.label}</option>`).join('')}
            </select>
          </label>

          <label class="settings-row" style="cursor:pointer;">
            <span>Autosave unsaved work</span>
            <input type="checkbox" id="settings-autosave-check" />
          </label>

          <div class="settings-row">
            <span style="color:var(--ui-text-secondary);">Unsaved draft</span>
            <button type="button" id="settings-clear-draft-btn" class="btn btn-xs btn-outline">Clear Draft</button>
          </div>
        </section>

        <!-- Layer 3: Local UI Ergonomics -->
        <section class="settings-section" aria-label="Appearance settings">
          <div class="settings-section-title">Appearance</div>
          <div class="settings-row">
            <span>Theme</span>
            <div class="seg-control" role="group" aria-label="Theme preference">
              <button type="button" class="seg-btn" data-theme-pref="host" aria-pressed="${activeTheme === 'host'}">Follow Host</button>
              <button type="button" class="seg-btn" data-theme-pref="light" aria-pressed="${activeTheme === 'light'}">Light</button>
              <button type="button" class="seg-btn" data-theme-pref="dark" aria-pressed="${activeTheme === 'dark'}">Dark</button>
            </div>
          </div>
        </section>
      </div>

      <div class="settings-footer">
        <span id="settings-save-status" class="settings-save-status">
          ${ICONS.check}
          <span id="settings-save-status-text">Saved</span>
        </span>
        <button type="button" id="settings-done-btn" class="btn btn-sm btn-primary">Done</button>
      </div>
    `;

    document.body.appendChild(dialog);
    this.dialog = dialog;

    const authEl = dialog.querySelector('#settings-env-auth') as HTMLElement;
    const modelEl = dialog.querySelector('#settings-env-model') as HTMLElement;
    const hintEl = dialog.querySelector('#settings-env-hint') as HTMLElement;
    const wsHeading = dialog.querySelector('#settings-ws-heading') as HTMLElement;
    const folderPickerHost = dialog.querySelector('#settings-export-folder-picker') as HTMLElement;
    const presetSelect = dialog.querySelector('#settings-canvas-preset') as HTMLSelectElement;
    const autosaveCheck = dialog.querySelector('#settings-autosave-check') as HTMLInputElement;
    const statusText = dialog.querySelector('#settings-save-status-text') as HTMLElement;

    const renderEnvStatus = (status: EnvironmentStatus | null | undefined) => {
      authEl.classList.remove('is-ok', 'is-warn');
      if (!status) {
        authEl.textContent = 'Checking...';
        modelEl.textContent = 'gemini-3.1-flash-lite-image';
        hintEl.textContent =
          'Configured outside Paint Studio via environment variables or gcloud login.';
        return;
      }
      authEl.classList.add(status.configured ? 'is-ok' : 'is-warn');
      authEl.textContent = status.project
        ? `${status.providerLabel} (${status.project})`
        : status.providerLabel;
      modelEl.textContent = status.model || 'gemini-3.1-flash-lite-image';
      hintEl.textContent = status.setupHint
        ? status.setupHint
        : 'Configured outside Paint Studio via environment variables or gcloud login.';
    };

    renderEnvStatus(env);
    wsHeading.textContent = `Workspace (${wsName})`;
    presetSelect.value = activePreset;
    autosaveCheck.checked = autosaveEnabled;

    // Refresh environment status live so newly configured auth / ADC is always accurate
    void callGetState()
      .then((fresh) => {
        if (this.dialog === dialog && fresh.environment) {
          renderEnvStatus(fresh.environment);
        }
      })
      .catch(() => {});

    const setSavedStatus = (label: string) => {
      statusText.textContent = label;
    };

    const persistPatch = async (
      patch: Parameters<typeof callSavePreferences>[0],
      savedLabel: string
    ) => {
      try {
        await callSavePreferences(patch);
        setSavedStatus(savedLabel);
      } catch (err: unknown) {
        NotificationManager.error(
          'Failed to Save Setting',
          err instanceof Error ? err.message : String(err)
        );
      }
    };

    mountFolderPicker({
      container: folderPickerHost,
      initialDir: prefs?.lastSaveDirectory || state?.workspaceDir || '',
      onChange: (nextDir) => {
        this.options.onSaveDirectoryChanged?.(nextDir);
        void persistPatch({ lastSaveDirectory: nextDir || null }, `Saved for ${wsName}`);
      },
    });

    presetSelect.addEventListener('change', () => {
      const val = presetSelect.value as CanvasPreset;
      void persistPatch({ canvasPreset: val }, 'Saved');
    });

    autosaveCheck.addEventListener('change', () => {
      const enabled = autosaveCheck.checked;
      this.options.onAutosaveChanged(enabled);
      void persistPatch({ autosaveDraft: enabled }, 'Saved');
    });

    dialog.querySelector('#settings-clear-draft-btn')?.addEventListener('click', () => {
      void clearDraftBinary()
        .then(() => {
          this.options.onDraftCleared();
          setSavedStatus('Cleared unsaved draft');
          NotificationManager.info('Unsaved draft cleared.');
        })
        .catch((err: unknown) => {
          NotificationManager.error(
            'Clear Draft Failed',
            err instanceof Error ? err.message : String(err)
          );
        });
    });

    dialog.querySelectorAll<HTMLButtonElement>('[data-theme-pref]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pref = btn.dataset.themePref as ThemePreference;
        dialog.querySelectorAll<HTMLButtonElement>('[data-theme-pref]').forEach((b) => {
          b.setAttribute('aria-pressed', String(b === btn));
        });
        setUserThemePreference(pref);
        void persistPatch({ theme: pref }, 'Saved');
      });
    });

    const finalizeClose = () => {
      if (this.dialog === dialog) {
        this.dialog = null;
      }
      if (dialog.open) {
        dialog.close();
      }
      dialog.remove();
    };

    dialog.querySelector('#settings-close-btn')?.addEventListener('click', finalizeClose);
    dialog.querySelector('#settings-done-btn')?.addEventListener('click', finalizeClose);
    dialog.addEventListener('close', finalizeClose);

    // Light-dismiss fallback for browsers without native closedby="any"
    if (typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)) {
      dialog.addEventListener('click', (event) => {
        if (event.target !== dialog) return;
        const rect = dialog.getBoundingClientRect();
        const isInside =
          rect.top <= event.clientY &&
          event.clientY <= rect.top + rect.height &&
          rect.left <= event.clientX &&
          event.clientX <= rect.left + rect.width;
        if (!isInside) {
          finalizeClose();
        }
      });
    }

    dialog.showModal();
  }

  public close(): void {
    if (this.dialog) {
      const d = this.dialog;
      this.dialog = null;
      if (d.open) d.close();
      d.remove();
    }
  }
}
