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
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ALLOWED_READ_EXTENSIONS = new Set([
  '.psd',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.svg',
  '.gif',
]);

export const ALLOWED_SAVE_EXTENSIONS = new Set([
  '.psd',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
]);

export const MIME_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.psd': 'image/vnd.adobe.photoshop',
};

export const MAX_STAGE_BYTES = 50 * 1024 * 1024;
export const MAX_STAGED_FILES = 64;

const BLOCKED_SYSTEM_PREFIXES = [
  '/etc',
  '/private/etc',
  '/System',
  '/usr',
  '/bin',
  '/sbin',
  '/dev',
  '/proc',
  '/sys',
  '/var/db',
  '/private/var/db',
];

const BLOCKED_WINDOWS_ROOT_DIRS = [
  'windows',
  'program files',
  'program files (x86)',
  'programdata',
  'system volume information',
  '$recycle.bin',
  'recovery',
];

const BLOCKED_HOME_SUBDIRS = ['.ssh', '.gnupg', '.aws', '.kube', '.docker'];

export function createAppError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

export function resolveDataDir(argv = process.argv.slice(2), env = process.env) {
  let cliDataDir = '';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--data-dir=')) {
      cliDataDir = arg.slice('--data-dir='.length);
      break;
    }
    if (arg.startsWith('--data_dir=')) {
      cliDataDir = arg.slice('--data_dir='.length);
      break;
    }
    if ((arg === '--data-dir' || arg === '--data_dir') && i + 1 < argv.length) {
      cliDataDir = argv[i + 1];
      break;
    }
  }

  const rawDir =
    cliDataDir.trim() ||
    (env.PAINT_STUDIO_DATA_DIR || '').trim() ||
    (env.PLUGIN_DATA || '').trim() ||
    path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-paint-studio');

  const resolved = path.resolve(expandInputPath(rawDir));
  fs.mkdirSync(resolved, { recursive: true });
  return resolved;
}

export function expandInputPath(rawPath, homeDir = os.homedir()) {
  if (typeof rawPath !== 'string') {
    throw createAppError('Path must be a string.', 400);
  }
  const trimmed = rawPath.trim();
  if (!trimmed) {
    throw createAppError('Path cannot be empty.', 400);
  }
  if (trimmed.includes('\0')) {
    throw createAppError('Invalid path: null byte detected.', 400);
  }
  if (trimmed === '~') return homeDir;
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(homeDir, trimmed.slice(2));
  }
  if (trimmed.startsWith('file://')) {
    return fileURLToPath(trimmed);
  }
  return trimmed;
}

export function parseFileUriOrPath(raw, homeDir = os.homedir()) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    return path.resolve(expandInputPath(raw, homeDir));
  } catch {
    return null;
  }
}

function normalizeForPrefixCheck(p) {
  return p.replace(/\\/g, '/').toLowerCase();
}

function isWindowsBlockedPath(rawPath) {
  const normalized = normalizeForPrefixCheck(rawPath);
  const driveMatch = normalized.match(/^([a-z]):(?:\/(.*))?$/);
  if (!driveMatch) {
    return false;
  }
  const remainder = (driveMatch[2] || '').replace(/\/+$/, '');
  if (!remainder) {
    // Bare drive root like C:\ or C:/
    return true;
  }
  const firstSegment = remainder.split('/')[0];
  return BLOCKED_WINDOWS_ROOT_DIRS.includes(firstSegment);
}

