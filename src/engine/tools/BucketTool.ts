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

import { BaseTool, type Point } from './BaseTool.ts';
import type { CanvasEngine } from '../CanvasEngine.ts';

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

/**
 * Compute the 8-bit visited mask (1 = filled, 0 = untouched) of all pixels
 * connected to `(startX, startY)` matching its color within `tolerance`.
 */
export function computeFloodFillMask(
  sampleData: Uint8ClampedArray,
  width: number,
  height: number,
  startX: number,
  startY: number,
  tolerance = 32
): { visited: Uint8Array; filledPixels: number } | null {
  if (width <= 0 || height <= 0) return null;

  const px = Math.floor(startX);
  const py = Math.floor(startY);
  if (px < 0 || px >= width || py < 0 || py >= height) return null;

  const startPos = py * width + px;
  const startIdx = startPos * 4;
  const startR = sampleData[startIdx];
  const startG = sampleData[startIdx + 1];
  const startB = sampleData[startIdx + 2];
  const startA = sampleData[startIdx + 3];

  const tol = Math.max(0, Math.min(255, Number.isFinite(tolerance) ? tolerance : 0));

  const matchesTarget = (idx: number): boolean => {
    const pa = sampleData[idx + 3];
    if (startA === 0) {
      return pa === 0 || (tol > 0 && pa <= tol);
    }
    if (tol === 0) {
      return (
        sampleData[idx] === startR &&
        sampleData[idx + 1] === startG &&
        sampleData[idx + 2] === startB &&
        pa === startA
      );
    }
    return (
      Math.abs(sampleData[idx] - startR) <= tol &&
      Math.abs(sampleData[idx + 1] - startG) <= tol &&
      Math.abs(sampleData[idx + 2] - startB) <= tol &&
      Math.abs(pa - startA) <= tol
    );
  };

  const visited = new Uint8Array(width * height);
  const stack: number[] = [px, py];
  let filledPixels = 0;
  const maxPixels = width * height;

  while (stack.length > 0) {
    const cy = stack.pop()!;
    const cx = stack.pop()!;

    const curStartPos = cy * width + cx;
    if (visited[curStartPos]) continue;
    if (!matchesTarget(curStartPos * 4)) continue;

    let leftX = cx;
    let pos = curStartPos;
    while (leftX > 0) {
      const nextPos = pos - 1;
      if (visited[nextPos] || !matchesTarget(nextPos * 4)) break;
      leftX--;
      pos = nextPos;
    }

    let rightX = cx;
    pos = curStartPos;
    while (rightX < width - 1) {
      const nextPos = pos + 1;
      if (visited[nextPos] || !matchesTarget(nextPos * 4)) break;
      rightX++;
      pos = nextPos;
    }

    let checkAbove = true;
    let checkBelow = true;

    for (let i = leftX; i <= rightX; i++) {
      const curPos = cy * width + i;
      if (visited[curPos]) continue;
      visited[curPos] = 1;
      filledPixels++;

      if (cy > 0) {
        const upPos = (cy - 1) * width + i;
        if (!visited[upPos] && matchesTarget(upPos * 4)) {
          if (checkAbove) {
            stack.push(i, cy - 1);
            checkAbove = false;
          }
        } else {
          checkAbove = true;
        }
      }

      if (cy < height - 1) {
        const downPos = (cy + 1) * width + i;
        if (!visited[downPos] && matchesTarget(downPos * 4)) {
          if (checkBelow) {
            stack.push(i, cy + 1);
            checkBelow = false;
          }
        } else {
          checkBelow = true;
        }
      }
    }

    if (filledPixels >= maxPixels) break;
  }

  return { visited, filledPixels };
}

export function applyFloodFillMaskToBuffer(
  targetData: Uint8ClampedArray,
  visited: Uint8Array,
  fillColor: RgbaColor
): boolean {
  const { r, g, b, a } = fillColor;
  if (a <= 0) return false;

  let modified = false;
  const total = visited.length;

  if (a >= 255) {
    for (let pos = 0; pos < total; pos++) {
      if (!visited[pos]) continue;
      const idx = pos * 4;
      if (
        targetData[idx] !== r ||
        targetData[idx + 1] !== g ||
        targetData[idx + 2] !== b ||
        targetData[idx + 3] !== 255
      ) {
        targetData[idx] = r;
        targetData[idx + 1] = g;
        targetData[idx + 2] = b;
        targetData[idx + 3] = 255;
        modified = true;
      }
    }
    return modified;
  }

  // Porter-Duff source-over blend when filling with < 100% tool opacity
  const srcA = a / 255;
  const invSrcA = 1 - srcA;
  for (let pos = 0; pos < total; pos++) {
    if (!visited[pos]) continue;
    const idx = pos * 4;
    const dstA = targetData[idx + 3] / 255;
    const outA = srcA + dstA * invSrcA;
    if (outA <= 0) continue;

    const outR = Math.round((r * srcA + targetData[idx] * dstA * invSrcA) / outA);
    const outG = Math.round((g * srcA + targetData[idx + 1] * dstA * invSrcA) / outA);
    const outB = Math.round((b * srcA + targetData[idx + 2] * dstA * invSrcA) / outA);
    const outAlpha = Math.round(outA * 255);

    if (
      targetData[idx] !== outR ||
      targetData[idx + 1] !== outG ||
      targetData[idx + 2] !== outB ||
      targetData[idx + 3] !== outAlpha
    ) {
      targetData[idx] = outR;
      targetData[idx + 1] = outG;
      targetData[idx + 2] = outB;
      targetData[idx + 3] = outAlpha;
      modified = true;
    }
  }
  return modified;
}

