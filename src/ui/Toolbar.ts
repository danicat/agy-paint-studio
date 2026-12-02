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
import type { BaseTool } from '../engine/tools/BaseTool.ts';
import { SelectionTool } from '../engine/tools/SelectionTool.ts';
import { ShapeTool } from '../engine/tools/ShapeTool.ts';
import { TextTool } from '../engine/tools/TextTool.ts';
import { BucketTool } from '../engine/tools/BucketTool.ts';
import { EraserTool } from '../engine/tools/EraserTool.ts';
import { ICONS } from './icons.ts';
import { installToolbarFocusgroupFallback, upgradeToolbarTooltips } from './a11y.ts';
import { shouldIgnoreCanvasShortcut } from './Modal.ts';

interface ToolButtonDef {
  id: string;
  label: string;
  kbd: string;
  icon: string;
}

const TOOL_BUTTONS: ToolButtonDef[] = [
  { id: 'select', label: 'Marquee Select', kbd: 'V', icon: ICONS.marquee },
  { id: 'brush', label: 'Brush', kbd: 'B', icon: ICONS.brush },
  { id: 'pencil', label: 'Pencil', kbd: 'P', icon: ICONS.pencil },
  { id: 'eraser', label: 'Eraser', kbd: 'E', icon: ICONS.eraser },
  { id: 'rect', label: 'Rectangle', kbd: 'U', icon: ICONS.rect },
  { id: 'circle', label: 'Ellipse', kbd: 'O', icon: ICONS.circle },
  { id: 'line', label: 'Line', kbd: 'L', icon: ICONS.line },
  { id: 'arrow', label: 'Arrow', kbd: 'A', icon: ICONS.arrow },
  { id: 'text', label: 'Text', kbd: 'T', icon: ICONS.textTool },
  { id: 'bucket', label: 'Paint Bucket', kbd: 'G', icon: ICONS.bucket },
  { id: 'eyedropper', label: 'Eyedropper', kbd: 'I', icon: ICONS.eyedropper },
  { id: 'drag', label: 'Pan View', kbd: 'H', icon: ICONS.hand },
];

export class Toolbar {
  private engine: CanvasEngine;
  private container: HTMLElement;
  private primaryColorInput: HTMLInputElement | null = null;
  private secondaryColorInput: HTMLInputElement | null = null;
  private primarySwatch: HTMLElement | null = null;
  private secondarySwatch: HTMLElement | null = null;
  private onToolSizeAdjusted: (() => void) | null = null;
  private onToggleAiRefine: (() => void) | null = null;

  constructor(
    engine: CanvasEngine,
    container: HTMLElement,
    options: {
      onToolSizeAdjusted?: () => void;
      onToggleAiRefine?: () => void;
    } = {}
  ) {
    this.engine = engine;
    this.container = container;
    this.onToolSizeAdjusted = options.onToolSizeAdjusted ?? null;
    this.onToggleAiRefine = options.onToggleAiRefine ?? null;

    this.render();
    this.bindEvents();

    // Default active tool: Brush
    this.activateTool('brush');
    installToolbarFocusgroupFallback(this.container);
    upgradeToolbarTooltips(this.container);
  }

  private render(): void {
    const toolButtonsHtml = TOOL_BUTTONS.map(
      (t) => `
        <button
          type="button"
          id="tool-${t.id}"
          data-tool="${t.id}"
          class="tool-btn"
          aria-pressed="${t.id === 'brush'}"
          aria-label="${t.label} (${t.kbd})"
          title="${t.label} (${t.kbd})"
          data-tip="${t.label}"
          data-kbd="${t.kbd}"
          data-axis="inline-end"
        >${t.icon}</button>
      `
    ).join('');

    this.container.innerHTML = `
      <div
        class="tools-group"
        role="toolbar"
        aria-orientation="vertical"
        focusgroup="toolbar wrap block"
        aria-label="Drawing tools"
      >
        ${toolButtonsHtml}
      </div>

      <div class="toolbar-color-dock" role="group" aria-label="Foreground and background colors">
        <div class="toolbar-color-wells">
          <div id="prop-primary-swatch" class="prop-swatch toolbar-swatch-primary" title="Foreground color">
            <input type="color" id="prop-primary-color" value="${this.engine.primaryColor}" aria-label="Foreground color" />
          </div>
          <div id="prop-secondary-swatch" class="prop-swatch toolbar-swatch-secondary" title="Background color">
            <input type="color" id="prop-secondary-color" value="${this.engine.secondaryColor}" aria-label="Background color" />
          </div>
        </div>
        <button
          type="button"
          id="prop-btn-swap-colors"
          class="btn-swap-colors"
          title="Swap colors (X)"
          aria-label="Swap foreground and background colors (X)"
          data-tip="Swap colors"
          data-kbd="X"
          data-axis="inline-end"
        >${ICONS.swap}</button>
      </div>
    `;

    this.primaryColorInput = this.container.querySelector('#prop-primary-color');
    this.secondaryColorInput = this.container.querySelector('#prop-secondary-color');
    this.primarySwatch = this.container.querySelector('#prop-primary-swatch');
    this.secondarySwatch = this.container.querySelector('#prop-secondary-swatch');
    this.updateColorSwatches();
  }

  public updateColorSwatches(): void {
    if (this.primarySwatch) this.primarySwatch.style.backgroundColor = this.engine.primaryColor;
    if (this.secondarySwatch) this.secondarySwatch.style.backgroundColor = this.engine.secondaryColor;
    if (this.primaryColorInput) this.primaryColorInput.value = this.engine.primaryColor;
    if (this.secondaryColorInput) this.secondaryColorInput.value = this.engine.secondaryColor;
  }