export function isBlockedSystemPath(candidatePath, { rejectBareHome = false, homeDir = os.homedir() } = {}) {
  if (typeof candidatePath !== 'string' || !candidatePath.trim()) {
    return true;
  }
  // Check raw input first for cross-platform Windows paths (e.g. C:\Windows\System32)
  if (isWindowsBlockedPath(candidatePath.trim())) {
    return true;
  }

  const candidates = new Set([path.resolve(candidatePath)]);
  try {
    if (fs.existsSync(candidatePath)) {
      candidates.add(fs.realpathSync(candidatePath));
    }
  } catch {
    // Keep lexical candidate
  }

  const resolvedHome = path.resolve(homeDir);
  let realHome = resolvedHome;
  try {
    if (fs.existsSync(resolvedHome)) {
      realHome = fs.realpathSync(resolvedHome);
    }
  } catch {
    // Keep lexical home
  }

  const envWindowsBlocked = [
    process.env.SystemRoot,
    process.env.WINDIR,
    process.env.ProgramData,
  ]
    .filter((v) => typeof v === 'string' && v.trim())
    .map((v) => normalizeForPrefixCheck(path.resolve(v)).replace(/\/+$/, ''));

  for (const candidate of candidates) {
    if (isWindowsBlockedPath(candidate)) {
      return true;
    }
    // Filesystem root (e.g. "/" or "C:\")
    if (path.dirname(candidate) === candidate) {
      return true;
    }
    if (rejectBareHome && (candidate === resolvedHome || candidate === realHome)) {
      return true;
    }
    const lowerCandidate = normalizeForPrefixCheck(candidate).replace(/\/+$/, '') || '/';
    for (const prefix of BLOCKED_SYSTEM_PREFIXES) {
      const lowerPrefix = normalizeForPrefixCheck(prefix).replace(/\/+$/, '');
      if (lowerCandidate === lowerPrefix || lowerCandidate.startsWith(`${lowerPrefix}/`)) {
        return true;
      }
    }
    for (const envPrefix of envWindowsBlocked) {
      if (lowerCandidate === envPrefix || lowerCandidate.startsWith(`${envPrefix}/`)) {
        return true;
      }
    }
    for (const subdir of BLOCKED_HOME_SUBDIRS) {
      for (const h of [resolvedHome, realHome]) {
        const blocked = path.join(h, subdir);
        const lowerBlocked = normalizeForPrefixCheck(blocked).replace(/\/+$/, '');
        if (lowerCandidate === lowerBlocked || lowerCandidate.startsWith(`${lowerBlocked}/`)) {
          return true;
        }
      }
    }
  }

  return false;
}

export const ENV_ALLOWED_ROOTS = 'AGY_PAINT_STUDIO_ALLOWED_ROOTS';

export function parseEnvAllowedRoots(env = process.env) {
  const raw = typeof env?.[ENV_ALLOWED_ROOTS] === 'string' ? env[ENV_ALLOWED_ROOTS].trim() : '';
  if (!raw) return [];
  const out = [];
  for (const entry of raw.split(path.delimiter)) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const parsed = parseFileUriOrPath(trimmed) || path.resolve(expandInputPath(trimmed));
    if (!parsed || isBlockedSystemPath(parsed, { rejectBareHome: true })) continue;
    out.push(parsed);
  }
  return Array.from(new Set(out));
}

export function buildAllowedFilesystemRoots({
  dataDir = null,
  stagedDir = null,
  workspaceRoots = [],
  workspaceDir = null,
  explicitRoots = [],
  explicitFiles = [],
} = {}) {
  const roots = new Set();
  const addRoot = (dirPath) => {
    if (typeof dirPath !== 'string' || !dirPath.trim()) {
      return;
    }
    const resolved = path.resolve(dirPath);
    if (isBlockedSystemPath(resolved, { rejectBareHome: true })) {
      return;
    }
    roots.add(resolved);
    try {
      if (fs.existsSync(resolved)) {
        const real = fs.realpathSync(resolved);
        if (!isBlockedSystemPath(real, { rejectBareHome: true })) {
          roots.add(real);
        }
      }
    } catch {
      // Ignore unresolvable realpath; lexical resolved path remains
    }
  };

  if (dataDir) addRoot(dataDir);
  if (stagedDir) addRoot(stagedDir);

  const envAllowedRoots = parseEnvAllowedRoots();
  if (envAllowedRoots.length > 0) {
    for (const root of envAllowedRoots) {
      addRoot(root);
    }
  } else {
    if (process.env.WORKSPACE_ROOT) {
      addRoot(process.env.WORKSPACE_ROOT);
    }
    if (workspaceDir) {
      addRoot(workspaceDir);
    }
    for (const root of workspaceRoots) {
      addRoot(root);
    }
    for (const root of explicitRoots) {
      addRoot(root);
    }
  }

  const allowedFiles = new Set();
  for (const filePath of explicitFiles) {
    if (typeof filePath !== 'string' || !filePath.trim()) continue;
    const resolved = path.resolve(filePath);
    allowedFiles.add(resolved);
    try {
      if (fs.existsSync(resolved)) {
        allowedFiles.add(fs.realpathSync(resolved));
      }
    } catch {
      // Keep lexical path
    }
  }

  const allowedRoots = Array.from(roots);
  const isWithinAllowedRoot = (candidate) =>
    allowedRoots.some(
      (root) => candidate === root || candidate.startsWith(root + path.sep)
    );
  const isPathAllowed = (candidate) =>
    isWithinAllowedRoot(candidate) || allowedFiles.has(candidate);

  return { allowedRoots, allowedFiles: Array.from(allowedFiles), isWithinAllowedRoot, isPathAllowed };
}

