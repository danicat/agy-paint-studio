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
import { ShapeTool } from '../engine/tools/ShapeTool.ts';
import { SelectionTool } from '../engine/tools/SelectionTool.ts';
import { DragTool } from '../engine/tools/DragTool.ts';
import { BucketTool } from '../engine/tools/BucketTool.ts';
import { TextTool } from '../engine/tools/TextTool.ts';
import { EraserTool } from '../engine/tools/EraserTool.ts';
import { ICONS } from './icons.ts';
import { installToolbarFocusgroupFallback, upgradeToolbarTooltips } from './a11y.ts';

export class PropertyBar {
  private engine: CanvasEngine;
  private container: HTMLElement;
  private onToggleAiRefine: (() => boolean) | null = null;
  private onPasteTrigger: (() => void | Promise<void>) | null = null;

  private sizeLabel: HTMLElement | null = null;
  private sizeSlider: HTMLInputElement | null = null;
  private sizeValueLabel: HTMLElement | null = null;
  private opacitySlider: HTMLInputElement | null = null;
  private opacityValueLabel: HTMLElement | null = null;
  private shapeOptionsContainer: HTMLElement | null = null;
  private selectionOptionsContainer: HTMLElement | null = null;
  private dragOptionsContainer: HTMLElement | null = null;
  private aiRefineToggleBtn: HTMLButtonElement | null = null;

  constructor(
    engine: CanvasEngine,
    container: HTMLElement,
    options: {
      onToggleAiRefine?: () => boolean;
      onPasteTrigger?: () => void | Promise<void>;
    } = {}
  ) {
    this.engine = engine;
    this.container = container;
    this.onToggleAiRefine = options.onToggleAiRefine ?? null;
    this.onPasteTrigger = options.onPasteTrigger ?? null;

    this.render();
    this.bindEvents();
    this.syncActiveTool(this.engine.activeTool);
    installToolbarFocusgroupFallback(this.container);
    upgradeToolbarTooltips(this.container);
  }

  public setAiRefineExpanded(expanded: boolean): void {
    this.aiRefineToggleBtn?.setAttribute('aria-pressed', String(expanded));
  }