  public activateTool(toolId: string): void {
    this.engine.setTool(toolId);
    this.syncActiveButton(this.engine.activeTool);
  }

  private syncActiveButton(toolOrId: BaseTool | string | null | undefined): void {
    const tool =
      typeof toolOrId === 'string'
        ? this.engine.getActiveTool()
        : toolOrId || this.engine.activeTool;

    let activeBtnKey = typeof toolOrId === 'string' ? toolOrId : tool?.id || 'brush';
    if (tool instanceof ShapeTool || tool?.id === 'shape') {
      activeBtnKey = (tool as ShapeTool).shapeType;
    }

    this.container.querySelectorAll<HTMLButtonElement>('.tool-btn').forEach((btn) => {
      const isMatch = btn.getAttribute('data-tool') === activeBtnKey;
      btn.setAttribute('aria-pressed', String(isMatch));
    });
  }

  public swapColors(): void {
    const temp = this.engine.primaryColor;
    this.engine.primaryColor = this.engine.secondaryColor;
    this.engine.secondaryColor = temp;
    this.updateColorSwatches();
    this.engine.notifyColorChange(this.engine.primaryColor);
  }

  private adjustActiveToolSize(delta: number): void {
    const tool = this.engine.activeTool;
    if (tool instanceof TextTool) {
      tool.fontSize = Math.max(8, Math.min(120, tool.fontSize + delta));
    } else if (tool instanceof BucketTool) {
      tool.tolerance = Math.max(0, Math.min(100, tool.tolerance + delta));
    } else if (tool instanceof EraserTool) {
      tool.size = Math.max(1, Math.min(100, tool.size + delta));
    } else {
      this.engine.brushSize = Math.max(1, Math.min(100, this.engine.brushSize + delta));
    }
    this.engine.setTool(this.engine.activeTool);
    this.onToolSizeAdjusted?.();
  }

  private bindEvents(): void {
    this.container.querySelectorAll('.tool-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const toolId = btn.getAttribute('data-tool');
        if (toolId) {
          this.activateTool(toolId);
        }
      });
    });

    this.primaryColorInput?.addEventListener('input', () => {
      this.engine.primaryColor = this.primaryColorInput!.value;
      this.updateColorSwatches();
      this.engine.notifyColorChange(this.engine.primaryColor);
    });

    this.secondaryColorInput?.addEventListener('input', () => {
      this.engine.secondaryColor = this.secondaryColorInput!.value;
      this.updateColorSwatches();
      this.engine.notifyColorChange(this.engine.primaryColor);
    });

    this.container.querySelector('#prop-btn-swap-colors')?.addEventListener('click', () => {
      this.swapColors();
    });

    this.engine.addColorChangeListener(() => {
      this.updateColorSwatches();
    });

    this.engine.addToolChangeListener((toolOrId) => {
      this.syncActiveButton(toolOrId);
    });

    window.addEventListener('keydown', (e: KeyboardEvent) => {
      if (shouldIgnoreCanvasShortcut(e)) return;

      const isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
      const isCmdOrCtrl = isMac ? e.metaKey : e.ctrlKey;
      const key = e.key.toLowerCase();

      if (isCmdOrCtrl) {
        if (e.defaultPrevented) return;
        if (key === 'z') {
          e.preventDefault();
          if (e.shiftKey) {
            this.engine.redo();
          } else {
            this.engine.undo();
          }
        } else if (key === 'y') {
          e.preventDefault();
          this.engine.redo();
        } else if (key === 'x' && this.engine.activeTool instanceof SelectionTool) {
          e.preventDefault();
          this.engine.activeTool.cut(this.engine);
        } else if (key === 'c' && this.engine.activeTool instanceof SelectionTool) {
          e.preventDefault();
          this.engine.activeTool.copy(this.engine);
        } else if (key === 'v' && this.engine.activeTool instanceof SelectionTool) {
          e.preventDefault();
          this.engine.activeTool.paste(this.engine);
        }
        return;
      }

      if (e.altKey || e.metaKey || e.ctrlKey) return;

      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (!e.defaultPrevented && this.engine.activeTool instanceof SelectionTool) {
          e.preventDefault();
          this.engine.activeTool.deleteSelection(this.engine);
        }
        return;
      }

      switch (key) {
        case 'v':
          this.activateTool('select');
          break;
        case 'b':
          this.activateTool('brush');
          break;
        case 'p':
          this.activateTool('pencil');
          break;
        case 'e':
          this.activateTool('eraser');
          break;
        case 'u':
          this.activateTool('rect');
          break;
        case 'o':
          this.activateTool('circle');
          break;
        case 'l':
          this.activateTool('line');
          break;
        case 'a':
          this.activateTool('arrow');
          break;
        case 't':
          this.activateTool('text');
          break;
        case 'g':
          this.activateTool('bucket');
          break;
        case 'i':
          this.activateTool('eyedropper');
          break;
        case 'h':
          this.activateTool('drag');
          break;
        case 'r':
          this.onToggleAiRefine?.();
          break;
        case 'x':
          this.swapColors();
          break;
        case '[':
          this.adjustActiveToolSize(-2);
          break;
        case ']':
          this.adjustActiveToolSize(2);
          break;
        case '-':
          this.engine.zoomAt(-0.15);
          break;
        case '+':
        case '=':
          this.engine.zoomAt(0.15);
          break;
        case '0':
          this.engine.resetZoom();
          break;
      }
    });
  }
}