export function validateTargetPath(
  targetPath,
  isAllowedFn,
  {
    allowedExtensions = ALLOWED_READ_EXTENSIONS,
    forbidAllSystemGenerated = false,
    requireExtension = true,
  } = {}
) {
  if (targetPath.includes('\0')) {
    throw createAppError('Invalid path: null byte detected.', 400);
  }

  const ext = path.extname(targetPath).toLowerCase();
  if (requireExtension && !allowedExtensions.has(ext)) {
    throw createAppError(
      `Unsupported file extension "${ext}". Allowed extensions: ${Array.from(allowedExtensions).join(', ')}.`,
      400
    );
  }

  const segments = targetPath.split(path.sep);
  const sysGenIdx = segments.indexOf('.system_generated');
  if (sysGenIdx !== -1) {
    if (forbidAllSystemGenerated) {
      throw createAppError('Access denied: writing into ".system_generated" is forbidden.', 400);
    }
    const nextSeg = segments[sysGenIdx + 1];
    if (nextSeg === 'logs' || nextSeg === 'messages') {
      throw createAppError(
        'Access denied: reading internal logs or messages from ".system_generated" is forbidden.',
        400
      );
    }
  }

  if (isBlockedSystemPath(targetPath)) {
    throw createAppError(
      `Access denied: target path "${targetPath}" is inside a protected system directory.`,
      403
    );
  }

  if (!isAllowedFn(targetPath)) {
    throw createAppError(
      `Access denied: target path "${targetPath}" is outside allowed workspace and plugin data directories.`,
      403
    );
  }

  return { ext };
}

export function validateSingleSegmentFilename(filename, allowedExtensions = ALLOWED_READ_EXTENSIONS) {
  if (typeof filename !== 'string' || !filename.trim()) {
    throw createAppError('Missing or empty filename.', 400);
  }
  const trimmed = filename.trim();
  if (
    trimmed.includes('\0') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed === '.' ||
    trimmed === '..'
  ) {
    throw createAppError(
      `Invalid filename "${filename}": must be a single file name without directory separators.`,
      400
    );
  }
  const ext = path.extname(trimmed).toLowerCase();
  if (!allowedExtensions.has(ext)) {
    throw createAppError(
      `Unsupported file extension "${ext}". Allowed extensions: ${Array.from(allowedExtensions).join(', ')}.`,
      400
    );
  }
  return { filename: trimmed, ext };
}

export function writeAtomicSecureFile(filePath, content, encoding = undefined) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  try {
    if (encoding) {
      fs.writeFileSync(tmpPath, content, { encoding, mode: 0o600 });
    } else {
      fs.writeFileSync(tmpPath, content, { mode: 0o600 });
    }
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Best-effort cleanup of orphaned temp file
    }
    throw err;
  }
}

const DEFAULT_PREFERENCES = Object.freeze({
  lastWorkspace: null,
  lastSaveDirectory: null,
  lastSaveBasename: null,
  lastFormat: null,
  brushSize: null,
  brushOpacity: null,
  primaryColor: null,
  secondaryColor: null,
  theme: 'host',
  canvasPreset: '800x600',
  autosaveDraft: true,
  recentFiles: [],
});

