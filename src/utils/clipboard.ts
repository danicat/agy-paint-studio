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
import { Layer } from '../engine/Layer.ts';
import { SelectionTool } from '../engine/tools/SelectionTool.ts';
import { shouldIgnoreCanvasShortcut } from '../ui/Modal.ts';
import { NotificationManager } from '../ui/Notification.ts';
import { decodeImageElement } from './imageIO.ts';
import { importPsdFile } from './psd.ts';

export type ClipboardMediaPayload =
  | { kind: 'image'; blob: Blob; name: string }
  | { kind: 'psd'; blob: File; name: string };

const PREFERRED_IMAGE_MIMES = [
  'image/png',
  'image/webp',
  'image/jpeg',
  'image/gif',
  'image/svg+xml',
  'image/bmp',
  'image/avif',
] as const;

const IMAGE_EXTENSION_TO_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
};

const DATA_IMAGE_URI_RE =
  /^data:(image\/(?:png|webp|jpe?g|gif|svg\+xml|bmp|avif));base64,([A-Za-z0-9+/=\s]+)$/i;

const HTML_IMG_DATA_URI_RE =
  /<img\b[^>]*\bsrc=["'](data:image\/(?:png|webp|jpe?g|gif|svg\+xml|bmp|avif);base64,[^"']+)["']/i;

function inferExtensionMime(filename?: string | null): string {
  if (!filename) return '';
  const lower = filename.toLowerCase().trim();
  const dot = lower.lastIndexOf('.');
  if (dot < 0) return '';
  return IMAGE_EXTENSION_TO_MIME[lower.slice(dot)] || '';
}

function decodeDataImageUri(dataUri: string): Blob | null {
  const match = DATA_IMAGE_URI_RE.exec(dataUri.trim());
  if (!match) return null;
  const rawMime = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
  const cleanB64 = match[2].replace(/\s+/g, '');
  if (!cleanB64) return null;
  try {
    const binary = atob(cleanB64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: rawMime });
  } catch {
    return null;
  }
}

function stripImageExtension(name: string): string {
  return name.replace(/\.(psd|png|webp|jpe?g|gif|svg|bmp|avif|tiff?)$/i, '').trim();
}

function isGenericClipboardFilename(name?: string | null): boolean {
  if (!name) return true;
  const base = stripImageExtension(name).toLowerCase();
  return !base || base === 'image' || base === 'clipboard' || base === 'blob' || base === 'pasted image';
}

function makeUniquePastedLayerName(
  engine: CanvasEngine,
  rawName?: string | null,
  fallback = 'Pasted Layer'
): string {
  const cleaned =
    rawName && !isGenericClipboardFilename(rawName) ? stripImageExtension(rawName) : fallback;
  const existing = new Set(engine.layers.map((l) => l.name));
  if (!existing.has(cleaned)) return cleaned;
  let n = 2;
  while (existing.has(`${cleaned} ${n}`)) {
    n++;
  }
  return `${cleaned} ${n}`;
}

/**
 * Extract an image or `.psd` payload from a `ClipboardEvent.clipboardData` or
 * `DragEvent.dataTransfer`, preferring browser-decodable formats (`image/png`,
 * `image/webp`, `image/jpeg`, etc.) ahead of `image/tiff`.
 */
