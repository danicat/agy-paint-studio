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

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transpileTsToDataUrl } from './helpers/ts-loader.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MINIMAL_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2Z0AAAAASUVORK5CYII=';

function createMockCanvas(width = 800, height = 600) {
  let w = width;
  let h = height;
  const draws = [];
  const ctx = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    lineWidth: 1,
    lineDashOffset: 0,
    save() {},
    restore() {},
    setLineDash() {},
    strokeRect() {},
    fillRect() {},
    clearRect() {},
    drawImage(src, ...rest) {
      draws.push({ src, args: rest });
    },
    getImageData(_x, _y, sw, sh) {
      return { width: sw, height: sh, data: new Uint8ClampedArray(sw * sh * 4) };
    },
    putImageData() {},
  };

  return {
    tagName: 'CANVAS',
    className: '',
    style: { transform: '', transformOrigin: '', cursor: '' },
    get width() {
      return w;
    },
    set width(val) {
      w = val;
    },
    get height() {
      return h;
    },
    set height(val) {
      h = val;
    },
    getContext() {
      return ctx;
    },
    toBlob(cb, mime = 'image/png') {
      cb(new Blob([Buffer.from(MINIMAL_PNG_B64, 'base64')], { type: mime }));
    },
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: w, height: h }),
    _draws: draws,
  };
}

function createMockEnv() {
  const windowListeners = new Map();
  const dropListeners = new Map();

  class FakeInput {}
  class FakeTextArea {}
  class FakeSelect {}
  class FakeDialog {}

  const makeEl = (tag) => {
    const upper = tag.toUpperCase();
    if (upper === 'CANVAS') return createMockCanvas(100, 100);
    const children = [];
    const el = upper === 'INPUT'
      ? new FakeInput()
      : upper === 'TEXTAREA'
      ? new FakeTextArea()
      : { tagName: upper };
    Object.assign(el, {
      tagName: upper,
      id: '',
      className: '',
      style: { cssText: '', display: '', position: '', cursor: '' },
      children,
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      setAttribute() {},
      getAttribute: () => null,
      appendChild(c) {
        children.push(c);
        return c;
      },
      remove() {},
      addEventListener(type, fn) {
        if (!dropListeners.has(type)) dropListeners.set(type, []);
        dropListeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const arr = dropListeners.get(type) || [];
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 900, height: 700 }),
    });
    return el;
  };

  const body = makeEl('body');
  const document = {
    body,
    documentElement: makeEl('html'),
    createElement: makeEl,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
  };

  const window = {
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = windowListeners.get(type) || [];
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatch(type, event) {
      for (const fn of windowListeners.get(type) || []) {
        fn(event);
      }
    },
    getComputedStyle: () => ({ display: 'flex' }),
  };

  return {
    window,
    document,
    dropListeners,
    FakeInput,
    FakeTextArea,
    FakeSelect,
    FakeDialog,
    makeEl,
  };
}

