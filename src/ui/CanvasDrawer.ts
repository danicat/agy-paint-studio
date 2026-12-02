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
import { ICONS } from './icons.ts';
import { NotificationManager } from './Notification.ts';

const PRESETS: Array<{ label: string; w: number; h: number }> = [
  { label: '800×600', w: 800, h: 600 },
  { label: '1024×768', w: 1024, h: 768 },
  { label: '1280×720', w: 1280, h: 720 },
  { label: '1024×1024', w: 1024, h: 1024 },
  { label: '1920×1080', w: 1920, h: 1080 },
];

export interface CanvasDrawerOptions {
  engine: CanvasEngine;
  onNewCanvas: (width: number, height: number) => void;
  onResizeCanvas: (width: number, height: number) => void;
  onVisibilityChange?: (open: boolean) => void;
}

/**
 * First-class inline Zone 3 drawer for New Canvas, Resize Canvas, and quick
 * document operations (directly reachable from Zone 1 and Cmd+N).
 */
export class CanvasDrawer {
  private options: CanvasDrawerOptions;
  private drawerEl: HTMLElement | null = null;
  private onEscKey: ((e: KeyboardEvent) => void) | null = null;

  constructor(options: CanvasDrawerOptions) {
    this.options = options;
    this.drawerEl = document.getElementById('canvas-drawer');
  }

  public isOpen(): boolean {
    return Boolean(this.drawerEl && !this.drawerEl.hidden);
  }

  public open(): void {
    const drawer = this.drawerEl ?? document.getElementById('canvas-drawer');
    if (!drawer) return;
    this.drawerEl = drawer;

    const { engine } = this.options;

    drawer.innerHTML = `
      <div class="drawer-header">
        <div class="drawer-title-wrap">
          ${ICONS.canvasSize}
          <span>Canvas</span>
          <span id="canvas-drawer-current-dims" class="layer-count-badge"></span>
        </div>
        <button type="button" id="canvas-drawer-close" class="icon-btn" title="Close (Esc)" aria-label="Close canvas drawer">
          ${ICONS.close}
        </button>
      </div>
      <div class="drawer-body" style="gap: 12px;">
        <div style="display:flex;flex-direction:column;gap:6px;">
          <span style="font-size:11px;font-weight:600;color:var(--ui-text-secondary);">Size presets</span>
          <div style="display:flex;gap:4px;flex-wrap:wrap;" role="group" aria-label="Canvas size presets">
            ${PRESETS.map(
              (p) =>
                `<button type="button" class="btn btn-xs btn-outline canvas-preset-btn" data-w="${p.w}" data-h="${p.h}">${p.label}</button>`
            ).join('')}
          </div>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <label style="display:flex;flex-direction:column;gap:4px;font-size:11px;color:var(--ui-text-secondary);">
            <span>Width (px)</span>
            <input type="number" id="canvas-width-input" class="input-text" min="1" max="8192" style="font-family:var(--ui-font-mono);" />
          </label>
          <label style="display:flex;flex-direction:column;gap:4px;font-size:11px;color:var(--ui-text-secondary);">
            <span>Height (px)</span>
            <input type="number" id="canvas-height-input" class="input-text" min="1" max="8192" style="font-family:var(--ui-font-mono);" />
          </label>
        </div>

        <div style="display:flex;flex-direction:column;gap:6px;">
          <button type="button" id="canvas-resize-btn" class="btn btn-sm btn-primary" style="width:100%;">Resize Canvas</button>
          <button type="button" id="canvas-new-btn" class="btn btn-sm btn-outline" style="width:100%;">New Blank Canvas</button>
        </div>

        <div style="height:1px;background:var(--ui-outline-subtle);"></div>

        <div style="display:flex;flex-direction:column;gap:6px;">
          <span style="font-size:11px;font-weight:600;color:var(--ui-text-secondary);">Document actions</span>
          <div style="display:flex;gap:6px;">
            <button type="button" id="canvas-flatten-btn" class="btn btn-xs btn-outline" style="flex:1;">Flatten Layers</button>
            <button type="button" id="canvas-clear-layer-btn" class="btn btn-xs btn-outline" style="flex:1;">Clear Layer</button>
          </div>
        </div>
      </div>
    `;

    drawer.hidden = false;
    this.options.onVisibilityChange?.(true);

    const dimsBadge = drawer.querySelector('#canvas-drawer-current-dims') as HTMLElement;
    const widthInput = drawer.querySelector('#canvas-width-input') as HTMLInputElement;
    const heightInput = drawer.querySelector('#canvas-height-input') as HTMLInputElement;

    dimsBadge.textContent = `${engine.width}×${engine.height}`;
    widthInput.value = String(engine.width);
    heightInput.value = String(engine.height);

    const parseDims = (): { w: number; h: number } | null => {
      const w = parseInt(widthInput.value, 10);
      const h = parseInt(heightInput.value, 10);
      if (isNaN(w) || isNaN(h) || w < 1 || h < 1 || w > 8192 || h > 8192) {
        NotificationManager.error(
          'Invalid Dimensions',
          'Width and height must be between 1 and 8192 pixels.'
        );
        return null;
      }
      return { w, h };
    };

    drawer.querySelector('#canvas-drawer-close')?.addEventListener('click', () => this.close());

    drawer.querySelectorAll<HTMLButtonElement>('.canvas-preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const w = btn.dataset.w;
        const h = btn.dataset.h;
        if (w) widthInput.value = w;
        if (h) heightInput.value = h;
      });
    });

    drawer.querySelector('#canvas-resize-btn')?.addEventListener('click', () => {
      const dims = parseDims();
      if (!dims) return;
      this.options.onResizeCanvas(dims.w, dims.h);
      dimsBadge.textContent = `${dims.w}×${dims.h}`;
      this.close();
    });

    drawer.querySelector('#canvas-new-btn')?.addEventListener('click', () => {
      const dims = parseDims();
      if (!dims) return;
      this.options.onNewCanvas(dims.w, dims.h);
      this.close();
    });

    drawer.querySelector('#canvas-flatten-btn')?.addEventListener('click', () => {
      engine.flatten();
      NotificationManager.info('Flattened all layers into Background.');
      this.close();
    });

    drawer.querySelector('#canvas-clear-layer-btn')?.addEventListener('click', () => {
      const active = engine.getActiveLayer();
      if (!active) return;
      if (active.locked) {
        NotificationManager.info(`Layer "${active.name}" is locked.`);
        return;
      }
      active.clear();
      engine.render();
      engine.commitHistory();
      NotificationManager.info(`Cleared active layer "${active.name}".`);
      this.close();
    });

    if (this.onEscKey) {
      window.removeEventListener('keydown', this.onEscKey);
    }
    this.onEscKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && this.isOpen()) {
        e.preventDefault();
        this.close();
      }
    };
    window.addEventListener('keydown', this.onEscKey);
  }

  public close(): void {
    if (this.onEscKey) {
      window.removeEventListener('keydown', this.onEscKey);
      this.onEscKey = null;
    }
    if (this.drawerEl && !this.drawerEl.hidden) {
      this.drawerEl.hidden = true;
      this.options.onVisibilityChange?.(false);
    }
  }
}
