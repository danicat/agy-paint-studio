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
import type { SelectionRect } from '../engine/tools/SelectionTool.ts';
import {
  attachToModelContext,
  clearModelContext,
  getHostCapabilities,
  sendChatMessage,
  stageBinary,
} from '../utils/api.ts';
import {
  canvasToBlob,
  formatAgentArtworkMessage,
  getSelectionCompositeCanvas,
  makeStagedCanvasFilename,
} from '../utils/imageIO.ts';
import { ICONS } from './icons.ts';
import { isImeComposing } from './Modal.ts';
import { NotificationManager } from './Notification.ts';
import { announceStudioStatus, upgradeToolbarTooltips } from './a11y.ts';

export type AgentDockTarget = 'canvas' | 'selection';

export interface AgentDockDeps {
  getCapabilities?: () => ReturnType<typeof getHostCapabilities>;
  stagePng?: typeof stageBinary;
  sendMessage?: typeof sendChatMessage;
  attachContext?: typeof attachToModelContext;
  clearContext?: typeof clearModelContext;
  getDocumentName?: () => string | null;
}

/**
 * Zone 4: Unified Bottom Agent Dock (EXCLUSIVE to the Main Coding Agent).
 *
 * Strict handoff rules:
 * - Attach (`updateModelContext`) queues passive context + shows Attached Banner.
 * - Clear calls `updateModelContext({ content: [] })` and hides the banner.
 * - Send (`sendMessage`) fires an immediate agent turn and NEVER calls
 *   `updateModelContext`, preserving any previously attached pills.
 */
export class AgentDock {
  private engine: CanvasEngine;
  private container: HTMLElement;
  private deps: AgentDockDeps;

  private activeTarget: AgentDockTarget = 'canvas';
  private activeSelection: SelectionRect | null = null;
  private attachedLabel: string | null = null;
  private isSubmitting = false;

  private attachedBannerEl: HTMLElement | null = null;
  private attachedLabelEl: HTMLElement | null = null;
  private trayEl: HTMLElement | null = null;
  private inputEl: HTMLTextAreaElement | null = null;
  private attachBtn: HTMLButtonElement | null = null;
  private sendBtn: HTMLButtonElement | null = null;
  private thumbCanvas: HTMLCanvasElement | null = null;

  constructor(engine: CanvasEngine, container: HTMLElement, deps: AgentDockDeps = {}) {
    this.engine = engine;
    this.container = container;
    this.deps = deps;

    this.render();
    this.bindEvents();
    this.syncCapabilities();
    this.refreshChips();
    upgradeToolbarTooltips(this.container);
  }

  private render(): void {
    this.container.innerHTML = `
      <div id="dock-attached-banner" class="attached-banner" hidden>
        <div class="attached-banner-info">
          <span class="attached-banner-icon">${ICONS.attach}</span>
          <span id="dock-attached-label" class="attached-banner-label">Attached to next chat message</span>
        </div>
        <button type="button" id="dock-clear-attached-btn" class="btn btn-xs btn-outline">Clear</button>
      </div>

      <div id="dock-context-tray" class="dock-context-tray" role="toolbar" aria-label="Staged agent context"></div>

      <div class="dock-composer-row">
        <label for="agent-dock-input" class="visually-hidden">Note for coding agent</label>
        <textarea
          id="agent-dock-input"
          class="dock-textarea"
          rows="1"
          placeholder="Ask agent or add a note... (⌘↵ sends)"
        ></textarea>
        <button
          type="button"
          id="dock-attach-btn"
          class="btn-dock-attach"
          title="Attach to next chat message (⇧⌘↵)"
          aria-label="Attach to next chat message (⇧⌘↵)"
          data-tip="Attach to next turn"
          data-kbd="⇧⌘↵"
          data-axis="block-start"
        >
          ${ICONS.attach}
          <span>Attach</span>
        </button>
        <button
          type="button"
          id="dock-send-btn"
          class="btn-dock-send"
          title="Send to coding agent (⌘↵)"
          aria-label="Send to coding agent (⌘↵)"
          data-tip="Send to coding agent"
          data-kbd="⌘↵"
          data-axis="block-start"
        >
          <span>Send</span>
          ${ICONS.sendUp}
        </button>
      </div>
    `;

    this.attachedBannerEl = this.container.querySelector('#dock-attached-banner');
    this.attachedLabelEl = this.container.querySelector('#dock-attached-label');
    this.trayEl = this.container.querySelector('#dock-context-tray');
    this.inputEl = this.container.querySelector('#agent-dock-input');
    this.attachBtn = this.container.querySelector('#dock-attach-btn');
    this.sendBtn = this.container.querySelector('#dock-send-btn');
  }