  private render(): void {
    this.container.innerHTML = `
      <div class="property-bar-inner" role="toolbar" focusgroup="toolbar wrap" aria-label="Tool properties">
        <div class="prop-group" title="Tool size">
          <span class="prop-label" id="prop-size-label">Size</span>
          <input type="range" id="prop-brush-size" min="1" max="100" value="${this.engine.brushSize}" class="range-slider range-sm" aria-label="Brush or stroke size" />
          <span id="prop-brush-size-val" class="prop-value-pill">${this.engine.brushSize}px</span>
        </div>

        <span class="h-sep" role="separator" aria-orientation="vertical"></span>

        <div class="prop-group" title="Tool opacity">
          <span class="prop-label">Opacity</span>
          <input type="range" id="prop-brush-opacity" min="1" max="100" value="${Math.round(this.engine.brushOpacity * 100)}" class="range-slider range-xs" aria-label="Tool opacity" />
          <span id="prop-brush-opacity-val" class="prop-value-pill">${Math.round(this.engine.brushOpacity * 100)}%</span>
        </div>

        <span class="h-sep" role="separator" aria-orientation="vertical"></span>

        <div class="prop-quick-palette" role="group" aria-label="Quick colors">
          <button type="button" class="palette-dot" style="background:#09090b;" data-color="#09090b" title="Black" aria-label="Select Black"></button>
          <button type="button" class="palette-dot" style="background:#ffffff;" data-color="#ffffff" title="White" aria-label="Select White"></button>
          <button type="button" class="palette-dot" style="background:#ef4444;" data-color="#ef4444" title="Red" aria-label="Select Red"></button>
          <button type="button" class="palette-dot" style="background:#f97316;" data-color="#f97316" title="Orange" aria-label="Select Orange"></button>
          <button type="button" class="palette-dot" style="background:#22c55e;" data-color="#22c55e" title="Green" aria-label="Select Green"></button>
          <button type="button" class="palette-dot" style="background:#3b82f6;" data-color="#3b82f6" title="Blue" aria-label="Select Blue"></button>
          <button type="button" class="palette-dot palette-dot-extra" style="background:#eab308;" data-color="#eab308" title="Yellow" aria-label="Select Yellow"></button>
          <button type="button" class="palette-dot palette-dot-extra" style="background:#06b6d4;" data-color="#06b6d4" title="Cyan" aria-label="Select Cyan"></button>
          <button type="button" class="palette-dot palette-dot-extra" style="background:#8b5cf6;" data-color="#8b5cf6" title="Purple" aria-label="Select Purple"></button>
          <button type="button" class="palette-dot palette-dot-extra" style="background:#ec4899;" data-color="#ec4899" title="Pink" aria-label="Select Pink"></button>
        </div>

        <div id="prop-shape-options" class="prop-context-group" style="display: none;">
          <span class="h-sep" role="separator" aria-orientation="vertical"></span>
          <label class="checkbox-label" title="Fill closed shape with foreground color">
            <input type="checkbox" id="prop-shape-fill" aria-label="Fill shape" />
            <span>Fill</span>
          </label>
        </div>

        <div id="prop-selection-options" class="prop-context-group" style="display: none;">
          <span class="h-sep" role="separator" aria-orientation="vertical"></span>
          <button type="button" id="prop-sel-cut" class="btn btn-xs btn-outline" title="Cut selection (⌘X)" aria-label="Cut selection">Cut</button>
          <button type="button" id="prop-sel-copy" class="btn btn-xs btn-outline" title="Copy selection (⌘C)" aria-label="Copy selection">Copy</button>
          <button type="button" id="prop-sel-paste" class="btn btn-xs btn-outline" title="Paste (⌘V)" aria-label="Paste selection">Paste</button>
          <button type="button" id="prop-sel-delete" class="btn btn-xs btn-outline" title="Clear pixels (⌫)" aria-label="Clear selection">Clear</button>
          <button type="button" id="prop-sel-deselect" class="icon-btn" title="Deselect (Esc)" aria-label="Deselect" data-tip="Deselect" data-kbd="Esc" data-axis="block-end">${ICONS.close}</button>
        </div>

        <div id="prop-drag-options" class="prop-context-group" style="display: none;">
          <span class="h-sep" role="separator" aria-orientation="vertical"></span>
          <button type="button" id="prop-drag-recenter" class="btn btn-xs btn-outline" title="Fit canvas to viewport (⌘9)" aria-label="Fit view">
            ${ICONS.fitView}
            <span>Fit</span>
          </button>
        </div>
      </div>

      <div class="zone-strip-right">
        <button
          type="button"
          id="ai-refine-toggle-btn"
          class="icon-btn"
          aria-pressed="false"
          aria-controls="ai-refine-bar"
          aria-label="Local Gemini Refine (R)"
          title="Local Gemini Refine (R)"
          data-tip="Local Gemini Refine"
          data-kbd="R"
          data-axis="block-end"
        >${ICONS.aiWand}</button>
      </div>
    `;

    this.sizeLabel = this.container.querySelector('#prop-size-label');
    this.sizeSlider = this.container.querySelector('#prop-brush-size');
    this.sizeValueLabel = this.container.querySelector('#prop-brush-size-val');
    this.opacitySlider = this.container.querySelector('#prop-brush-opacity');
    this.opacityValueLabel = this.container.querySelector('#prop-brush-opacity-val');
    this.shapeOptionsContainer = this.container.querySelector('#prop-shape-options');
    this.selectionOptionsContainer = this.container.querySelector('#prop-selection-options');
    this.dragOptionsContainer = this.container.querySelector('#prop-drag-options');
    this.aiRefineToggleBtn = this.container.querySelector('#ai-refine-toggle-btn');
  }

  private bindEvents(): void {
    this.sizeSlider?.addEventListener('input', () => {
      const val = parseInt(this.sizeSlider!.value, 10);
      if (this.engine.activeTool instanceof BucketTool) {
        this.engine.activeTool.tolerance = val;
        if (this.sizeValueLabel) this.sizeValueLabel.textContent = `±${val}`;
      } else if (this.engine.activeTool instanceof TextTool) {
        this.engine.activeTool.fontSize = val;
        if (this.sizeValueLabel) this.sizeValueLabel.textContent = `${val}px`;
      } else if (this.engine.activeTool instanceof EraserTool) {
        this.engine.activeTool.size = val;
        if (this.sizeValueLabel) this.sizeValueLabel.textContent = `${val}px`;
        this.engine.renderOverlay();
      } else {
        this.engine.brushSize = val;
        if (this.sizeValueLabel) this.sizeValueLabel.textContent = `${val}px`;
      }
    });

    this.opacitySlider?.addEventListener('input', () => {
      const val = parseInt(this.opacitySlider!.value, 10);
      this.engine.brushOpacity = val / 100;
      if (this.opacityValueLabel) this.opacityValueLabel.textContent = `${val}%`;
    });

    this.container.querySelectorAll<HTMLButtonElement>('.palette-dot').forEach((dot) => {
      dot.addEventListener('click', () => {
        const color = dot.getAttribute('data-color');
        if (color) {
          this.engine.primaryColor = color;
          this.engine.notifyColorChange(color);
        }
      });
    });

    const shapeFillCheckbox = this.container.querySelector('#prop-shape-fill') as HTMLInputElement | null;
    shapeFillCheckbox?.addEventListener('change', () => {
      if (this.engine.activeTool instanceof ShapeTool) {
        this.engine.activeTool.fill = shapeFillCheckbox.checked;
      }
    });

    this.container.querySelector('#prop-sel-cut')?.addEventListener('click', () => {
      if (this.engine.activeTool instanceof SelectionTool) {
        this.engine.activeTool.cut(this.engine);
      }
    });
    this.container.querySelector('#prop-sel-copy')?.addEventListener('click', () => {
      if (this.engine.activeTool instanceof SelectionTool) {
        this.engine.activeTool.copy(this.engine);
      }
    });
    this.container.querySelector('#prop-sel-paste')?.addEventListener('click', () => {
      if (this.onPasteTrigger) {
        void this.onPasteTrigger();
      } else if (this.engine.activeTool instanceof SelectionTool) {
        this.engine.activeTool.paste(this.engine);
      }
    });
    this.container.querySelector('#prop-sel-delete')?.addEventListener('click', () => {
      if (this.engine.activeTool instanceof SelectionTool) {
        this.engine.activeTool.deleteSelection(this.engine);
      }
    });
    this.container.querySelector('#prop-sel-deselect')?.addEventListener('click', () => {
      if (this.engine.activeTool instanceof SelectionTool) {
        this.engine.activeTool.deselect(this.engine);
      }
    });

    this.container.querySelector('#prop-drag-recenter')?.addEventListener('click', () => {
      this.engine.fitToViewport();
    });

    this.aiRefineToggleBtn?.addEventListener('click', () => {
      if (this.onToggleAiRefine) {
        const expanded = this.onToggleAiRefine();
        this.setAiRefineExpanded(expanded);
      }
    });

    this.engine.addToolChangeListener((tool) => {
      this.syncActiveTool(tool);
    });
  }

