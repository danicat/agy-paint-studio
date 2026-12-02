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

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transpileTsToDataUrl } from './helpers/ts-loader.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('MCP App Bridge Utilities: RPC Queue, Chunked Base64, Downloads & Modalities', () => {
  let apiMod;

  before(async () => {
    apiMod = await import(
      transpileTsToDataUrl(path.resolve(__dirname, '../src/utils/api.ts'))
    );
  });

  test('createRpcConcurrencyQueue enforces 3-slot cap, rejects queued aborts immediately, and holds in-flight slots until settlement', async () => {
    const queue = apiMod.createRpcConcurrencyQueue(3);
    const deferreds = [];
    const makeDeferred = () => {
      let resolve;
      let reject;
      const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      });
      const d = { promise, resolve, reject };
      deferreds.push(d);
      return d;
    };

    const started = [];
    const p1 = queue.enqueue(() => {
      started.push(1);
      return makeDeferred().promise;
    });
    const inFlightAbort = new AbortController();
    const p2 = queue.enqueue(
      () => {
        started.push(2);
        return makeDeferred().promise;
      },
      inFlightAbort.signal
    );
    const p3 = queue.enqueue(() => {
      started.push(3);
      return makeDeferred().promise;
    });

    // Queued item that will be aborted while waiting
    const queuedAbort = new AbortController();
    const pAbortedQueued = queue.enqueue(
      () => {
        started.push(99);
        return Promise.resolve('never');
      },
      queuedAbort.signal
    );

    const p4 = queue.enqueue(() => {
      started.push(4);
      return Promise.resolve('four');
    });

    assert.deepEqual(started, [1, 2, 3]);
    assert.equal(queue.inFlight, 3);
    assert.equal(queue.queued, 2);

    // Abort queued task while waiting -> rejects immediately and never starts
    queuedAbort.abort();
    await assert.rejects(pAbortedQueued, { name: 'AbortError' });
    assert.equal(queue.queued, 1);

    // Pre-aborted signal rejects without entering queue
    const preAborted = new AbortController();
    preAborted.abort();
    await assert.rejects(
      queue.enqueue(() => Promise.resolve('nope'), preAborted.signal),
      { name: 'AbortError' }
    );

    // Aborting an in-flight call's signal MUST NOT release its slot before underlying promise settles
    inFlightAbort.abort();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(queue.inFlight, 3);
    assert.deepEqual(started, [1, 2, 3], '4th call must wait until an in-flight promise settles');

    // Settling task 2 releases its slot and starts task 4
    deferreds[1].reject(new Error('aborted on transport'));
    await assert.rejects(p2, /aborted on transport/);
    assert.equal(await p4, 'four');
    assert.deepEqual(started, [1, 2, 3, 4]);

    deferreds[0].resolve('one');
    deferreds[2].resolve('three');
    assert.equal(await p1, 'one');
    assert.equal(await p3, 'three');
    assert.equal(queue.inFlight, 0);
    assert.equal(queue.queued, 0);
  });

  test('uint8ArrayToBase64 cleanly encodes multi-chunk (>64 KiB) payloads', () => {
    const bytes = new Uint8Array(70_000);
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = i & 0xff;
    }
    const encoded = apiMod.uint8ArrayToBase64(bytes);
    const decoded = Buffer.from(encoded, 'base64');
    assert.equal(decoded.length, bytes.length);
    assert.deepEqual(Uint8Array.from(decoded), bytes);
  });

  test('downloadViaHostOrBrowser respects user cancellation, uses resource_link over 512 KiB, and falls back once when unsupported', async () => {
    const smallBlob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' });
    let fallbackCalls = 0;

    // 1. User cancelled (isError: true) must NOT trigger browser fallback
    const cancelledResult = await apiMod.downloadViaHostOrBrowser({
      blob: smallBlob,
      filename: 'art.png',
      mimeType: 'image/png',
      triggerBrowserFallback: () => {
        fallbackCalls++;
      },
      app: {
        getHostCapabilities: () => ({ downloadFile: {} }),
        downloadFile: async () => ({ isError: true }),
      },
    });
    assert.equal(cancelledResult, 'cancelled');
    assert.equal(fallbackCalls, 0, 'cancelled host download must NOT fall through to browser download');

    // 2. Small blob uses embedded resource via host
    let capturedDownloadParams = null;
    const hostSmallResult = await apiMod.downloadViaHostOrBrowser({
      blob: smallBlob,
      filename: 'art.png',
      mimeType: 'image/png',
      triggerBrowserFallback: () => {
        fallbackCalls++;
      },
      app: {
        getHostCapabilities: () => ({ downloadFile: {} }),
        downloadFile: async (params) => {
          capturedDownloadParams = params;
          return {};
        },
      },
    });
    assert.equal(hostSmallResult, 'host');
    assert.equal(fallbackCalls, 0);
    assert.equal(capturedDownloadParams.contents[0].type, 'resource');
    assert.equal(capturedDownloadParams.contents[0].resource.blob, Buffer.from([1, 2, 3, 4]).toString('base64'));

    // 3. Large blob (>512 KiB) stages via resource_link
    const largeBlob = new Blob([new Uint8Array(600 * 1024)], { type: 'image/vnd.adobe.photoshop' });
    let stagedCount = 0;
    const hostLargeResult = await apiMod.downloadViaHostOrBrowser({
      blob: largeBlob,
      filename: 'big.psd',
      mimeType: 'image/vnd.adobe.photoshop',
      triggerBrowserFallback: () => {
        fallbackCalls++;
      },
      stageForLink: async () => {
        stagedCount++;
        return { resourceUri: 'paint-studio://staged/big.psd' };
      },
      app: {
        getHostCapabilities: () => ({ downloadFile: {} }),
        downloadFile: async (params) => {
          capturedDownloadParams = params;
          return {};
        },
      },
    });
    assert.equal(hostLargeResult, 'host');
    assert.equal(stagedCount, 1);
    assert.equal(capturedDownloadParams.contents[0].type, 'resource_link');
    assert.equal(capturedDownloadParams.contents[0].uri, 'paint-studio://staged/big.psd');

    // 4. Unsupported host triggers browser fallback exactly once
    const browserResult = await apiMod.downloadViaHostOrBrowser({
      blob: smallBlob,
      filename: 'art.png',
      mimeType: 'image/png',
      triggerBrowserFallback: () => {
        fallbackCalls++;
      },
      app: {
        getHostCapabilities: () => ({}),
        downloadFile: async () => ({}),
      },
    });
    assert.equal(browserResult, 'browser');
    assert.equal(fallbackCalls, 1);
  });

  test('sendChatMessage and attachToModelContext adapt cleanly to per-modality capabilities', async () => {
    const tinyPng = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });

    // Text-only host: sendChatMessage sends only text
    let sentMsg = null;
    await apiMod.sendChatMessage('Look\n\nFile: /a.png\nResource: paint-studio://staged/a.png', {
      imageBlob: tinyPng,
      mimeType: 'image/png',
      app: {
        getHostCapabilities: () => ({ message: { text: {} } }),
        sendMessage: async (p) => {
          sentMsg = p;
          return {};
        },
      },
    });
    assert.equal(sentMsg.content.length, 1);
    assert.equal(sentMsg.content[0].type, 'text');

    // Multimodal host advertising message.image: sends text + image
    await apiMod.sendChatMessage('Look\n\nFile: /a.png\nResource: paint-studio://staged/a.png', {
      imageBlob: tinyPng,
      mimeType: 'image/png',
      app: {
        getHostCapabilities: () => ({ message: { text: {}, image: {} } }),
        sendMessage: async (p) => {
          sentMsg = p;
          return {};
        },
      },
    });
    assert.equal(sentMsg.content.length, 2);
    assert.equal(sentMsg.content[0].type, 'text');
    assert.equal(sentMsg.content[1].type, 'image');
    assert.equal(sentMsg.content[1].mimeType, 'image/png');

    // Text-only updateModelContext ({ text: {} }) omits unsupported resource_link
    let ctxParams = null;
    await apiMod.attachToModelContext({
      text: 'Notes',
      resourceUri: 'paint-studio://staged/a.png',
      name: 'a.png',
      mimeType: 'image/png',
      imageBlob: tinyPng,
      app: {
        getHostCapabilities: () => ({ updateModelContext: { text: {} } }),
        updateModelContext: async (p) => {
          ctxParams = p;
          return {};
        },
      },
    });
    assert.equal(ctxParams.content.length, 1);
    assert.equal(ctxParams.content[0].type, 'text');

    // Multimodal updateModelContext ({ resourceLink: {}, image: {} }) includes both
    await apiMod.attachToModelContext({
      resourceUri: 'paint-studio://staged/a.png',
      name: 'a.png',
      mimeType: 'image/png',
      imageBlob: tinyPng,
      app: {
        getHostCapabilities: () => ({ updateModelContext: { resourceLink: {}, image: {} } }),
        updateModelContext: async (p) => {
          ctxParams = p;
          return {};
        },
      },
    });
    assert.equal(ctxParams.content.length, 2);
    assert.equal(ctxParams.content[0].type, 'resource_link');
    assert.equal(ctxParams.content[1].type, 'image');
  });
});