export class PreferencesStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, 'preferences.json');
  }

  read() {
    if (!fs.existsSync(this.filePath)) {
      return { ...DEFAULT_PREFERENCES, recentFiles: [] };
    }
    const raw = fs.readFileSync(this.filePath, 'utf-8');
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw createAppError(
        `Corrupted preferences file at "${this.filePath}": ${err.message}`,
        500
      );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw createAppError(
        `Invalid preferences format at "${this.filePath}": expected JSON object.`,
        500
      );
    }
    return {
      ...DEFAULT_PREFERENCES,
      ...parsed,
      recentFiles: Array.isArray(parsed.recentFiles)
        ? parsed.recentFiles.filter((f) => typeof f === 'string').slice(0, 10)
        : [],
    };
  }

  update(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw createAppError('Preferences update must be a JSON object.', 400);
    }
    const current = this.read();
    const next = { ...current };

    if ('lastWorkspace' in patch) {
      if (typeof patch.lastWorkspace === 'string' && patch.lastWorkspace.trim()) {
        const resolvedWs = path.resolve(expandInputPath(patch.lastWorkspace));
        if (isBlockedSystemPath(resolvedWs, { rejectBareHome: true })) {
          throw createAppError(
            `Access denied: lastWorkspace "${resolvedWs}" cannot be a protected system root or bare home directory.`,
            403
          );
        }
        next.lastWorkspace = resolvedWs;
      } else {
        next.lastWorkspace = null;
      }
    }
    if ('lastSaveDirectory' in patch) {
      if (typeof patch.lastSaveDirectory === 'string' && patch.lastSaveDirectory.trim()) {
        const resolvedSaveDir = path.resolve(expandInputPath(patch.lastSaveDirectory));
        if (isBlockedSystemPath(resolvedSaveDir, { rejectBareHome: true })) {
          throw createAppError(
            `Access denied: lastSaveDirectory "${resolvedSaveDir}" cannot be a protected system root or bare home directory.`,
            403
          );
        }
        next.lastSaveDirectory = resolvedSaveDir;
      } else {
        next.lastSaveDirectory = null;
      }
    }
    if ('lastSaveBasename' in patch) {
      next.lastSaveBasename =
        typeof patch.lastSaveBasename === 'string' && patch.lastSaveBasename.trim()
          ? patch.lastSaveBasename.trim().slice(0, 128)
          : null;
    }
    if ('lastFormat' in patch) {
      if (patch.lastFormat === null) {
        next.lastFormat = null;
      } else if (['psd', 'png', 'jpg', 'webp'].includes(patch.lastFormat)) {
        next.lastFormat = patch.lastFormat;
      } else {
        throw createAppError(`Invalid lastFormat "${patch.lastFormat}".`, 400);
      }
    }
    if ('brushSize' in patch) {
      if (patch.brushSize === null) {
        next.brushSize = null;
      } else if (typeof patch.brushSize === 'number' && Number.isFinite(patch.brushSize)) {
        next.brushSize = Math.max(1, Math.min(100, Math.round(patch.brushSize)));
      } else {
        throw createAppError('Invalid brushSize: must be a finite number.', 400);
      }
    }
    if ('brushOpacity' in patch) {
      if (patch.brushOpacity === null) {
        next.brushOpacity = null;
      } else if (typeof patch.brushOpacity === 'number' && Number.isFinite(patch.brushOpacity)) {
        next.brushOpacity = Math.max(0.01, Math.min(1, patch.brushOpacity));
      } else {
        throw createAppError('Invalid brushOpacity: must be a finite number.', 400);
      }
    }
    if ('primaryColor' in patch) {
      if (patch.primaryColor === null) {
        next.primaryColor = null;
      } else if (typeof patch.primaryColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(patch.primaryColor)) {
        next.primaryColor = patch.primaryColor;
      } else {
        throw createAppError('Invalid primaryColor: expected #RRGGBB hex string.', 400);
      }
    }
    if ('secondaryColor' in patch) {
      if (patch.secondaryColor === null) {
        next.secondaryColor = null;
      } else if (typeof patch.secondaryColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(patch.secondaryColor)) {
        next.secondaryColor = patch.secondaryColor;
      } else {
        throw createAppError('Invalid secondaryColor: expected #RRGGBB hex string.', 400);
      }
    }
    if ('theme' in patch) {
      if (['host', 'light', 'dark'].includes(patch.theme)) {
        next.theme = patch.theme;
      } else {
        throw createAppError(`Invalid theme "${patch.theme}": expected host, light, or dark.`, 400);
      }
    }
    if ('canvasPreset' in patch) {
      if (['800x600', '1024x768', '1280x720', '1024x1024', '1920x1080'].includes(patch.canvasPreset)) {
        next.canvasPreset = patch.canvasPreset;
      } else {
        throw createAppError(`Invalid canvasPreset "${patch.canvasPreset}".`, 400);
      }
    }
    if ('autosaveDraft' in patch) {
      if (typeof patch.autosaveDraft === 'boolean') {
        next.autosaveDraft = patch.autosaveDraft;
      } else {
        throw createAppError('Invalid autosaveDraft: expected boolean.', 400);
      }
    }
    if ('addRecentFile' in patch && typeof patch.addRecentFile === 'string' && patch.addRecentFile.trim()) {
      const file = path.resolve(patch.addRecentFile.trim());
      next.recentFiles = [file, ...current.recentFiles.filter((f) => f !== file)].slice(0, 10);
    }

    writeAtomicSecureFile(this.filePath, JSON.stringify(next, null, 2), 'utf-8');
    return next;
  }
}