  public syncActiveTool(toolOrId: unknown): void {
    const tool =
      typeof toolOrId === 'string'
        ? this.engine.getActiveTool()
        : (toolOrId as typeof this.engine.activeTool) || this.engine.activeTool;
    if (!tool) return;

    const isShape = tool instanceof ShapeTool || tool.id === 'shape';
    const isClosedShape =
      isShape &&
      tool instanceof ShapeTool &&
      (tool.shapeType === 'rect' || tool.shapeType === 'circle');
    const isSelection = tool instanceof SelectionTool || tool.id === 'select';
    const isDrag = tool instanceof DragTool || tool.id === 'drag';
    const isBucket = tool instanceof BucketTool || tool.id === 'bucket';
    const isText = tool instanceof TextTool || tool.id === 'text';
    const isEraser = tool instanceof EraserTool || tool.id === 'eraser';

    if (this.sizeLabel && this.sizeSlider && this.sizeValueLabel) {
      if (isBucket && tool instanceof BucketTool) {
        this.sizeLabel.textContent = 'Tol';
        this.sizeSlider.setAttribute('aria-label', 'Color proximity threshold');
        this.sizeSlider.min = '0';
        this.sizeSlider.max = '100';
        this.sizeSlider.value = String(tool.tolerance);
        this.sizeValueLabel.textContent = `±${tool.tolerance}`;
      } else if (isText && tool instanceof TextTool) {
        this.sizeLabel.textContent = 'Font';
        this.sizeSlider.setAttribute('aria-label', 'Text font size');
        this.sizeSlider.min = '8';
        this.sizeSlider.max = '120';
        this.sizeSlider.value = String(tool.fontSize);
        this.sizeValueLabel.textContent = `${tool.fontSize}px`;
      } else if (isEraser && tool instanceof EraserTool) {
        this.sizeLabel.textContent = 'Size';
        this.sizeSlider.setAttribute('aria-label', 'Eraser size');
        this.sizeSlider.min = '1';
        this.sizeSlider.max = '100';
        this.sizeSlider.value = String(tool.size);
        this.sizeValueLabel.textContent = `${tool.size}px`;
      } else {
        this.sizeLabel.textContent = 'Size';
        this.sizeSlider.setAttribute('aria-label', 'Brush or stroke size');
        this.sizeSlider.min = '1';
        this.sizeSlider.max = '100';
        this.sizeSlider.value = String(this.engine.brushSize);
        this.sizeValueLabel.textContent = `${this.engine.brushSize}px`;
      }
    }

    if (this.opacitySlider && this.opacityValueLabel) {
      const pct = Math.round(this.engine.brushOpacity * 100);
      this.opacitySlider.value = String(pct);
      this.opacityValueLabel.textContent = `${pct}%`;
    }

    if (this.shapeOptionsContainer) {
      this.shapeOptionsContainer.style.display = isClosedShape ? 'inline-flex' : 'none';
      if (isClosedShape && tool instanceof ShapeTool) {
        const shapeFill = this.container.querySelector('#prop-shape-fill') as HTMLInputElement | null;
        if (shapeFill) shapeFill.checked = tool.fill;
      }
    }

    if (this.selectionOptionsContainer) {
      this.selectionOptionsContainer.style.display = isSelection ? 'inline-flex' : 'none';
    }

    if (this.dragOptionsContainer) {
      this.dragOptionsContainer.style.display = isDrag ? 'inline-flex' : 'none';
    }
  }
}
