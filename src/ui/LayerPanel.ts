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
import { isImeComposing } from './Modal.ts';

export class LayerPanel {
  private engine: CanvasEngine;
  private container: HTMLElement;
  private onClose: (() => void) | null = null;

  constructor(
    engine: CanvasEngine,
    container: HTMLElement,
    options: { onClose?: () => void } = {}
  ) {
    this.engine = engine;
    this.container = container;
    this.onClose = options.onClose ?? null;

    this.render();
    this.engine.addLayerChangeListener(() => {
      this.render();
    });
  }

  public render(): void {
    this.container.innerHTML = `
      <div class="layer-panel-header">
        <div class="layer-panel-title-wrap">
          ${ICONS.layers}
          <span class="layer-panel-title">Layers</span>
          <span id="layer-count-badge" class="layer-count-badge"></span>
        </div>
        <div class="layer-panel-actions" role="toolbar" aria-label="Layer actions">
          <button type="button" id="btn-add-layer" class="icon-btn" title="New Layer" aria-label="New Layer">${ICONS.plus}</button>
          <button type="button" id="btn-dup-layer" class="icon-btn" title="Duplicate Layer" aria-label="Duplicate Layer">${ICONS.duplicate}</button>
          <button type="button" id="btn-merge-down" class="icon-btn" title="Merge Down" aria-label="Merge Down">${ICONS.mergeDown}</button>
          <button type="button" id="btn-del-layer" class="icon-btn" title="Delete Layer" aria-label="Delete Layer">${ICONS.trash}</button>
          ${this.onClose ? `<button type="button" id="btn-close-layers" class="icon-btn" title="Close Layers" aria-label="Close Layers">${ICONS.close}</button>` : ''}
        </div>
      </div>

      <div class="layer-properties-box">
        <div class="layer-prop-row">
          <span style="font-size:11px;color:var(--ui-text-muted);">Blend</span>
          <select id="layer-blend-select" class="select-box select-xs" aria-label="Layer blend mode">
            <option value="source-over">Normal</option>
            <option value="multiply">Multiply</option>
            <option value="screen">Screen</option>
            <option value="overlay">Overlay</option>
            <option value="darken">Darken</option>
            <option value="lighten">Lighten</option>
            <option value="color-dodge">Color Dodge</option>
            <option value="color-burn">Color Burn</option>
            <option value="hard-light">Hard Light</option>
            <option value="soft-light">Soft Light</option>
            <option value="difference">Difference</option>
            <option value="exclusion">Exclusion</option>
          </select>
        </div>
        <div class="layer-prop-row">
          <span style="font-size:11px;color:var(--ui-text-muted);">Opacity</span>
          <input type="range" id="layer-opacity-slider" min="0" max="100" value="100" class="range-slider range-xs" aria-label="Layer opacity" />
          <span id="layer-opacity-val" class="prop-value-pill">100%</span>
        </div>
      </div>

      <div id="layers-stack-list" class="layers-stack-list" role="list" aria-label="Layers stack"></div>

      <div class="layer-panel-footer">
        <button type="button" id="btn-layer-up" class="btn btn-xs btn-outline" title="Move Active Layer Up" aria-label="Move Active Layer Up">
          ${ICONS.chevronUp}<span>Up</span>
        </button>
        <button type="button" id="btn-layer-down" class="btn btn-xs btn-outline" title="Move Active Layer Down" aria-label="Move Active Layer Down">
          ${ICONS.chevronDown}<span>Down</span>
        </button>
      </div>
    `;

    const countBadge = this.container.querySelector('#layer-count-badge');
    if (countBadge) {
      countBadge.textContent = String(this.engine.layers.length);
    }

    this.bindHeaderActions();
    this.renderLayersList();
    this.updateActiveLayerProps();
  }

  private bindHeaderActions(): void {
    this.container.querySelector('#btn-add-layer')?.addEventListener('click', () => {
      this.engine.addLayer();
    });

    this.container.querySelector('#btn-dup-layer')?.addEventListener('click', () => {
      this.engine.duplicateLayer();
    });

    this.container.querySelector('#btn-merge-down')?.addEventListener('click', () => {
      this.engine.mergeDown();
    });

    this.container.querySelector('#btn-del-layer')?.addEventListener('click', () => {
      this.engine.deleteLayer();
    });

    this.container.querySelector('#btn-close-layers')?.addEventListener('click', () => {
      this.onClose?.();
    });

    this.container.querySelector('#btn-layer-up')?.addEventListener('click', () => {
      const idx = this.engine.activeLayerIndex;
      if (idx < this.engine.layers.length - 1) {
        this.engine.moveLayer(idx, idx + 1);
      }
    });

    this.container.querySelector('#btn-layer-down')?.addEventListener('click', () => {
      const idx = this.engine.activeLayerIndex;
      if (idx > 0) {
        this.engine.moveLayer(idx, idx - 1);
      }
    });

    const blendSelect = this.container.querySelector('#layer-blend-select') as HTMLSelectElement | null;
    blendSelect?.addEventListener('change', () => {
      const active = this.engine.getActiveLayer();
      if (active) {
        active.blendMode = blendSelect.value as GlobalCompositeOperation;
        active.markDirty();
        this.engine.render();
        this.engine.commitHistory();
      }
    });

    const opacitySlider = this.container.querySelector('#layer-opacity-slider') as HTMLInputElement | null;
    const opacityLabel = this.container.querySelector('#layer-opacity-val') as HTMLElement | null;
    opacitySlider?.addEventListener('input', () => {
      const active = this.engine.getActiveLayer();
      const val = parseInt(opacitySlider.value, 10);
      if (active) {
        active.opacity = val / 100;
        if (opacityLabel) opacityLabel.textContent = `${val}%`;
        this.engine.render();
      }
    });
    opacitySlider?.addEventListener('change', () => {
      const active = this.engine.getActiveLayer();
      if (active) {
        active.markDirty();
      }
      this.engine.commitHistory();
    });
  }