export class DraftStore {
  constructor(dataDir) {
    this.draftDir = path.join(dataDir, 'draft');
    this.psdPath = path.join(this.draftDir, 'current.psd');
    this.metaPath = path.join(this.draftDir, 'meta.json');
    fs.mkdirSync(this.draftDir, { recursive: true });
  }

  save(buffer, { documentName = null } = {}) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw createAppError('Cannot save empty draft payload.', 400);
    }
    if (buffer.length > MAX_STAGE_BYTES) {
      throw createAppError(
        `Draft payload exceeds maximum allowed size of ${MAX_STAGE_BYTES} bytes.`,
        413
      );
    }

    const meta = {
      updatedAt: new Date().toISOString(),
      size: buffer.length,
      documentName:
        typeof documentName === 'string' && documentName.trim()
          ? documentName.trim().slice(0, 128)
          : null,
    };

    writeAtomicSecureFile(this.psdPath, buffer);
    writeAtomicSecureFile(this.metaPath, JSON.stringify(meta, null, 2), 'utf-8');
    return meta;
  }

  getMeta() {
    if (!fs.existsSync(this.psdPath)) {
      return null;
    }
    const stat = fs.statSync(this.psdPath);
    if (!stat.isFile() || stat.size === 0) {
      return null;
    }
    let meta = {
      updatedAt: new Date(stat.mtimeMs).toISOString(),
      size: stat.size,
      documentName: null,
    };
    if (fs.existsSync(this.metaPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.metaPath, 'utf-8'));
        if (parsed && typeof parsed === 'object') {
          meta = {
            updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : meta.updatedAt,
            size: stat.size,
            documentName: typeof parsed.documentName === 'string' ? parsed.documentName : null,
          };
        }
      } catch {
        // Use stat-derived metadata if meta.json is missing/unreadable
      }
    }
    return meta;
  }

  read() {
    const meta = this.getMeta();
    if (!meta) {
      throw createAppError('No saved canvas draft found.', 404);
    }
    const buffer = fs.readFileSync(this.psdPath);
    return {
      buffer,
      meta,
      filePath: this.psdPath,
    };
  }

  clear() {
    for (const file of [this.psdPath, this.metaPath]) {
      if (fs.existsSync(file)) {
        fs.unlinkSync(file);
      }
    }
  }
}

export class StagedStore {
  constructor(dataDir) {
    this.stagedDir = path.join(dataDir, 'staged');
    fs.mkdirSync(this.stagedDir, { recursive: true });
  }

