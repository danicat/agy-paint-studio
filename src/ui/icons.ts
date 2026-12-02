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

/**
 * Bespoke 24x24, 1.75px-stroke monochrome inline SVG icons matching the
 * Antigravity Studio UI design language (zero OS emoji, zero external packs).
 */
export function studioSvg(paths: string, size = 16): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

export const ICONS = {
  // Drawing tools (12 tools on vertical left palette)
  marquee: studioSvg('<rect x="4" y="4" width="16" height="16" rx="2" stroke-dasharray="3.5 3"/>'),
  brush: studioSvg(
    '<path d="M19.5 4.5a2.1 2.1 0 0 0-3 0L9 12l3 3 7.5-7.5a2.1 2.1 0 0 0 0-3Z"/><path d="M9 12c-2.8.4-4 2.5-4 5.5 2.8 0 5.5-.8 7-2.5"/>'
  ),
  pencil: studioSvg(
    '<path d="M12 19.5l7-7-3.5-3.5-7 7L7 20l5-.5Z"/><path d="M15.5 9l2.5-2.5a2.1 2.1 0 0 1 3 3L18.5 12"/><path d="M4 20h4"/>'
  ),
  eraser: studioSvg(
    '<path d="M14.5 5.5l5 5-8.5 8.5H6l-2.5-2.5a2.1 2.1 0 0 1 0-3l11-8Z"/><path d="M9.5 10.5l5 5"/><path d="M11 19h9"/>'
  ),
  rect: studioSvg('<rect x="4" y="5" width="16" height="14" rx="2"/>'),
  circle: studioSvg('<circle cx="12" cy="12" r="8.5"/>'),
  line: studioSvg('<path d="M5 19L19 5"/>'),
  arrow: studioSvg('<path d="M5 19L19 5"/><path d="M11 5h8v8"/>'),
  textTool: studioSvg('<path d="M5 6V4.5h14V6"/><path d="M12 4.5V19.5"/><path d="M9 19.5h6"/>'),
  bucket: studioSvg(
    '<path d="M18.5 11.5L11 4 3.5 11.5a2 2 0 0 0 0 2.8l4.7 4.7a2 2 0 0 0 2.8 0l7.5-7.5Z"/><path d="M6.5 2.5l4.5 4.5"/><path d="M3 13h14"/><path d="M21 19.5a1.8 1.8 0 1 1-3.6 0c0-1.4 1.5-2.2 1.8-3.5.3 1.3 1.8 2.1 1.8 3.5Z"/>'
  ),
  eyedropper: studioSvg(
    '<path d="M3 21l1.2-1.2h2.8l8.5-8.5"/><path d="M12.5 8.3l3.2 3.2 4.3-4.3a2.1 2.1 0 0 0-3-3l-4.5 4.1Z"/><path d="M14.5 6.3l3.2 3.2"/>'
  ),
  hand: studioSvg(
    '<path d="M18 11.5V6.5a1.5 1.5 0 0 0-3 0"/><path d="M15 10V5a1.5 1.5 0 0 0-3 0v5"/><path d="M12 10V6a1.5 1.5 0 0 0-3 0v7.5"/><path d="M18 8.5a1.5 1.5 0 1 1 3 0V14a7 7 0 0 1-7 7h-1.5c-2.4 0-4-.8-5.3-2.1L4 15.7a1.7 1.7 0 0 1 2.4-2.4L9 15.5"/>'
  ),

  // Zone 1, Zone 2 & Drawer Actions
  undo: studioSvg('<path d="M9 7H4v5"/><path d="M4 12a8 8 0 1 1 2.3 5.7"/>'),
  redo: studioSvg('<path d="M15 7h5v5"/><path d="M20 12a8 8 0 1 0-2.3 5.7"/>'),
  folder: studioSvg(
    '<path d="M3.5 7.5A2 2 0 0 1 5.5 5.5H9l2 2h7.5a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-10Z"/>'
  ),
  canvasSize: studioSvg(
    '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M14.5 9.5L17 7"/><path d="M14 7h3v3"/><path d="M9.5 14.5L7 17"/><path d="M10 17H7v-3"/>'
  ),
  chevronRight: studioSvg('<path d="M9 6l6 6-6 6"/>', 13),
  save: studioSvg(
    '<path d="M5 4h11l3 3v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4Z"/><path d="M8 4v5h7V4"/><rect x="8" y="14" width="8" height="6" rx="1"/>'
  ),
  download: studioSvg(
    '<path d="M12 4v11"/><path d="M7.5 10.5L12 15l4.5-4.5"/><path d="M4 18.5v1A1.5 1.5 0 0 0 5.5 21h13a1.5 1.5 0 0 0 1.5-1.5v-1"/>'
  ),
  layers: studioSvg(
    '<path d="M12 4l8.5 4.5L12 13 3.5 8.5 12 4Z"/><path d="M3.5 12.5L12 17l8.5-4.5"/><path d="M3.5 16.5L12 21l8.5-4.5"/>'
  ),
  aiWand: studioSvg(
    '<path d="M4 20L14 10"/><path d="M15 4l.9 2.6L18.5 7.5l-2.6.9L15 11l-.9-2.6-2.6-.9 2.6-.9L15 4Z"/><path d="M19 13l.5 1.5L21 15l-1.5.5L19 17l-.5-1.5L17 15l1.5-.5L19 13Z"/>'
  ),
  settings: studioSvg(
    '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>'
  ),
  expand: studioSvg(
    '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>'
  ),
  compress: studioSvg(
    '<polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/>'
  ),
  swap: studioSvg('<path d="M7 10l-3 3 3 3"/><path d="M4 13h12"/><path d="M17 14l3-3-3-3"/><path d="M20 11H8"/>', 12),
  fitView: studioSvg(
    '<path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9"/><path d="M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9"/><path d="M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15"/><path d="M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15"/>',
    14
  ),
  close: studioSvg('<path d="M18 6L6 18"/><path d="M6 6l12 12"/>', 14),
  check: studioSvg('<path d="M20 6L9 17l-5-5"/>', 14),
  info: studioSvg('<circle cx="12" cy="12" r="9"/><path d="M12 16v-4"/><circle cx="12" cy="8.25" r="0.8" fill="currentColor" stroke="none"/>', 15),
  alertTriangle: studioSvg(
    '<path d="M10.3 3.9L2.5 18a1.8 1.8 0 0 0 1.6 2.7h15.8a1.8 1.8 0 0 0 1.6-2.7L13.7 3.9a1.9 1.9 0 0 0-3.4 0Z"/><path d="M12 9.5v4.5"/><circle cx="12" cy="17" r="0.9" fill="currentColor" stroke="none"/>',
    16
  ),
  alertOctagon: studioSvg(
    '<polygon points="7.86 2.5 16.14 2.5 21.5 7.86 21.5 16.14 16.14 21.5 7.86 21.5 2.5 16.14 2.5 7.86 7.86 2.5"/><path d="M12 8v5"/><circle cx="12" cy="16.5" r="0.9" fill="currentColor" stroke="none"/>',
    28
  ),
  fileMissing: studioSvg(
    '<path d="M14.5 2.5H6.5a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7.5L14.5 2.5Z"/><path d="M14 2.5V8h5.5"/><path d="M9.5 12.5l5 5"/><path d="M14.5 12.5l-5 5"/>',
    22
  ),

  // Layer Panel Controls
  plus: studioSvg('<path d="M12 5v14"/><path d="M5 12h14"/>', 14),
  duplicate: studioSvg(
    '<rect width="12" height="12" x="9" y="9" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    14
  ),
  mergeDown: studioSvg('<path d="M12 3v12"/><path d="M7.5 10.5L12 15l4.5-4.5"/><path d="M4 20h16"/>', 14),
  trash: studioSvg(
    '<path d="M3.5 6h17"/><path d="M18.5 6v13a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2V6"/><path d="M8.5 6V4a1.5 1.5 0 0 1 1.5-1.5h4A1.5 1.5 0 0 1 15.5 4v2"/>',
    14
  ),
  chevronUp: studioSvg('<path d="M18 15l-6-6-6 6"/>', 13),
  chevronDown: studioSvg('<path d="M6 9l6 6 6-6"/>', 13),
  eye: studioSvg('<path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12s-3.5 6.5-9.5 6.5S2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.8"/>', 14),
  eyeOff: studioSvg(
    '<path d="M9.9 9.9a3 3 0 1 0 4.2 4.2"/><path d="M10.7 5.2A10 10 0 0 1 12 5c6 0 9.5 7 9.5 7a13 13 0 0 1-1.7 2.6"/><path d="M6.6 6.6A13 13 0 0 0 2.5 12s3.5 7 9.5 7a9.7 9.7 0 0 0 5.3-1.6"/><path d="M3 3l18 18"/>',
    14
  ),
  lock: studioSvg('<rect width="16" height="10" x="4" y="11" rx="2"/><path d="M8 11V7.5a4 4 0 0 1 8 0V11"/>', 13),
  unlock: studioSvg('<rect width="16" height="10" x="4" y="11" rx="2"/><path d="M8 11V7.5a4 4 0 0 1 7.8-1"/>', 13),

  // Zone 4 Unified Agent Dock
  attach: studioSvg(
    '<path d="M20.5 11.2l-8.4 8.4a5.2 5.2 0 0 1-7.4-7.4l8.4-8.4a3.5 3.5 0 0 1 5 5l-8.4 8.4a1.8 1.8 0 0 1-2.5-2.5l7.7-7.7"/>',
    14
  ),
  sendUp: studioSvg('<path d="M12 19V5"/><path d="M6 11l6-6 6 6"/>', 14),
  frameCap: studioSvg('<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="9" cy="10" r="1.5"/><path d="M20.5 15.5l-4.5-4.5-6.5 6.5"/>', 14),

  // AI Refine Presets (bespoke 24x24 1.75px strokes)
  presetNotes: studioSvg('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5Z"/>', 13),
  presetWater: studioSvg('<path d="M12 3l5.5 5.8a7.8 7.8 0 1 1-11 0L12 3Z"/>', 13),
  presetConcept: studioSvg('<path d="M8 3.5l4 7.5 4.5-4.5 5 14H2.5l5.5-17Z"/>', 13),
  presetVector: studioSvg('<polygon points="12 3 20 8 12 13 4 8 12 3"/><path d="M4 13l8 5 8-5"/><path d="M4 17.5l8 4.5 8-4.5"/>', 13),
  presetPixel: studioSvg('<rect x="3.5" y="3.5" width="7" height="7" rx="1"/><rect x="13.5" y="3.5" width="7" height="7" rx="1"/><rect x="13.5" y="13.5" width="7" height="7" rx="1"/><rect x="3.5" y="13.5" width="7" height="7" rx="1"/>', 13),
  presetClay: studioSvg('<path d="M20.5 16V8a2 2 0 0 0-1-1.7l-6.5-3.8a2 2 0 0 0-2 0L4.5 6.3a2 2 0 0 0-1 1.7v8a2 2 0 0 0 1 1.7l6.5 3.8a2 2 0 0 0 2 0l6.5-3.8a2 2 0 0 0 1-1.7Z"/><path d="M3.8 7.2L12 12l8.2-4.8"/><path d="M12 21.8V12"/>', 13),
  presetAnime: studioSvg('<polygon points="12 2.8 14.9 8.6 21.3 9.5 16.6 14 17.7 20.4 12 17.4 6.3 20.4 7.4 14 2.7 9.5 9.1 8.6 12 2.8"/>', 13),
} as const;