  private bindEvents(): void {
    this.container.querySelector('#dock-clear-attached-btn')?.addEventListener('click', () => {
      void this.handleClearAttached();
    });

    this.attachBtn?.addEventListener('click', () => {
      void this.handleAction('attach');
    });

    this.sendBtn?.addEventListener('click', () => {
      void this.handleAction('send');
    });

    this.inputEl?.addEventListener('keydown', (e: KeyboardEvent) => {
      const isMac =
        typeof navigator !== 'undefined' && navigator.platform.toUpperCase().includes('MAC');
      const isMod = isMac ? e.metaKey : e.ctrlKey;
      if (isMod && e.key === 'Enter') {
        e.preventDefault();
        if (isImeComposing(e)) return;
        const caps = (this.deps.getCapabilities ?? getHostCapabilities)();
        if (e.shiftKey && caps?.updateModelContext) {
          void this.handleAction('attach');
        } else if (caps?.message) {
          void this.handleAction('send');
        } else if (caps?.updateModelContext) {
          void this.handleAction('attach');
        }
      }
    });

    this.engine.addHistoryChangeListener(() => {
      this.refreshChips();
    });
    this.engine.addLayerChangeListener(() => {
      this.refreshChips();
    });
    this.engine.addSelectionChangeListener((rect) => {
      this.activeSelection = rect && rect.width >= 2 && rect.height >= 2 ? { ...rect } : null;
      if (!this.activeSelection && this.activeTarget === 'selection') {
        this.activeTarget = 'canvas';
      }
      this.refreshChips();
    });
  }

  public syncCapabilities(): void {
    const caps = (this.deps.getCapabilities ?? getHostCapabilities)();
    const canSend = Boolean(caps?.message);
    const canAttach = Boolean(caps?.updateModelContext);

    if (!canSend && !canAttach) {
      this.container.hidden = true;
      return;
    }

    this.container.hidden = false;
    if (this.attachBtn) {
      this.attachBtn.hidden = !canAttach;
      this.attachBtn.style.display = canAttach ? '' : 'none';
    }
    if (this.sendBtn) {
      this.sendBtn.hidden = !canSend;
      this.sendBtn.style.display = canSend ? '' : 'none';
    }
  }

  public refreshChips(): void {
    if (!this.trayEl) return;
    this.trayEl.textContent = '';

    // 1. Live Canvas chip with 20x14 live thumbnail
    const canvasChip = document.createElement('button');
    canvasChip.type = 'button';
    canvasChip.id = 'dock-chip-canvas';
    canvasChip.className = 'm3-chip';
    canvasChip.setAttribute('aria-pressed', String(this.activeTarget === 'canvas'));
    canvasChip.title = 'Stage full composite canvas PNG';

    const thumb = document.createElement('canvas');
    thumb.className = 'dock-chip-thumb';
    thumb.width = 20;
    thumb.height = 14;
    this.thumbCanvas = thumb;
    this.drawChipThumbnail(thumb);

    const canvasLabel = document.createElement('span');
    canvasLabel.textContent = `Canvas ${this.engine.width}×${this.engine.height} PNG`;
    canvasChip.appendChild(thumb);
    canvasChip.appendChild(canvasLabel);
    canvasChip.addEventListener('click', () => {
      this.activeTarget = 'canvas';
      this.refreshChips();
    });
    this.trayEl.appendChild(canvasChip);

    // 2. Optional Selection chip (only when an active marquee exists)
    const sel = this.activeSelection ?? this.engine.getActiveSelection();
    if (sel && sel.width >= 2 && sel.height >= 2) {
      const selChip = document.createElement('button');
      selChip.type = 'button';
      selChip.id = 'dock-chip-selection';
      selChip.className = 'm3-chip';
      selChip.setAttribute('aria-pressed', String(this.activeTarget === 'selection'));
      selChip.title = 'Stage cropped marquee selection PNG';
      selChip.innerHTML = ICONS.marquee;
      const selLabel = document.createElement('span');
      selLabel.textContent = `Selection ${Math.round(sel.width)}×${Math.round(sel.height)} PNG`;
      selChip.appendChild(selLabel);
      selChip.addEventListener('click', () => {
        this.activeTarget = this.activeTarget === 'selection' ? 'canvas' : 'selection';
        this.refreshChips();
      });
      this.trayEl.appendChild(selChip);
    }
  }

