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
import { serializePsd } from './psd.ts';

export const PLAIN_TEXT_ENVELOPE_FORBIDDEN_RE = /^###|\*\*|```|`/m;

export interface FormatArtworkEnvelopeOptions {
  filePath: string;
  resourceUri?: string;
  comment?: string;
  width?: number;
  height?: number;
  isSelection?: boolean;
}

export function formatToMimeType(format: 'psd' | 'png' | 'jpg' | 'webp'): string {
  switch (format) {
    case 'psd':
      return 'image/vnd.adobe.photoshop';
    case 'jpg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'png':
    default:
      return 'image/png';
  }
}

export function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType = 'image/png',
  quality = 0.95
): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error(`Failed to encode canvas as ${mimeType}.`));
          return;
        }
        resolve(blob);
      },
      mimeType,
      quality
    );
  });
}

export function getSelectionCompositeCanvas(
  engine: CanvasEngine,
  rect: SelectionRect
): { canvas: HTMLCanvasElement; width: number; height: number } {
  const sx = Math.max(0, Math.min(engine.width - 1, Math.round(rect.x)));
  const sy = Math.max(0, Math.min(engine.height - 1, Math.round(rect.y)));
  const sw = Math.max(1, Math.min(engine.width - sx, Math.round(rect.width)));
  const sh = Math.max(1, Math.min(engine.height - sy, Math.round(rect.height)));

  const comp = engine.getCompositeCanvas();
  const cropped = document.createElement('canvas');
  cropped.width = sw;
  cropped.height = sh;
  const ctx = cropped.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to create 2D context for cropped selection.');
  }
  ctx.drawImage(comp, sx, sy, sw, sh, 0, 0, sw, sh);
  return { canvas: cropped, width: sw, height: sh };
}

export async function encodeArtworkBytes(
  engine: CanvasEngine,
  format: 'psd' | 'png' | 'jpg' | 'webp'
): Promise<{ blob: Blob; mimeType: string }> {
  const mimeType = formatToMimeType(format);
  if (format === 'psd') {
    const buffer = serializePsd(engine);
    return {
      blob: new Blob([buffer], { type: mimeType }),
      mimeType,
    };
  }
  const comp = engine.getCompositeCanvas();
  const blob = await canvasToBlob(comp, mimeType, 0.95);
  return { blob, mimeType };
}

export function decodeImageElement(
  src: string,
  errorMessage: string
): Promise<HTMLImageElement> {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(errorMessage));
    image.src = src;
  });
}

export async function loadBlobOrFileIntoEngine(
  engine: CanvasEngine,
  source: Blob,
  displayName: string,
  options: { asNewLayer?: boolean; fitToViewport?: boolean } = {}
): Promise<{ width: number; height: number }> {
  const objectUrl = URL.createObjectURL(source);
  try {
    const img = await decodeImageElement(
      objectUrl,
      `Failed to decode image "${displayName}". The file may be corrupted or in an unsupported format.`
    );

    if (options.asNewLayer) {
      const layer = engine.addLayer(displayName);
      layer.ctx.drawImage(img, 0, 0);
      engine.render();
      engine.commitHistory();
    } else {
      engine.resizeDocument(img.naturalWidth, img.naturalHeight);
      engine.initDefaultDocument();
      const active = engine.getActiveLayer();
      if (active) {
        active.ctx.drawImage(img, 0, 0);
        engine.render();
        engine.commitHistory();
      }
      if (options.fitToViewport) {
        engine.fitToViewport();
      }
    }

    return { width: img.naturalWidth, height: img.naturalHeight };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function makeStagedCanvasFilename(activeDocumentName?: string | null, now = new Date()): string {
  const rawBase = activeDocumentName
    ? activeDocumentName.replace(/\.(psd|png|jpe?g|webp|svg|gif)$/i, '').trim()
    : '';
  const safeBase = rawBase.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  if (safeBase) {
    return `${safeBase}.png`;
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `sketch-${stamp}.png`;
}

export function assertPlainTextEnvelope(envelope: string): void {
  if (PLAIN_TEXT_ENVELOPE_FORBIDDEN_RE.test(envelope)) {
    throw new Error(
      `Agent wire envelope contains disallowed raw Markdown syntax: ${envelope}`
    );
  }
}

/**
 * Emit the canonical plain-text Antigravity Studio UI agent wire envelope:
 *
 *   [Paint Studio · Canvas PNG]
 *   <User note verbatim, omitted if empty>
 *
 *   File: <absStagedPath>
 *   Resource: paint-studio://staged/<id>
 *   Target: <W>x<H> PNG (flattened visible layers)
 */
export function formatAgentArtworkMessage(
  filenameOrOptions: string | FormatArtworkEnvelopeOptions,
  artifactPath?: string,
  comment?: string,
  resourceUri?: string,
  dims?: { width?: number; height?: number; isSelection?: boolean }
): string {
  const opts: FormatArtworkEnvelopeOptions =
    typeof filenameOrOptions === 'string'
      ? {
          filePath: artifactPath || '',
          comment,
          resourceUri,
          width: dims?.width,
          height: dims?.height,
          isSelection: dims?.isSelection,
        }
      : filenameOrOptions;

  const contextKind = opts.isSelection ? 'Selection PNG' : 'Canvas PNG';
  const headerLines = [`[Paint Studio · ${contextKind}]`];
  const trimmedNote = opts.comment?.trim();
  if (trimmedNote) {
    headerLines.push(trimmedNote);
  }

  const refLines = [`File: ${opts.filePath}`];
  const trimmedUri = opts.resourceUri?.trim();
  if (trimmedUri) {
    refLines.push(`Resource: ${trimmedUri}`);
  }
  if (
    typeof opts.width === 'number' &&
    typeof opts.height === 'number' &&
    Number.isFinite(opts.width) &&
    Number.isFinite(opts.height) &&
    opts.width > 0 &&
    opts.height > 0
  ) {
    const scopeLabel = opts.isSelection ? 'cropped marquee' : 'flattened visible layers';
    refLines.push(`Target: ${Math.round(opts.width)}x${Math.round(opts.height)} PNG (${scopeLabel})`);
  }

  return `${headerLines.join('\n')}\n\n${refLines.join('\n')}`;
}