export function extractClipboardPayload(
  dt: DataTransfer | null | undefined
): ClipboardMediaPayload | null {
  if (!dt) return null;

  const files: File[] = [];
  const seen = new Set<File>();

  if (dt.items) {
    for (let i = 0; i < dt.items.length; i++) {
      const item = dt.items[i];
      if (item && item.kind === 'file') {
        const file = item.getAsFile();
        if (file && !seen.has(file)) {
          seen.add(file);
          files.push(file);
        }
      }
    }
  }

  if (dt.files) {
    for (let i = 0; i < dt.files.length; i++) {
      const file = dt.files[i];
      if (file && !seen.has(file)) {
        seen.add(file);
        files.push(file);
      }
    }
  }

  // 1. Direct .psd file
  for (const file of files) {
    const name = file.name || '';
    if (
      name.toLowerCase().endsWith('.psd') ||
      file.type.toLowerCase() === 'image/vnd.adobe.photoshop'
    ) {
      return {
        kind: 'psd',
        blob: file,
        name: name || 'Pasted.psd',
      };
    }
  }

  // 2. Ranked browser-decodable image MIME types (avoids picking macOS image/tiff over image/png)
  const normalizedCandidates = files.map((file) => {
    const rawType = (file.type || '').toLowerCase().trim();
    const mime =
      rawType === 'image/jpg'
        ? 'image/jpeg'
        : rawType || inferExtensionMime(file.name);
    return { file, mime };
  });

  for (const preferred of PREFERRED_IMAGE_MIMES) {
    const hit = normalizedCandidates.find((c) => c.mime === preferred && c.file.size > 0);
    if (hit) {
      const blob =
        hit.file.type === preferred
          ? hit.file
          : new Blob([hit.file], { type: preferred });
      return {
        kind: 'image',
        blob,
        name: hit.file.name || 'Pasted Image',
      };
    }
  }

  // 3. Any other non-empty image/* file
  const genericHit = normalizedCandidates.find(
    (c) => c.mime.startsWith('image/') && c.file.size > 0
  );
  if (genericHit) {
    return {
      kind: 'image',
      blob: genericHit.file,
      name: genericHit.file.name || 'Pasted Image',
    };
  }

  // 4. Inline base64 data:image/* in text/html or text/plain (zero external network fetches)
  if (typeof dt.getData === 'function') {
    const html = dt.getData('text/html') || '';
    if (html) {
      const htmlMatch = HTML_IMG_DATA_URI_RE.exec(html);
      if (htmlMatch) {
        const blob = decodeDataImageUri(htmlMatch[1]);
        if (blob) {
          return { kind: 'image', blob, name: 'Pasted Image' };
        }
      }
    }

    const plain = dt.getData('text/plain') || '';
    if (plain && plain.trim().toLowerCase().startsWith('data:image/')) {
      const blob = decodeDataImageUri(plain);
      if (blob) {
        return { kind: 'image', blob, name: 'Pasted Image' };
      }
    }
  }

  return null;
}

export function hasPlainTextClipboard(dt: DataTransfer | null | undefined): boolean {
  if (!dt || typeof dt.getData !== 'function') return false;
  const plain = (dt.getData('text/plain') || '').trim();
  if (!plain) return false;
  return !DATA_IMAGE_URI_RE.test(plain);
}

export type AsyncClipboardReadResult =
  | { status: 'ok'; payload: { kind: 'image'; blob: Blob; name: string } }
  | { status: 'empty' }
  | { status: 'unsupported' }
  | { status: 'permission-denied'; error: unknown };

export async function readClipboardImageViaAsyncApi(
  clipboard: Clipboard | undefined = typeof navigator !== 'undefined'
    ? navigator.clipboard
    : undefined
): Promise<AsyncClipboardReadResult> {
  if (!clipboard || typeof clipboard.read !== 'function') {
    return { status: 'unsupported' };
  }

  let items: ClipboardItems;
  try {
    items = await clipboard.read();
  } catch (err: unknown) {
    const name = err instanceof Error ? err.name : '';
    const msg = err instanceof Error ? err.message : String(err);
    if (
      name === 'NotAllowedError' ||
      name === 'SecurityError' ||
      /permission|allowed|policy|denied/i.test(msg)
    ) {
      return { status: 'permission-denied', error: err };
    }
    throw err;
  }

  for (const item of items) {
    const types = item.types || [];
    for (const preferred of PREFERRED_IMAGE_MIMES) {
      if (types.includes(preferred)) {
        const blob = await item.getType(preferred);
        if (blob && blob.size > 0) {
          return {
            status: 'ok',
            payload: { kind: 'image', blob, name: 'Pasted Image' },
          };
        }
      }
    }
    const anyImage = types.find((t) => t.toLowerCase().startsWith('image/'));
    if (anyImage) {
      const blob = await item.getType(anyImage);
      if (blob && blob.size > 0) {
        return {
          status: 'ok',
          payload: { kind: 'image', blob, name: 'Pasted Image' },
        };
      }
    }
  }

  return { status: 'empty' };
}