export function runScanlineFloodFill(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  startX: number,
  startY: number,
  fillColor: RgbaColor,
  tolerance = 32
): boolean {
  if (width <= 0 || height <= 0) return false;
  const px = Math.floor(startX);
  const py = Math.floor(startY);
  if (px < 0 || px >= width || py < 0 || py >= height) return false;

  const { r, g, b, a } = fillColor;
  const startIdx = (py * width + px) * 4;
  if (data[startIdx + 3] === 0 && a === 0) {
    return false;
  }
  if (
    data[startIdx] === r &&
    data[startIdx + 1] === g &&
    data[startIdx + 2] === b &&
    data[startIdx + 3] === a
  ) {
    return false;
  }

  const mask = computeFloodFillMask(data, width, height, px, py, tolerance);
  if (!mask || mask.filledPixels === 0) return false;

  for (let pos = 0; pos < mask.visited.length; pos++) {
    if (!mask.visited[pos]) continue;
    const idx = pos * 4;
    data[idx] = r;
    data[idx + 1] = g;
    data[idx + 2] = b;
    data[idx + 3] = a;
  }
  return true;
}

export class BucketTool extends BaseTool {
  public tolerance = 25;
  public isFilling = false;

  constructor() {
    super('bucket', 'Paint Bucket', 'crosshair');
  }

  onPointerDown(engine: CanvasEngine, pt: Point): void {
    if (this.isFilling) {
      console.warn('[BucketTool] Bucket fill in progress, ignoring extra click.');
      return;
    }

    const layer = this.getWritableActiveLayer(engine);
    if (!layer) return;

    const x = Math.floor(pt.x);
    const y = Math.floor(pt.y);

    if (x < 0 || x >= layer.canvas.width || y < 0 || y >= layer.canvas.height) {
      return;
    }

    this.isFilling = true;
    let prevCursor = this.cursor;

    try {
      prevCursor = engine.overlayCanvas.style.cursor;
      engine.overlayCanvas.style.cursor = 'wait';

      const fillColor = BucketTool.parseColor(engine.primaryColor, engine.brushOpacity);
      if (fillColor.a <= 0) return;

      const targetImgData = layer.getImageData();

      // Sample visible composite across layers when multiple layers are visible (e.g. after AI Refine)
      // so visible boundaries on other layers are always respected, while painting onto the active layer.
      const visibleCount = Array.isArray(engine.layers)
        ? engine.layers.filter((l) => l.visible).length
        : 1;
      let sampleData = targetImgData.data;
      if (visibleCount > 1 && typeof engine.getCompositeCanvas === 'function') {
        const comp = engine.getCompositeCanvas();
        const compCtx = comp.getContext('2d');
        if (compCtx) {
          sampleData = compCtx.getImageData(0, 0, engine.width, engine.height).data;
        }
      }

      const startIdx = (y * targetImgData.width + x) * 4;
      if (
        fillColor.a === 255 &&
        sampleData[startIdx] === fillColor.r &&
        sampleData[startIdx + 1] === fillColor.g &&
        sampleData[startIdx + 2] === fillColor.b &&
        sampleData[startIdx + 3] === 255 &&
        targetImgData.data[startIdx] === fillColor.r &&
        targetImgData.data[startIdx + 1] === fillColor.g &&
        targetImgData.data[startIdx + 2] === fillColor.b &&
        targetImgData.data[startIdx + 3] === 255
      ) {
        return;
      }

      const mask = computeFloodFillMask(
        sampleData,
        targetImgData.width,
        targetImgData.height,
        x,
        y,
        this.tolerance
      );
      if (!mask || mask.filledPixels === 0) return;

      const changed = applyFloodFillMaskToBuffer(targetImgData.data, mask.visited, fillColor);
      if (changed) {
        layer.putImageData(targetImgData);
        engine.render();
        engine.commitHistory();
      }
    } finally {
      this.isFilling = false;
      engine.overlayCanvas.style.cursor = prevCursor || this.cursor;
    }
  }

  onPointerMove(): void {}
  onPointerUp(): void {}

  public static parseColor(color: string, opacity = 1): { r: number; g: number; b: number; a: number } {
    if (typeof color !== 'string' || !color.trim()) {
      throw new Error(`Invalid color string: "${String(color)}"`);
    }
    if (typeof opacity !== 'number' || Number.isNaN(opacity)) {
      throw new Error(`Invalid opacity value: ${String(opacity)}`);
    }

    const clampedOpacity = Math.min(1, Math.max(0, opacity));
    const str = color.trim();

    const hex3Match = /^#([0-9a-fA-F]{3})$/.exec(str);
    if (hex3Match) {
      const hex = hex3Match[1];
      return {
        r: parseInt(hex[0] + hex[0], 16),
        g: parseInt(hex[1] + hex[1], 16),
        b: parseInt(hex[2] + hex[2], 16),
        a: Math.round(255 * clampedOpacity),
      };
    }

    const hex6Match = /^#([0-9a-fA-F]{6})$/.exec(str);
    if (hex6Match) {
      const hex = hex6Match[1];
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
        a: Math.round(255 * clampedOpacity),
      };
    }

    throw new Error(`Unsupported or invalid color format: "${color}"`);
  }
}