  private updateActiveLayerProps(): void {
    const active = this.engine.getActiveLayer();
    if (!active) return;

    const blendSelect = this.container.querySelector('#layer-blend-select') as HTMLSelectElement | null;
    if (blendSelect) blendSelect.value = active.blendMode;

    const opacitySlider = this.container.querySelector('#layer-opacity-slider') as HTMLInputElement | null;
    const opacityLabel = this.container.querySelector('#layer-opacity-val') as HTMLElement | null;
    if (opacitySlider) {
      const pct = Math.round(active.opacity * 100);
      opacitySlider.value = String(pct);
      if (opacityLabel) opacityLabel.textContent = `${pct}%`;
    }
  }

  private startInlineRename(layerIndex: number, nameSpan: HTMLSpanElement): void {
    const layer = this.engine.layers[layerIndex];
    if (!layer || !nameSpan.parentElement) return;

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'layer-rename-input';
    input.value = layer.name;
    input.maxLength = 64;
    input.setAttribute('aria-label', 'Rename layer');

    let finished = false;
    const finish = (commit: boolean) => {
      if (finished) return;
      finished = true;
      if (commit) {
        const sanitized = input.value.trim().slice(0, 64);
        if (sanitized && sanitized !== layer.name) {
          layer.name = sanitized;
          layer.markDirty();
          this.engine.commitHistory();
        }
      }
      this.render();
    };

    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('dblclick', (e) => e.stopPropagation());
    input.addEventListener('keydown', (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        finish(false);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (isImeComposing(e)) return;
        finish(true);
      }
    });
    input.addEventListener('blur', () => finish(true));

    nameSpan.replaceWith(input);
    input.focus();
    input.select();
  }

  private renderLayersList(): void {
    const listEl = this.container.querySelector('#layers-stack-list');
    if (!listEl) return;
    listEl.textContent = '';

    for (let i = this.engine.layers.length - 1; i >= 0; i--) {
      const layer = this.engine.layers[i];
      const isActive = i === this.engine.activeLayerIndex;

      const row = document.createElement('div');
      row.className = `layer-item ${isActive ? 'active' : ''} ${layer.locked ? 'locked' : ''}`;
      row.setAttribute('role', 'listitem');
      row.onclick = () => {
        this.engine.setActiveLayerIndex(i);
        this.render();
      };

      const eyeBtn = document.createElement('button');
      eyeBtn.type = 'button';
      eyeBtn.className = `layer-eye-btn ${layer.visible ? '' : 'hidden-layer'}`;
      eyeBtn.innerHTML = layer.visible ? ICONS.eye : ICONS.eyeOff;
      eyeBtn.title = layer.visible ? 'Hide layer' : 'Show layer';
      eyeBtn.setAttribute('aria-label', layer.visible ? `Hide ${layer.name}` : `Show ${layer.name}`);
      eyeBtn.setAttribute('aria-pressed', String(layer.visible));
      eyeBtn.onclick = (e) => {
        e.stopPropagation();
        layer.visible = !layer.visible;
        layer.markDirty();
        this.engine.render();
        this.engine.commitHistory();
        this.render();
      };

      const lockBtn = document.createElement('button');
      lockBtn.type = 'button';
      lockBtn.className = `layer-eye-btn layer-lock-btn ${layer.locked ? 'locked-layer' : 'unlocked-layer'}`;
      lockBtn.style.color = layer.locked ? 'var(--ui-accent)' : 'var(--ui-text-muted)';
      lockBtn.style.opacity = layer.locked ? '1' : '0.45';
      lockBtn.innerHTML = layer.locked ? ICONS.lock : ICONS.unlock;
      lockBtn.title = layer.locked ? 'Unlock layer' : 'Lock layer';
      lockBtn.setAttribute('aria-label', layer.locked ? `Unlock ${layer.name}` : `Lock ${layer.name}`);
      lockBtn.setAttribute('aria-pressed', String(layer.locked));
      lockBtn.onclick = (e) => {
        e.stopPropagation();
        layer.locked = !layer.locked;
        layer.markDirty();
        this.engine.commitHistory();
        this.render();
      };

      const thumb = document.createElement('canvas');
      thumb.className = 'layer-thumb';
      thumb.width = 34;
      thumb.height = 22;
      const tCtx = thumb.getContext('2d');
      if (tCtx) {
        tCtx.clearRect(0, 0, 34, 22);
        tCtx.drawImage(layer.canvas, 0, 0, 34, 22);
      }

      const nameSpan = document.createElement('span');
      nameSpan.className = 'layer-name';
      nameSpan.textContent = layer.name;
      nameSpan.title = 'Double-click to rename';
      nameSpan.ondblclick = (e) => {
        e.stopPropagation();
        this.startInlineRename(i, nameSpan);
      };

      row.appendChild(eyeBtn);
      row.appendChild(lockBtn);
      row.appendChild(thumb);
      row.appendChild(nameSpan);

      listEl.appendChild(row);
    }
  }
}