export interface PasteImageResult {
  width: number;
  height: number;
  mode: 'fitted-canvas' | 'floating-selection' | 'new-layer';
  layerName?: string;
}

/**
 * Paste a decoded image `Blob` into `CanvasEngine`:
 * - Default (`asNewLayer: false`): NEVER creates a new layer — sizes a fresh
 *   1-layer blank canvas to the image, or places a movable floating selection
 *   onto the current active layer.
 * - Explicit `asNewLayer: true` (`Cmd+Shift+V` / `Ctrl+Shift+V`): inserts the
 *   pasted image onto its own new layer in a single undoable step.
 */
export async function pasteImageBlobIntoEngine(
  engine: CanvasEngine,
  blob: Blob,
  options: {
    displayName?: string | null;
    hasDocumentName?: boolean;
    asNewLayer?: boolean;
    decodeImage?: (src: string, errorMessage: string) => Promise<{ naturalWidth: number; naturalHeight: number }>;
  } = {}
): Promise<PasteImageResult> {
  if (!options.asNewLayer) {
    const activeLayer = engine.getActiveLayer();
    if (!activeLayer || !activeLayer.visible || activeLayer.locked) {
      throw new Error('Select a visible, unlocked layer before pasting.');
    }
  }

  const objectUrl = URL.createObjectURL(blob);
  try {
    const decodeFn = options.decodeImage ?? decodeImageElement;
    const label = options.displayName || 'clipboard image';
    const img = await decodeFn(
      objectUrl,
      `Failed to decode "${label}". The image format may not be supported by this browser.`
    );

    const imgW = img.naturalWidth;
    const imgH = img.naturalHeight;
    if (!Number.isFinite(imgW) || !Number.isFinite(imgH) || imgW < 1 || imgH < 1) {
      throw new Error(`Invalid pasted image dimensions (${imgW}×${imgH}).`);
    }

    const selectTool = engine.getTool('select');
    if (selectTool instanceof SelectionTool) {
      selectTool.deselect(engine);
    }

    const expandCanvasIfNeeded = (): boolean => {
      const prevW = engine.width;
      const prevH = engine.height;
      const expanded = imgW > prevW || imgH > prevH;
      if (expanded) {
        const nextW = Math.max(prevW, imgW);
        const nextH = Math.max(prevH, imgH);
        engine.width = nextW;
        engine.height = nextH;
        for (let i = 0; i < engine.layers.length; i++) {
          const layer = engine.layers[i];
          layer.resize(nextW, nextH, true);
          if (i === 0) {
            layer.ctx.save();
            layer.ctx.fillStyle = '#FFFFFF';
            if (nextW > prevW) {
              layer.ctx.fillRect(prevW, 0, nextW - prevW, nextH);
            }
            if (nextH > prevH) {
              layer.ctx.fillRect(0, prevH, prevW, nextH - prevH);
            }
            layer.ctx.restore();
            layer.markDirty();
          }
        }
        engine.syncCanvasDimensions();
      }
      return expanded;
    };

    if (options.asNewLayer) {
      const expanded = expandCanvasIfNeeded();
      const layerName = makeUniquePastedLayerName(engine, options.displayName, 'Pasted Layer');
      const newLayer = new Layer(engine.width, engine.height, layerName);
      const pasteX = Math.max(0, Math.round((engine.width - imgW) / 2));
      const pasteY = Math.max(0, Math.round((engine.height - imgH) / 2));
      newLayer.ctx.drawImage(img as unknown as CanvasImageSource, pasteX, pasteY);
      newLayer.markDirty();

      const insertIdx = Math.min(engine.layers.length, engine.activeLayerIndex + 1);
      engine.layers.splice(insertIdx, 0, newLayer);
      engine.activeLayerIndex = insertIdx;

      if (expanded) {
        engine.fitToViewport();
      }
      engine.render();
      engine.commitHistory();

      if (imgW < engine.width || imgH < engine.height) {
        engine.setTool('select');
        const activeSelect = engine.getTool('select');
        if (activeSelect instanceof SelectionTool) {
          activeSelect.selectRegion(engine, {
            x: pasteX,
            y: pasteY,
            width: imgW,
            height: imgH,
          });
        }
      }

      return { width: imgW, height: imgH, mode: 'new-layer', layerName };
    }

    const isUntouchedBlankCanvas =
      !engine.history.canUndo() &&
      !options.hasDocumentName &&
      engine.layers.length === 1;

    if (isUntouchedBlankCanvas) {
      engine.width = imgW;
      engine.height = imgH;
      const baseLayer = engine.layers[0];
      baseLayer.resize(imgW, imgH, false);
      baseLayer.fill('#FFFFFF');
      baseLayer.ctx.drawImage(img as unknown as CanvasImageSource, 0, 0);
      baseLayer.markDirty();

      engine.activeLayerIndex = 0;
      engine.syncCanvasDimensions();
      engine.fitToViewport();
      engine.render();
      engine.commitHistory();

      return { width: imgW, height: imgH, mode: 'fitted-canvas' };
    }

    if (expandCanvasIfNeeded()) {
      engine.fitToViewport();
      engine.render();
      engine.commitHistory();
    }

    const floating = document.createElement('canvas');
    floating.width = imgW;
    floating.height = imgH;
    const fCtx = floating.getContext('2d');
    if (!fCtx) {
      throw new Error('Failed to create 2D context for pasted image.');
    }
    fCtx.drawImage(img as unknown as CanvasImageSource, 0, 0);

    const pasteX = Math.max(0, Math.round((engine.width - imgW) / 2));
    const pasteY = Math.max(0, Math.round((engine.height - imgH) / 2));

    engine.setTool('select');
    const activeSelect = engine.getTool('select');
    if (activeSelect instanceof SelectionTool) {
      activeSelect.pasteCanvas(engine, floating, pasteX, pasteY);
    }

    return { width: imgW, height: imgH, mode: 'floating-selection' };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function isTextEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as HTMLElement;
  return (
    (typeof HTMLInputElement !== 'undefined' && el instanceof HTMLInputElement) ||
    (typeof HTMLTextAreaElement !== 'undefined' && el instanceof HTMLTextAreaElement) ||
    Boolean(el.isContentEditable)
  );
}

function isModalBlocking(): boolean {
  if (typeof document === 'undefined') return false;
  if (document.querySelector('dialog[open]')) return true;
  const overlays = document.querySelectorAll('.modal-overlay');
  for (const overlay of overlays) {
    const el = overlay as HTMLElement;
    const computedDisplay =
      typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
        ? window.getComputedStyle(el).display
        : el.style.display;
    if (el.style.display !== 'none' && computedDisplay !== 'none') {
      return true;
    }
  }
  return false;
}

export interface ClipboardHandlerController {
  triggerPasteAction: (options?: { asNewLayer?: boolean }) => Promise<void>;
  dispose: () => void;
}

export function installClipboardAndDropHandlers(options: {
  engine: CanvasEngine;
  dropTarget?: HTMLElement | null;
  getDocumentName?: () => string | null;
  setDocumentName?: (name: string | null) => void;
  onDocumentReplaced?: () => void;
  onCanvasChanged?: () => void;
  decodeImage?: (src: string, errorMessage: string) => Promise<{ naturalWidth: number; naturalHeight: number }>;
}): ClipboardHandlerController {
  const { engine, dropTarget } = options;

  // ClipboardEvent does not expose .shiftKey; track Shift state across keydown/keyup/blur
  let isShiftHeld = false;
  let pendingShiftPasteAt = 0;

  const pasteInternalSelection = (asNewLayer = false): boolean => {
    const clip = SelectionTool.clipboardData;
    if (!clip) return false;

    if (asNewLayer) {
      const selectTool = engine.getTool('select');
      if (selectTool instanceof SelectionTool) {
        selectTool.deselect(engine);
      }
      const layerName = makeUniquePastedLayerName(engine, null, 'Pasted Layer');
      const newLayer = new Layer(engine.width, engine.height, layerName);
      const pasteX = Math.max(0, Math.min(20, engine.width - clip.width));
      const pasteY = Math.max(0, Math.min(20, engine.height - clip.height));
      newLayer.ctx.putImageData(clip, pasteX, pasteY);
      newLayer.markDirty();

      const insertIdx = Math.min(engine.layers.length, engine.activeLayerIndex + 1);
      engine.layers.splice(insertIdx, 0, newLayer);
      engine.activeLayerIndex = insertIdx;
      engine.render();
      engine.commitHistory();

      engine.setTool('select');
      const activeSelect = engine.getTool('select');
      if (activeSelect instanceof SelectionTool) {
        activeSelect.selectRegion(engine, {
          x: pasteX,
          y: pasteY,
          width: clip.width,
          height: clip.height,
        });
      }
      options.onCanvasChanged?.();
      NotificationManager.success(
        `Pasted selection as new layer "${layerName}" (${clip.width}×${clip.height})`
      );
      return true;
    }

    if (!(engine.activeTool instanceof SelectionTool)) {
      engine.setTool('select');
    }
    const selectTool = engine.getTool('select');
    if (selectTool instanceof SelectionTool) {
      selectTool.paste(engine);
      options.onCanvasChanged?.();
      return true;
    }
    return false;
  };

  const applyMediaPayload = async (
    payload: ClipboardMediaPayload,
    sourceLabel: 'Pasted' | 'Dropped',
    asNewLayer = false
  ): Promise<void> => {
    try {
      if (payload.kind === 'psd') {
        await importPsdFile(payload.blob, engine);
        options.setDocumentName?.(payload.name);
        options.onDocumentReplaced?.();
        options.onCanvasChanged?.();
        NotificationManager.success(
          `${sourceLabel} PSD "${payload.name}" (${engine.layers.length} layers)`
        );
        return;
      }

      const res = await pasteImageBlobIntoEngine(engine, payload.blob, {
        displayName: payload.name,
        hasDocumentName: Boolean(options.getDocumentName?.()),
        asNewLayer,
        decodeImage: options.decodeImage,
      });
      options.onCanvasChanged?.();
      NotificationManager.success(
        res.mode === 'new-layer'
          ? `${sourceLabel} as new layer "${res.layerName}" (${res.width}×${res.height})`
          : `${sourceLabel} image (${res.width}×${res.height})`
      );
    } catch (err: unknown) {
      NotificationManager.error(
        `${sourceLabel === 'Pasted' ? 'Paste' : 'Drop'} Failed`,
        err instanceof Error ? err.message : String(err)
      );
    }
  };

  const triggerPasteAction = async (
    opts: { asNewLayer?: boolean; fromMacCtrlV?: boolean } = {}
  ): Promise<void> => {
    const asNewLayer = Boolean(opts.asNewLayer);
    if (SelectionTool.internalClipboardActive && SelectionTool.clipboardData) {
      pasteInternalSelection(asNewLayer);
      return;
    }

    try {
      const readRes = await readClipboardImageViaAsyncApi();
      if (readRes.status === 'ok') {
        await applyMediaPayload(readRes.payload, 'Pasted', asNewLayer);
        return;
      }
      if (pasteInternalSelection(asNewLayer)) {
        return;
      }
      if (readRes.status === 'permission-denied') {
        const isMac =
          typeof navigator !== 'undefined' &&
          navigator.platform.toUpperCase().includes('MAC');
        const shortcut = asNewLayer
          ? isMac || opts.fromMacCtrlV
            ? '⇧⌘V'
            : 'Ctrl+Shift+V'
          : isMac || opts.fromMacCtrlV
          ? '⌘V'
          : 'Ctrl+V';
        NotificationManager.info(`Press ${shortcut} to paste images from the clipboard.`);
        return;
      }
      NotificationManager.info('No image found on the clipboard.');
    } catch (err: unknown) {
      if (pasteInternalSelection(asNewLayer)) return;
      NotificationManager.error(
        'Clipboard Paste Failed',
        err instanceof Error ? err.message : String(err)
      );
    }
  };

  const onPaste = (e: ClipboardEvent) => {
    const shiftFromKeydown =
      pendingShiftPasteAt > 0 && Date.now() - pendingShiftPasteAt < 600;
    const asNewLayer =
      Boolean((e as unknown as { shiftKey?: boolean }).shiftKey) ||
      isShiftHeld ||
      shiftFromKeydown;
    pendingShiftPasteAt = 0;

    if (isModalBlocking()) return;

    const dt = e.clipboardData;
    const inTextInput = isTextEditableTarget(e.target);
    const mediaPayload = extractClipboardPayload(dt);

    // Let normal plain-text pastes inside <input>/<textarea> proceed untouched
    if (inTextInput && (hasPlainTextClipboard(dt) || !mediaPayload)) {
      return;
    }

    // If the user copied/cut a marquee inside Paint Studio and hasn't left the window, paste marquee
    if (SelectionTool.internalClipboardActive && SelectionTool.clipboardData) {
      e.preventDefault();
      pasteInternalSelection(asNewLayer);
      return;
    }

    if (mediaPayload) {
      e.preventDefault();
      void applyMediaPayload(mediaPayload, 'Pasted', asNewLayer);
      return;
    }

    if (SelectionTool.clipboardData) {
      e.preventDefault();
      pasteInternalSelection(asNewLayer);
    }
  };

  // Track Shift modifier for native Cmd/Ctrl+Shift+V `paste` events, and support
  // physical Ctrl+V / Ctrl+Shift+V on macOS (where macOS doesn't fire native `paste`).
  const onKeyDown = (e: KeyboardEvent) => {
    isShiftHeld = Boolean(e.shiftKey || e.key === 'Shift');
    const key = (e.key || '').toLowerCase();

    if ((e.metaKey || e.ctrlKey) && !e.altKey && key === 'v') {
      pendingShiftPasteAt = e.shiftKey ? Date.now() : 0;
    }

    const isMac =
      typeof navigator !== 'undefined' &&
      navigator.platform.toUpperCase().includes('MAC');
    if (!isMac) return;
    if (e.ctrlKey && !e.metaKey && !e.altKey && key === 'v') {
      if (shouldIgnoreCanvasShortcut(e)) return;
      e.preventDefault();
      void triggerPasteAction({
        asNewLayer: Boolean(e.shiftKey),
        fromMacCtrlV: true,
      });
    }
  };

  const onKeyUp = (e: KeyboardEvent) => {
    if (e.key === 'Shift' || !e.shiftKey) {
      isShiftHeld = false;
    }
  };

  const onBlur = () => {
    // User left Paint Studio (e.g. to copy a screenshot or image elsewhere)
    isShiftHeld = false;
    pendingShiftPasteAt = 0;
    SelectionTool.internalClipboardActive = false;
  };

  const onDragOver = (e: DragEvent) => {
    if (!e.dataTransfer) return;
    const types = Array.from(e.dataTransfer.types || []);
    if (types.includes('Files')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  };

  const onDrop = (e: DragEvent) => {
    if (isModalBlocking()) return;
    const payload = extractClipboardPayload(e.dataTransfer);
    if (!payload) return;
    e.preventDefault();
    void applyMediaPayload(payload, 'Dropped', false);
  };

  window.addEventListener('paste', onPaste);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  dropTarget?.addEventListener('dragover', onDragOver);
  dropTarget?.addEventListener('drop', onDrop);

  return {
    triggerPasteAction: (opts) => triggerPasteAction({ asNewLayer: opts?.asNewLayer }),
    dispose: () => {
      window.removeEventListener('paste', onPaste);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      dropTarget?.removeEventListener('dragover', onDragOver);
      dropTarget?.removeEventListener('drop', onDrop);
    },
  };
}