describe('Clipboard Image / PSD Paste & Canvas Drag-and-Drop', () => {
  let CanvasEngine;
  let SelectionTool;
  let extractClipboardPayload;
  let hasPlainTextClipboard;
  let pasteImageBlobIntoEngine;
  let installClipboardAndDropHandlers;
  let originalGlobals;

  before(async () => {
    originalGlobals = {
      window: globalThis.window,
      document: globalThis.document,
      navigator: globalThis.navigator,
      HTMLInputElement: globalThis.HTMLInputElement,
      HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
      HTMLSelectElement: globalThis.HTMLSelectElement,
      HTMLDialogElement: globalThis.HTMLDialogElement,
      ResizeObserver: globalThis.ResizeObserver,
      requestAnimationFrame: globalThis.requestAnimationFrame,
      cancelAnimationFrame: globalThis.cancelAnimationFrame,
    };

    const env = createMockEnv();
    globalThis.window = env.window;
    globalThis.document = env.document;
    globalThis.HTMLInputElement = env.FakeInput;
    globalThis.HTMLTextAreaElement = env.FakeTextArea;
    globalThis.HTMLSelectElement = env.FakeSelect;
    globalThis.HTMLDialogElement = env.FakeDialog;
    globalThis.ResizeObserver = undefined;
    globalThis.requestAnimationFrame = () => 1;
    globalThis.cancelAnimationFrame = () => {};
    Object.defineProperty(globalThis, 'navigator', {
      value: { platform: 'MacIntel', clipboard: undefined },
      configurable: true,
    });

    const engineMod = await import(
      transpileTsToDataUrl(path.resolve(__dirname, '../src/engine/CanvasEngine.ts'))
    );
    const selectMod = await import(
      transpileTsToDataUrl(path.resolve(__dirname, '../src/engine/tools/SelectionTool.ts'))
    );
    const clipMod = await import(
      transpileTsToDataUrl(path.resolve(__dirname, '../src/utils/clipboard.ts'))
    );

    CanvasEngine = engineMod.CanvasEngine;
    SelectionTool = selectMod.SelectionTool;
    extractClipboardPayload = clipMod.extractClipboardPayload;
    hasPlainTextClipboard = clipMod.hasPlainTextClipboard;
    pasteImageBlobIntoEngine = clipMod.pasteImageBlobIntoEngine;
    installClipboardAndDropHandlers = clipMod.installClipboardAndDropHandlers;
  });

  after(() => {
    globalThis.window = originalGlobals.window;
    globalThis.document = originalGlobals.document;
    globalThis.HTMLInputElement = originalGlobals.HTMLInputElement;
    globalThis.HTMLTextAreaElement = originalGlobals.HTMLTextAreaElement;
    globalThis.HTMLSelectElement = originalGlobals.HTMLSelectElement;
    globalThis.HTMLDialogElement = originalGlobals.HTMLDialogElement;
    globalThis.ResizeObserver = originalGlobals.ResizeObserver;
    globalThis.requestAnimationFrame = originalGlobals.requestAnimationFrame;
    globalThis.cancelAnimationFrame = originalGlobals.cancelAnimationFrame;
    if (originalGlobals.navigator !== undefined) {
      Object.defineProperty(globalThis, 'navigator', {
        value: originalGlobals.navigator,
        configurable: true,
      });
    }
  });

  test('extractClipboardPayload prefers PNG over TIFF, supports PSD, extension fallback, and data:image HTML', () => {
    const pngBytes = Buffer.from(MINIMAL_PNG_B64, 'base64');
    const tiffFile = new File([pngBytes], 'clip.tiff', { type: 'image/tiff' });
    const pngFile = new File([pngBytes], 'clip.png', { type: 'image/png' });

    const dtBoth = {
      items: [
        { kind: 'file', type: 'image/tiff', getAsFile: () => tiffFile },
        { kind: 'file', type: 'image/png', getAsFile: () => pngFile },
      ],
      files: [tiffFile, pngFile],
      getData: () => '',
    };
    const picked = extractClipboardPayload(dtBoth);
    assert.equal(picked?.kind, 'image');
    assert.equal(picked?.blob.type, 'image/png');

    // Extension fallback when File.type is empty
    const untypedWebp = new File([pngBytes], 'sprite-sheet.webp', { type: '' });
    const extPicked = extractClipboardPayload({
      items: [],
      files: [untypedWebp],
      getData: () => '',
    });
    assert.equal(extPicked?.kind, 'image');
    assert.equal(extPicked?.blob.type, 'image/webp');
    assert.equal(extPicked?.name, 'sprite-sheet.webp');

    // PSD detection
    const psdFile = new File([Buffer.from('8BPS')], 'mockup.psd', { type: '' });
    const psdPicked = extractClipboardPayload({
      items: [],
      files: [psdFile],
      getData: () => '',
    });
    assert.equal(psdPicked?.kind, 'psd');
    assert.equal(psdPicked?.name, 'mockup.psd');

    // HTML data:image fallback (zero external network fetches)
    const htmlPicked = extractClipboardPayload({
      items: [],
      files: [],
      getData: (t) =>
        t === 'text/html'
          ? `<div><img src="data:image/png;base64,${MINIMAL_PNG_B64}" /></div>`
          : '',
    });
    assert.equal(htmlPicked?.kind, 'image');
    assert.equal(htmlPicked?.blob.type, 'image/png');

    assert.equal(
      hasPlainTextClipboard({ getData: (t) => (t === 'text/plain' ? 'Hello world' : '') }),
      true
    );
    assert.equal(
      hasPlainTextClipboard({
        getData: (t) => (t === 'text/plain' ? `data:image/png;base64,${MINIMAL_PNG_B64}` : ''),
      }),
      false
    );
  });

  test('default canvas starts with 1 layer; paste never creates layers while addLayerWithImage (AI Refine) does', async () => {
    const env = createMockEnv();
    globalThis.window = env.window;
    globalThis.document = env.document;

    const container = env.makeEl('main');
    const engine = new CanvasEngine(container, 800, 600);
    assert.equal(engine.layers.length, 1, 'default document must start with 1 single layer');
    assert.equal(engine.activeLayerIndex, 0);
    assert.equal(engine.history.canUndo(), false);

    const pngBlob = new Blob([Buffer.from(MINIMAL_PNG_B64, 'base64')], { type: 'image/png' });

    // 1. Paste 1280x720 screenshot onto untouched blank 800x600 canvas -> still 1 layer!
    const first = await pasteImageBlobIntoEngine(engine, pngBlob, {
      displayName: 'image.png',
      hasDocumentName: false,
      decodeImage: async () => ({ naturalWidth: 1280, naturalHeight: 720 }),
    });
    assert.equal(first.mode, 'fitted-canvas');
    assert.equal(engine.width, 1280);
    assert.equal(engine.height, 720);
    assert.equal(engine.layers.length, 1, 'paste on blank canvas must NOT create a second layer');
    assert.equal(engine.history.canUndo(), true, 'paste onto blank canvas must be undoable');

    // Undo reverts cleanly back to 800x600 blank 1-layer canvas
    engine.undo();
    assert.equal(engine.width, 800);
    assert.equal(engine.height, 600);
    assert.equal(engine.layers.length, 1);
    engine.redo();
    assert.equal(engine.width, 1280);
    assert.equal(engine.height, 720);

    // 2. Paste smaller 300x200 sticker onto edited canvas -> floating selection on SAME layer (still 1 layer!)
    const second = await pasteImageBlobIntoEngine(engine, pngBlob, {
      displayName: 'badge.png',
      hasDocumentName: false,
      decodeImage: async () => ({ naturalWidth: 300, naturalHeight: 200 }),
    });
    assert.equal(second.mode, 'floating-selection');
    assert.equal(engine.layers.length, 1, 'paste on edited canvas must NOT create a new layer');
    assert.equal(engine.activeTool.id, 'select');
    assert.deepEqual(engine.getActiveSelection(), {
      x: 490,
      y: 260,
      width: 300,
      height: 200,
    });

    // Switching to another tool (e.g. Bucket or Brush) commits the floating selection onto Layer 1
    engine.setTool('bucket');
    assert.equal(engine.layers.length, 1, 'committing pasted image keeps layer count at 1');
    assert.equal(engine.getActiveSelection(), null);

    // 3. AI Refine (addLayerWithImage) is the explicit exception that DOES create a new layer atomically
    const fakeRefinedImg = { width: 1280, height: 720 };
    engine.addLayerWithImage('AI: Beautify', fakeRefinedImg, { atTop: true, stretchToCanvas: true });
    assert.equal(engine.layers.length, 2, 'AI Refine must add a new layer at the top');
    assert.equal(engine.layers[1].name, 'AI: Beautify');
    // Single Undo removes the entire AI layer (never leaves an empty ghost layer behind)
    engine.undo();
    assert.equal(engine.layers.length, 1, 'single Undo must remove AI layer completely');
  });

  test('installClipboardAndDropHandlers handles paste events, SelectionTool active state, input safety, macOS Ctrl+V, and file drop', async () => {
    const env = createMockEnv();
    globalThis.window = env.window;
    globalThis.document = env.document;
    globalThis.HTMLInputElement = env.FakeInput;
    globalThis.HTMLTextAreaElement = env.FakeTextArea;

    SelectionTool.clipboardData = null;
    SelectionTool.internalClipboardActive = false;

    const container = env.makeEl('main');
    const dropZone = env.makeEl('div');
    const engine = new CanvasEngine(container, 800, 600);
    // Activate SelectionTool explicitly — previously this swallowed Cmd/Ctrl+V!
    engine.setTool('select');

    let canvasChanges = 0;
    const ctrl = installClipboardAndDropHandlers({
      engine,
      dropTarget: dropZone,
      getDocumentName: () => null,
      onCanvasChanged: () => {
        canvasChanges++;
      },
      decodeImage: async () => ({ naturalWidth: 640, naturalHeight: 480 }),
    });

    const pngBytes = Buffer.from(MINIMAL_PNG_B64, 'base64');
    const pngFile = new File([pngBytes], 'screenshot.png', { type: 'image/png' });

    // 1. Plain-text paste inside <input> must NOT be hijacked
    const textInput = env.makeEl('input');
    let textPrevented = false;
    env.window.dispatch('paste', {
      target: textInput,
      clipboardData: {
        items: [],
        files: [],
        getData: (t) => (t === 'text/plain' ? 'keep typing' : ''),
      },
      preventDefault() {
        textPrevented = true;
      },
    });
    assert.equal(textPrevented, false);
    assert.equal(engine.width, 800);

    // 2. Image-only paste (screenshot, no text/plain) even when focus is in <textarea> pastes onto canvas!
    const dockTextarea = env.makeEl('textarea');
    let imgPrevented = false;
    env.window.dispatch('paste', {
      target: dockTextarea,
      clipboardData: {
        items: [{ kind: 'file', type: 'image/png', getAsFile: () => pngFile }],
        files: [pngFile],
        getData: () => '',
      },
      preventDefault() {
        imgPrevented = true;
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(imgPrevented, true);
    assert.equal(engine.width, 640);
    assert.equal(engine.height, 480);
    assert.equal(canvasChanges, 1);

    // 3. Physical Ctrl+V on macOS reads via navigator.clipboard.read()
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        platform: 'MacIntel',
        clipboard: {
          read: async () => [
            {
              types: ['image/png'],
              getType: async () => new Blob([pngBytes], { type: 'image/png' }),
            },
          ],
        },
      },
      configurable: true,
    });

    let ctrlVPrevented = false;
    env.window.dispatch('keydown', {
      target: env.document.body,
      key: 'v',
      ctrlKey: true,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      preventDefault() {
        ctrlVPrevented = true;
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(ctrlVPrevented, true);
    assert.equal(engine.layers.length, 1, 'Ctrl+V on macOS pastes onto active layer without creating layers');
    assert.equal(canvasChanges, 2);

    // 4. Drag-and-drop image onto dropTarget
    let dropPrevented = false;
    for (const fn of env.dropListeners.get('drop') || []) {
      fn({
        dataTransfer: {
          items: [{ kind: 'file', type: 'image/png', getAsFile: () => pngFile }],
          files: [pngFile],
          getData: () => '',
        },
        preventDefault() {
          dropPrevented = true;
        },
      });
    }
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(dropPrevented, true);
    assert.equal(engine.layers.length, 1, 'dropping an image file pastes onto active layer without creating layers');

    // 5. Cmd+Shift+V (keydown Shift + native paste event) pastes onto a NEW layer!
    env.window.dispatch('keydown', {
      target: env.document.body,
      key: 'v',
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: true,
      preventDefault() {},
    });
    let shiftPastePrevented = false;
    env.window.dispatch('paste', {
      target: env.document.body,
      clipboardData: {
        items: [{ kind: 'file', type: 'image/png', getAsFile: () => pngFile }],
        files: [pngFile],
        getData: () => '',
      },
      preventDefault() {
        shiftPastePrevented = true;
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(shiftPastePrevented, true);
    assert.equal(engine.layers.length, 2, 'Cmd+Shift+V must paste onto a new layer');
    assert.equal(engine.layers[1].name, 'screenshot');

    // 6. Physical Ctrl+Shift+V on macOS ALSO pastes onto a new layer!
    let ctrlShiftVPrevented = false;
    env.window.dispatch('keydown', {
      target: env.document.body,
      key: 'v',
      ctrlKey: true,
      metaKey: false,
      altKey: false,
      shiftKey: true,
      preventDefault() {
        ctrlShiftVPrevented = true;
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(ctrlShiftVPrevented, true);
    assert.equal(engine.layers.length, 3, 'Ctrl+Shift+V on macOS must paste onto a new layer');
    assert.equal(engine.layers[2].name, 'Pasted Layer');

    ctrl.dispose();
  });
});