  stageBuffer(buffer, rawFilename, explicitMimeType = null) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw createAppError('Cannot stage empty binary payload.', 400);
    }
    if (buffer.length > MAX_STAGE_BYTES) {
      throw createAppError(
        `Staged file exceeds maximum allowed size of ${MAX_STAGE_BYTES} bytes.`,
        413
      );
    }

    const { filename, ext } = validateSingleSegmentFilename(rawFilename, ALLOWED_SAVE_EXTENSIONS);
    const base = path.basename(filename, ext).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64) || 'artwork';
    const stagedId = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${base}${ext}`;
    const filePath = path.join(this.stagedDir, stagedId);

    writeAtomicSecureFile(filePath, buffer);
    this.pruneOldFiles();

    const mimeType = explicitMimeType || MIME_TYPES[ext] || 'application/octet-stream';
    return {
      stagedId,
      resourceUri: `paint-studio://staged/${encodeURIComponent(stagedId)}`,
      filePath,
      filename,
      mimeType,
      size: buffer.length,
    };
  }

  pruneOldFiles() {
    try {
      const entries = this.list();
      if (entries.length <= MAX_STAGED_FILES) return;
      for (const stale of entries.slice(MAX_STAGED_FILES)) {
        try {
          fs.unlinkSync(stale.filePath);
        } catch {
          // Best-effort cleanup of old staged items
        }
      }
    } catch {
      // Non-fatal pruning failure
    }
  }

  list() {
    if (!fs.existsSync(this.stagedDir)) return [];
    const entries = fs.readdirSync(this.stagedDir, { withFileTypes: true });
    const items = [];
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.startsWith('.')) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!ALLOWED_READ_EXTENSIONS.has(ext)) continue;
      const filePath = path.join(this.stagedDir, entry.name);
      const stat = fs.statSync(filePath);
      items.push({
        stagedId: entry.name,
        resourceUri: `paint-studio://staged/${encodeURIComponent(entry.name)}`,
        filePath,
        filename: entry.name,
        mimeType: MIME_TYPES[ext] || 'application/octet-stream',
        size: stat.size,
        modifiedTime: stat.mtimeMs,
      });
    }
    items.sort((a, b) => b.modifiedTime - a.modifiedTime);
    return items;
  }

  read(rawStagedId) {
    const decoded = decodeURIComponent(String(rawStagedId || ''));
    const { filename: stagedId, ext } = validateSingleSegmentFilename(decoded, ALLOWED_READ_EXTENSIONS);
    const realStagedDir = fs.realpathSync(this.stagedDir);
    const targetPath = path.join(this.stagedDir, stagedId);
    if (!fs.existsSync(targetPath)) {
      throw createAppError(`Staged file not found: "${stagedId}"`, 404);
    }
    const realTargetPath = fs.realpathSync(targetPath);
    if (!realTargetPath.startsWith(realStagedDir + path.sep)) {
      throw createAppError('Access denied: staged file path escapes staged directory.', 403);
    }
    const stat = fs.statSync(realTargetPath);
    if (!stat.isFile()) {
      throw createAppError(`Staged entry is not a regular file: "${stagedId}"`, 400);
    }
    const buffer = fs.readFileSync(realTargetPath);
    return {
      stagedId,
      filePath: realTargetPath,
      mimeType: MIME_TYPES[ext] || 'application/octet-stream',
      size: stat.size,
      buffer,
    };
  }
}

export function listBrowseDirectory(dirPath, isWithinAllowedRoot) {
  const resolved = path.resolve(expandInputPath(dirPath));
  if (!isWithinAllowedRoot(resolved)) {
    throw createAppError(
      `Access denied: directory "${resolved}" is outside allowed filesystem roots.`,
      403
    );
  }
  if (!fs.existsSync(resolved)) {
    throw createAppError(`Directory not found: "${resolved}"`, 404);
  }
  const realDir = fs.realpathSync(resolved);
  if (!isWithinAllowedRoot(realDir)) {
    throw createAppError(
      `Access denied: resolved directory "${realDir}" is outside allowed filesystem roots.`,
      403
    );
  }
  const stat = fs.statSync(realDir);
  if (!stat.isDirectory()) {
    throw createAppError(`Path is not a directory: "${resolved}"`, 400);
  }

  const rawEntries = fs.readdirSync(realDir, { withFileTypes: true });
  const dirs = [];
  const files = [];

  for (const entry of rawEntries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') {
      continue;
    }
    const fullPath = path.join(realDir, entry.name);
    let realEntry;
    try {
      realEntry = fs.realpathSync(fullPath);
    } catch {
      continue;
    }
    if (!isWithinAllowedRoot(realEntry)) {
      continue;
    }
    let entryStat;
    try {
      entryStat = fs.statSync(realEntry);
    } catch {
      continue;
    }
    if (entryStat.isDirectory()) {
      dirs.push({
        name: entry.name,
        path: fullPath,
        kind: 'dir',
        ext: '',
        size: 0,
        modifiedTime: entryStat.mtimeMs,
      });
    } else if (entryStat.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (ALLOWED_READ_EXTENSIONS.has(ext)) {
        files.push({
          name: entry.name,
          path: fullPath,
          kind: 'file',
          ext,
          size: entryStat.size,
          modifiedTime: entryStat.mtimeMs,
        });
      }
    }
  }

  dirs.sort((a, b) => a.name.localeCompare(b.name));
  files.sort((a, b) => b.modifiedTime - a.modifiedTime);

  const parentCandidate = path.dirname(realDir);
  const parentDir =
    parentCandidate !== realDir && isWithinAllowedRoot(parentCandidate) ? parentCandidate : null;

  return {
    currentDir: realDir,
    parentDir,
    entries: [...dirs, ...files],
  };
}
