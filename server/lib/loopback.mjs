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

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {
  ALLOWED_READ_EXTENSIONS,
  ALLOWED_SAVE_EXTENSIONS,
  MAX_STAGE_BYTES,
  MIME_TYPES,
  createAppError,
  expandInputPath,
  validateSingleSegmentFilename,
  validateTargetPath,
  writeAtomicSecureFile,
} from './storage.mjs';

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, X-Paint-Studio-Token, X-Filename, X-Directory, X-File-Path, X-Document-Name'
  );
  res.setHeader('Access-Control-Expose-Headers', 'X-Document-Name');
  res.setHeader('Access-Control-Max-Age', '600');
}

function tokensMatch(provided, expected) {
  if (typeof provided !== 'string' || !provided) return false;
  const a = Buffer.from(provided, 'utf-8');
  const b = Buffer.from(expected, 'utf-8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function readRawBody(req, maxBytes = MAX_STAGE_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        reject(createAppError(`Request body exceeds maximum size of ${maxBytes} bytes.`, 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!settled) {
        settled = true;
        resolve(Buffer.concat(chunks));
      }
    });
    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

function mapErrorStatus(err) {
  if (typeof err?.statusCode === 'number') return err.statusCode;
  const msg = err?.message || '';
  if (msg.includes('timed out')) return 504;
  if (msg.includes('Authentication failed')) return 401;
  if (msg.includes('Access denied')) return 403;
  if (msg.includes('not found') || msg.includes('Not found')) return 404;
  if (
    msg.includes('Invalid') ||
    msg.includes('Missing') ||
    msg.includes('Unsupported') ||
    msg.includes('Cannot')
  ) {
    return 400;
  }
  return 500;
}

