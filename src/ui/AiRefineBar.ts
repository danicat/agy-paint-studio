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
import { refineStagedImage, stageBinary } from '../utils/api.ts';
import { canvasToBlob, decodeImageElement } from '../utils/imageIO.ts';
import { ICONS } from './icons.ts';
import { isImeComposing } from './Modal.ts';
import { NotificationManager } from './Notification.ts';
import { upgradeToolbarTooltips } from './a11y.ts';

export interface AiRefineController {
  toggle: () => boolean;
  open: () => void;
  close: () => void;
  isOpen: () => boolean;
}

export function mountAiRefineBar(
  bar: HTMLElement,
  engine: CanvasEngine,
  options: { onVisibilityChange?: (open: boolean) => void } = {}
): AiRefineController {
  bar.innerHTML = `
    <div class="ai-refine-row">
      <div class="ai-preset-group" role="group" aria-label="Local Gemini style presets">
        <button type="button" class="ai-preset-btn" data-ai-preset="beautify" title="Beautify sketch" aria-label="Beautify sketch" data-tip="Beautify" data-axis="block-end">
          ${ICONS.aiWand}<span>Beautify</span>
        </button>
        <button type="button" class="ai-preset-btn" data-ai-preset="apply-notes" title="Apply redlines and notes" aria-label="Apply notes" data-tip="Apply Notes" data-axis="block-end">
          ${ICONS.presetNotes}<span>Notes</span>
        </button>
        <button type="button" class="ai-preset-btn" data-ai-preset="watercolor" title="Watercolor style" aria-label="Watercolor" data-tip="Watercolor" data-axis="block-end">
          ${ICONS.presetWater}<span>Watercolor</span>
        </button>
        <button type="button" class="ai-preset-btn" data-ai-preset="concept-art" title="Concept Art style" aria-label="Concept Art" data-tip="Concept Art" data-axis="block-end">
          ${ICONS.presetConcept}<span>Concept</span>
        </button>
        <button type="button" class="ai-preset-btn" data-ai-preset="vector" title="Flat Vector style" aria-label="Vector" data-tip="Vector" data-axis="block-end">
          ${ICONS.presetVector}<span>Vector</span>
        </button>
        <button type="button" class="ai-preset-btn" data-ai-preset="pixel-art" title="16-bit Pixel Art" aria-label="Pixel Art" data-tip="Pixel Art" data-axis="block-end">
          ${ICONS.presetPixel}<span>Pixel</span>
        </button>
        <button type="button" class="ai-preset-btn" data-ai-preset="3d-clay" title="3D Clay miniature" aria-label="3D Clay" data-tip="3D Clay" data-axis="block-end">
          ${ICONS.presetClay}<span>3D Clay</span>
        </button>
        <button type="button" class="ai-preset-btn" data-ai-preset="anime" title="Anime illustration" aria-label="Anime" data-tip="Anime" data-axis="block-end">
          ${ICONS.presetAnime}<span>Anime</span>
        </button>
      </div>
      <button type="button" id="btn-ai-refine-close" class="icon-btn" title="Close Local Gemini Refine (Esc)" aria-label="Close Local Gemini Refine" data-tip="Close" data-kbd="Esc" data-axis="block-end">
        ${ICONS.close}
      </button>
    </div>
    <div class="ai-refine-row">
      <input
        type="text"
        id="ai-refine-prompt"
        class="ai-prompt-input"
        placeholder="Local Gemini image edit or click a style preset..."
        aria-label="Local Gemini refinement prompt"
      />
      <button type="button" id="btn-ai-refine-generate" class="btn-ai-refine-submit" title="Refine canvas as new layer (Enter)">
        ${ICONS.aiWand}
        <span>Refine</span>
      </button>
    </div>
  `;

  upgradeToolbarTooltips(bar);

  const promptInput = bar.querySelector('#ai-refine-prompt') as HTMLInputElement | null;
  const generateBtn = bar.querySelector('#btn-ai-refine-generate') as HTMLButtonElement | null;
  const closeBtn = bar.querySelector('#btn-ai-refine-close') as HTMLButtonElement | null;
  const presetButtons = bar.querySelectorAll<HTMLButtonElement>('.ai-preset-btn');

  const setOpen = (next: boolean): boolean => {
    bar.hidden = !next;
    options.onVisibilityChange?.(next);
    if (next) {
      requestAnimationFrame(() => promptInput?.focus());
    }
    return next;
  };

  const triggerAiRefine = async (presetOverride?: string) => {
    if (!promptInput || !generateBtn) return;
    const prompt = promptInput.value.trim();
    const stylePreset = presetOverride || 'beautify';
    if (!presetOverride && !prompt) {
      NotificationManager.info('Type a refinement prompt or click a style preset.');
      promptInput.focus();
      return;
    }
    if (generateBtn.disabled) return;

    const originalHtml = generateBtn.innerHTML;
    generateBtn.disabled = true;
    generateBtn.textContent = 'Refining...';
    presetButtons.forEach((b) => {
      b.disabled = true;
    });

    let objectUrl: string | null = null;
    try {
      const compCanvas = engine.getCompositeCanvas();
      const pngBlob = await canvasToBlob(compCanvas, 'image/png');
      const staged = await stageBinary(pngBlob, 'ai-input.png', 'image/png');
      const resultBlob = await refineStagedImage(
        staged.stagedId,
        stylePreset,
        prompt || undefined,
        {
          onprogress: ({ progress, total }) => {
            if (typeof progress === 'number' && typeof total === 'number' && total > 0) {
              const pct = Math.max(0, Math.min(100, Math.round((progress / total) * 100)));
              generateBtn.textContent = `Refining ${pct}%...`;
            }
          },
        }
      );

      objectUrl = URL.createObjectURL(resultBlob);
      const img = await decodeImageElement(
        objectUrl,
        'Failed to decode the image returned by Gemini refinement.'
      );

      const labelSource = prompt || presetOverride || 'Refine';
      const newLayer = engine.addLayer(`AI: ${labelSource.substring(0, 24)}`);
      newLayer.ctx.drawImage(img, 0, 0, engine.width, engine.height);
      engine.render();
      engine.commitHistory();
      promptInput.value = '';
      NotificationManager.success('AI refinement added as a new layer.');
    } catch (err: unknown) {
      console.error('[AiRefineBar] AI refinement failed:', err);
      NotificationManager.error(
        'AI Refine Failed',
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      generateBtn.disabled = false;
      generateBtn.innerHTML = originalHtml;
      presetButtons.forEach((b) => {
        b.disabled = false;
      });
    }
  };

  generateBtn?.addEventListener('click', () => {
    void triggerAiRefine();
  });

  closeBtn?.addEventListener('click', () => {
    setOpen(false);
  });

  promptInput?.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      return;
    }
    if (e.key === 'Enter' && !isImeComposing(e)) {
      e.preventDefault();
      void triggerAiRefine();
    }
  });

  presetButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = btn.getAttribute('data-ai-preset');
      if (preset) {
        void triggerAiRefine(preset);
      }
    });
  });

  return {
    toggle: () => setOpen(bar.hidden),
    open: () => setOpen(true),
    close: () => setOpen(false),
    isOpen: () => !bar.hidden,
  };
}