  private drawChipThumbnail(thumb: HTMLCanvasElement): void {
    const ctx = thumb.getContext?.('2d');
    if (!ctx || !this.engine.displayCanvas) return;
    try {
      ctx.clearRect(0, 0, thumb.width, thumb.height);
      ctx.drawImage(this.engine.displayCanvas, 0, 0, thumb.width, thumb.height);
    } catch {
      // Skip thumbnail draw in mock/headless test DOMs without real 2D canvas
    }
  }

  private renderAttachedBanner(): void {
    if (!this.attachedBannerEl || !this.attachedLabelEl) return;
    if (this.attachedLabel) {
      this.attachedBannerEl.hidden = false;
      this.attachedLabelEl.textContent = `Attached to next chat message · ${this.attachedLabel}`;
    } else {
      this.attachedBannerEl.hidden = true;
    }
  }

  private async handleClearAttached(): Promise<void> {
    try {
      const clearFn = this.deps.clearContext ?? clearModelContext;
      await clearFn();
      this.attachedLabel = null;
      this.renderAttachedBanner();
      announceStudioStatus('Cleared attached chat context.');
    } catch (err: unknown) {
      NotificationManager.error(
        'Clear Context Failed',
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  public async handleAction(action: 'send' | 'attach'): Promise<void> {
    if (this.isSubmitting) return;
    const caps = (this.deps.getCapabilities ?? getHostCapabilities)();
    if (action === 'send' && !caps?.message) return;
    if (action === 'attach' && !caps?.updateModelContext) return;

    this.isSubmitting = true;
    this.setButtonsDisabled(true);

    try {
      const note = this.inputEl?.value.trim() || undefined;
      const activeSel = this.activeTarget === 'selection'
        ? (this.activeSelection ?? this.engine.getActiveSelection())
        : null;
      const isSelection = Boolean(activeSel && activeSel.width >= 2 && activeSel.height >= 2);

      let exportCanvas: HTMLCanvasElement;
      let width: number;
      let height: number;
      if (isSelection && activeSel) {
        const cropped = getSelectionCompositeCanvas(this.engine, activeSel);
        exportCanvas = cropped.canvas;
        width = cropped.width;
        height = cropped.height;
      } else {
        exportCanvas = this.engine.getCompositeCanvas();
        width = this.engine.width;
        height = this.engine.height;
      }

      const docName = this.deps.getDocumentName?.() ?? null;
      const pngFilename = makeStagedCanvasFilename(
        isSelection && docName ? `${docName}-selection` : docName
      );
      const pngBlob = await canvasToBlob(exportCanvas, 'image/png');
      const stageFn = this.deps.stagePng ?? stageBinary;
      const staged = await stageFn(pngBlob, pngFilename, 'image/png');

      const envelope = formatAgentArtworkMessage({
        filePath: staged.filePath,
        resourceUri: staged.resourceUri,
        comment: note,
        width,
        height,
        isSelection,
      });

      const description = `Paint Studio ${isSelection ? 'Selection' : 'Canvas'} PNG (${width}x${height})`;

      if (action === 'attach') {
        const attachFn = this.deps.attachContext ?? attachToModelContext;
        await attachFn({
          text: envelope,
          resourceUri: staged.resourceUri,
          name: staged.filename,
          mimeType: staged.mimeType,
          description,
          imageBlob: pngBlob,
        });
        this.attachedLabel = isSelection
          ? `Selection ${width}×${height} PNG`
          : `Canvas ${width}×${height} PNG`;
        this.renderAttachedBanner();
        if (this.inputEl) this.inputEl.value = '';
        NotificationManager.success(`Attached "${staged.filename}" to next message.`);
      } else {
        // CRITICAL: Send NEVER calls updateModelContext so existing attached pills stay intact
        const sendFn = this.deps.sendMessage ?? sendChatMessage;
        await sendFn(envelope, {
          imageBlob: pngBlob,
          mimeType: staged.mimeType,
          resourceLink: {
            uri: staged.resourceUri,
            name: staged.filename,
            mimeType: staged.mimeType,
            description,
          },
        });
        if (this.inputEl) this.inputEl.value = '';
        NotificationManager.success(`Sent "${staged.filename}" to chat.`);
      }

      if (this.thumbCanvas) {
        this.drawChipThumbnail(this.thumbCanvas);
      }
    } catch (err: unknown) {
      NotificationManager.error(
        action === 'send' ? 'Send Failed' : 'Attach Failed',
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      this.isSubmitting = false;
      this.setButtonsDisabled(false);
    }
  }

  private setButtonsDisabled(disabled: boolean): void {
    if (this.attachBtn) this.attachBtn.disabled = disabled;
    if (this.sendBtn) this.sendBtn.disabled = disabled;
  }
}