export async function startLoopbackServer({
  stagedStore,
  draftStore,
  getAllowedRoots,
  geminiService,
  logger,
  onStaged,
}) {
  const token = crypto.randomBytes(32).toString('hex');

  const server = http.createServer(async (req, res) => {
    setCorsHeaders(res);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url || '/', 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/api/health') {
      sendJson(res, 200, { status: 'ok' });
      return;
    }

    const providedToken = req.headers['x-paint-studio-token'];
    if (!tokensMatch(providedToken, token)) {
      sendJson(res, 401, {
        error: 'Unauthorized: missing or invalid X-Paint-Studio-Token header.',
        statusCode: 401,
      });
      return;
    }

    try {
      // 1. POST /api/stage — raw binary image/PSD staging under ${PLUGIN_DATA}/staged/
      if (req.method === 'POST' && url.pathname === '/api/stage') {
        const rawFilename =
          (typeof req.headers['x-filename'] === 'string' && req.headers['x-filename']) ||
          url.searchParams.get('filename') ||
          '';
        const decodedFilename = decodeURIComponent(rawFilename);
        const body = await readRawBody(req, MAX_STAGE_BYTES);
        const contentTypeHeader =
          typeof req.headers['content-type'] === 'string'
            ? req.headers['content-type'].split(';')[0].trim()
            : null;
        const staged = stagedStore.stageBuffer(body, decodedFilename, contentTypeHeader);
        if (onStaged) {
          onStaged(staged);
        }
        sendJson(res, 200, staged);
        return;
      }

      // 2. GET /api/file?path=... — stream raw binary image/PSD from allowed roots or explicitly opened files
      if (req.method === 'GET' && url.pathname === '/api/file') {
        const rawPath = url.searchParams.get('path') || '';
        if (!rawPath.trim()) {
          throw createAppError('Missing or empty "path" query parameter.', 400);
        }

        const homeDir = os.homedir();
        const targetPath = path.resolve(expandInputPath(rawPath, homeDir));
        const { isPathAllowed } = getAllowedRoots();
        const { ext } = validateTargetPath(targetPath, isPathAllowed, {
          allowedExtensions: ALLOWED_READ_EXTENSIONS,
          forbidAllSystemGenerated: false,
        });

        if (!fs.existsSync(targetPath)) {
          throw createAppError(`File not found: "${targetPath}"`, 404);
        }

        const realTargetPath = fs.realpathSync(targetPath);
        const { ext: realExt } = validateTargetPath(realTargetPath, isPathAllowed, {
          allowedExtensions: ALLOWED_READ_EXTENSIONS,
          forbidAllSystemGenerated: false,
        });

        const stat = fs.statSync(realTargetPath);
        if (!stat.isFile()) {
          throw createAppError(`Path is not a regular file: "${targetPath}"`, 400);
        }
        if (stat.size > MAX_STAGE_BYTES) {
          throw createAppError(
            `File "${targetPath}" exceeds maximum allowed size of ${MAX_STAGE_BYTES} bytes.`,
            413
          );
        }

        const contentType = MIME_TYPES[realExt] || MIME_TYPES[ext] || 'application/octet-stream';
        const headers = {
          'Content-Type': contentType,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        };
        if (realExt === '.svg') {
          headers['Content-Security-Policy'] = "default-src 'none'; sandbox";
        }
        const fileData = fs.readFileSync(realTargetPath);
        res.writeHead(200, headers);
        res.end(fileData);
        return;
      }

      // 3. POST /api/save — write raw binary image/PSD directly to allowed workspace or plugin data dirs
      if (req.method === 'POST' && url.pathname === '/api/save') {
        const homeDir = os.homedir();
        const rawDirHeader =
          typeof req.headers['x-directory'] === 'string'
            ? decodeURIComponent(req.headers['x-directory'])
            : '';
        const rawFilenameHeader =
          typeof req.headers['x-filename'] === 'string'
            ? decodeURIComponent(req.headers['x-filename'])
            : '';
        const rawFilePathHeader =
          typeof req.headers['x-file-path'] === 'string'
            ? decodeURIComponent(req.headers['x-file-path'])
            : '';

        let targetPath;
        if (rawDirHeader.trim() && rawFilenameHeader.trim()) {
          const { filename } = validateSingleSegmentFilename(
            rawFilenameHeader,
            ALLOWED_SAVE_EXTENSIONS
          );
          targetPath = path.join(
            path.resolve(expandInputPath(rawDirHeader, homeDir)),
            filename
          );
        } else if (rawFilePathHeader.trim()) {
          targetPath = path.resolve(expandInputPath(rawFilePathHeader, homeDir));
        } else {
          throw createAppError(
            'Missing target location: provide ("X-Directory" and "X-Filename") or "X-File-Path" headers.',
            400
          );
        }

        const { isWithinAllowedRoot } = getAllowedRoots();
        validateTargetPath(targetPath, isWithinAllowedRoot, {
          allowedExtensions: ALLOWED_SAVE_EXTENSIONS,
          forbidAllSystemGenerated: true,
        });

        const body = await readRawBody(req, MAX_STAGE_BYTES);
        if (body.length === 0) {
          throw createAppError('Cannot save empty file payload.', 400);
        }

        const targetDir = path.dirname(targetPath);
        if (!fs.existsSync(targetDir)) {
          fs.mkdirSync(targetDir, { recursive: true });
        }

        const realTargetDir = fs.realpathSync(targetDir);
        if (!isWithinAllowedRoot(realTargetDir)) {
          throw createAppError(
            `Access denied: resolved target directory "${realTargetDir}" is outside allowed directories.`,
            403
          );
        }

        if (fs.lstatSync(targetPath, { throwIfNoEntry: false })) {
          const realExisting = fs.realpathSync(targetPath);
          if (!isWithinAllowedRoot(realExisting)) {
            throw createAppError(
              `Access denied: existing target symlink "${realExisting}" is outside allowed directories.`,
              403
            );
          }
        }

        writeAtomicSecureFile(targetPath, body);
        sendJson(res, 200, {
          success: true,
          filename: path.basename(targetPath),
          path: targetPath,
          size: body.length,
        });
        return;
      }

      // 4. Draft autosave endpoints under ${PLUGIN_DATA}/draft/
      if (url.pathname === '/api/draft' && draftStore) {
        if (req.method === 'POST') {
          const rawDocName =
            typeof req.headers['x-document-name'] === 'string'
              ? decodeURIComponent(req.headers['x-document-name'])
              : '';
          const body = await readRawBody(req, MAX_STAGE_BYTES);
          const meta = draftStore.save(body, {
            documentName: rawDocName.trim() || null,
          });
          sendJson(res, 200, { saved: true, ...meta });
          return;
        }
        if (req.method === 'GET') {
          const draft = draftStore.read();
          const headers = {
            'Content-Type': 'image/vnd.adobe.photoshop',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          };
          if (draft.meta.documentName) {
            headers['X-Document-Name'] = encodeURIComponent(draft.meta.documentName);
          }
          res.writeHead(200, headers);
          res.end(draft.buffer);
          return;
        }
        if (req.method === 'DELETE') {
          draftStore.clear();
          sendJson(res, 200, { cleared: true });
          return;
        }
      }

      // 5. POST /api/ai/refine — refine staged image (or base64 image) and return raw image bytes
      if (req.method === 'POST' && url.pathname === '/api/ai/refine') {
        const bodyBuf = await readRawBody(req, 20 * 1024 * 1024);
        let payload;
        try {
          payload = JSON.parse(bodyBuf.toString('utf-8'));
        } catch {
          throw createAppError('Invalid JSON body in /api/ai/refine request.', 400);
        }

        const { stagedId, image, stylePreset, prompt } = payload || {};
        let imageInput = image;
        if (!imageInput && typeof stagedId === 'string' && stagedId.trim()) {
          const staged = stagedStore.read(stagedId.trim());
          imageInput = staged.buffer.toString('base64');
        }

        const result = await geminiService.refineImage({
          image: imageInput,
          stylePreset: stylePreset ?? undefined,
          prompt: prompt ?? undefined,
        });

        const outBuf = Buffer.from(result.image, 'base64');
        res.writeHead(200, {
          'Content-Type': result.mimeType || 'image/png',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(outBuf);
        return;
      }

      sendJson(res, 404, { error: `Unknown endpoint: ${url.pathname}`, statusCode: 404 });
    } catch (err) {
      const statusCode = mapErrorStatus(err);
      logger?.error(`Loopback HTTP error (${statusCode}) on ${req.method} ${url.pathname}`, err);
      sendJson(res, statusCode, { error: err.message || 'Internal server error', statusCode });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  if (!port) {
    throw new Error('Failed to bind ephemeral loopback port.');
  }
  const origin = `http://127.0.0.1:${port}`;

  return {
    port,
    origin,
    token,
    stageUrl: `${origin}/api/stage`,
    openUrl: `${origin}/api/file`,
    saveUrl: `${origin}/api/save`,
    draftUrl: `${origin}/api/draft`,
    refineUrl: `${origin}/api/ai/refine`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      }),
  };
}
