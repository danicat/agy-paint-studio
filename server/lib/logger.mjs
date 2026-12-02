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

import fs from 'node:fs';
import path from 'node:path';

export function redactSecrets(text) {
  return String(text)
    .replace(/(x-paint-studio-token["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1[REDACTED]')
    .replace(/([?&]token=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED]')
    .replace(/(AIza[0-9A-Za-z_-]{16,})/g, '[REDACTED]');
}

export function createLogger(dataDir, options = {}) {
  const maxBytes = options.maxBytes ?? 512 * 1024;
  const keepBytes = options.keepBytes ?? 256 * 1024;
  const logPath = dataDir ? path.join(dataDir, 'paint-studio.log') : null;

  function appendToFile(line) {
    if (!logPath) return;
    try {
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      fs.appendFileSync(logPath, line + '\n', 'utf-8');
      const stat = fs.statSync(logPath);
      if (stat.size > maxBytes) {
        const buf = fs.readFileSync(logPath);
        const tail = buf.subarray(Math.max(0, buf.length - keepBytes));
        const firstNewline = tail.indexOf(0x0a);
        const trimmed = firstNewline >= 0 ? tail.subarray(firstNewline + 1) : tail;
        fs.writeFileSync(logPath, trimmed);
      }
    } catch (err) {
      process.stderr.write(`[paint-studio] Failed to write log file: ${err.message}\n`);
    }
  }

  function formatLine(level, message, detail) {
    const ts = new Date().toISOString();
    const rawDetail =
      detail instanceof Error
        ? detail.stack || detail.message
        : detail !== undefined
          ? String(detail)
          : '';
    const combined = rawDetail ? `${message} — ${rawDetail}` : message;
    return `${ts} [${level}] ${redactSecrets(combined)}`;
  }

  return {
    logPath,
    info(message, detail) {
      const line = formatLine('INFO', message, detail);
      appendToFile(line);
    },
    warn(message, detail) {
      const line = formatLine('WARN', message, detail);
      process.stderr.write(line + '\n');
      appendToFile(line);
    },
    error(message, detail) {
      const line = formatLine('ERROR', message, detail);
      process.stderr.write(line + '\n');
      appendToFile(line);
    },
  };
}
