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

let nextHintId = 0;

/**
 * Progressive enhancement for toolbar roving focus: keeps native
 * `focusgroup="toolbar wrap"` / `focusgroup="toolbar wrap block"` in markup,
 * and installs a minimal roving-tabindex fallback ONLY when native focusgroup
 * is not supported by the browser.
 */
export function installToolbarFocusgroupFallback(root: ParentNode = document): void {
  if (typeof HTMLElement === 'undefined' || 'focusGroup' in HTMLElement.prototype) {
    return;
  }

  const toolbars = root.querySelectorAll<HTMLElement>('[role="toolbar"][focusgroup]');
  for (const bar of toolbars) {
    if (bar.dataset.fgFallbackBound === '1') continue;
    bar.dataset.fgFallbackBound = '1';

    const getItems = (): HTMLElement[] =>
      Array.from(bar.querySelectorAll<HTMLElement>('button:not([hidden])')).filter(
        (el) => el.style.display !== 'none'
      );

    const syncTabIndices = (activeEl?: HTMLElement | null) => {
      const items = getItems();
      if (items.length === 0) return;
      const target =
        activeEl && items.includes(activeEl)
          ? activeEl
          : items.find((el) => el.getAttribute('aria-pressed') === 'true') || items[0];
      for (const item of items) {
        item.tabIndex = item === target ? 0 : -1;
      }
    };

    syncTabIndices();

    bar.addEventListener('focusin', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      const items = getItems();
      if (items.includes(target)) {
        syncTabIndices(target);
      }
    });

    bar.addEventListener('keydown', (e) => {
      const items = getItems();
      if (items.length === 0) return;
      const current = document.activeElement as HTMLElement | null;
      const currentIdx = current ? items.indexOf(current) : -1;
      if (currentIdx === -1) return;

      const vertical = bar.getAttribute('aria-orientation') === 'vertical';
      const rtl =
        typeof getComputedStyle === 'function' && getComputedStyle(bar).direction === 'rtl';

      let nextIdx = -1;
      if (vertical) {
        if (e.key === 'ArrowDown') nextIdx = (currentIdx + 1) % items.length;
        else if (e.key === 'ArrowUp') nextIdx = (currentIdx - 1 + items.length) % items.length;
      } else {
        const nextKey = rtl ? 'ArrowLeft' : 'ArrowRight';
        const prevKey = rtl ? 'ArrowRight' : 'ArrowLeft';
        if (e.key === nextKey) nextIdx = (currentIdx + 1) % items.length;
        else if (e.key === prevKey) nextIdx = (currentIdx - 1 + items.length) % items.length;
      }

      if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = items.length - 1;

      if (nextIdx !== -1) {
        e.preventDefault();
        const target = items[nextIdx];
        syncTabIndices(target);
        target.focus();
      }
    });
  }
}

/**
 * Progressively upgrade icon-button `title` tooltips to native `popover="hint"`
 * + `interestfor` + perpendicular CSS Anchor Positioning (`position-area`) ONLY
 * when the browser natively supports both interest invokers and `position-area`.
 * Removes `title` on upgrade so double tooltips never stack; elsewhere the
 * baseline `title` tooltip stays cleanly active.
 */
export function upgradeToolbarTooltips(root: ParentNode = document): void {
  if (
    typeof HTMLButtonElement === 'undefined' ||
    typeof CSS === 'undefined' ||
    !('interestForElement' in HTMLButtonElement.prototype) ||
    !CSS.supports('position-area', 'block-end')
  ) {
    return;
  }

  const buttons = root.querySelectorAll<HTMLButtonElement>('button[data-tip], [role="toolbar"] button[title]');
  for (const btn of buttons) {
    if (btn.dataset.hintUpgraded === '1') continue;
    const label = btn.dataset.tip || btn.getAttribute('title') || '';
    const kbd = btn.dataset.kbd || '';
    if (!label.trim()) continue;

    btn.dataset.hintUpgraded = '1';
    const tip = document.createElement('div');
    tip.id = `studio-hint-${++nextHintId}`;
    tip.className = 'studio-hint-popover';
    const axis = btn.dataset.axis || (btn.closest('[aria-orientation="vertical"]') ? 'inline-end' : 'block-end');
    tip.dataset.axis = axis;
    tip.setAttribute('popover', 'hint');

    const textSpan = document.createElement('span');
    textSpan.className = 'studio-hint-label';
    textSpan.textContent = label;
    tip.appendChild(textSpan);

    if (kbd) {
      const kbdEl = document.createElement('kbd');
      kbdEl.className = 'studio-hint-kbd';
      kbdEl.textContent = kbd;
      tip.appendChild(kbdEl);
    }

    // Only set role="tooltip" + aria-describedby when hint adds info beyond aria-label
    const normalizedTip = kbd ? `${label} ${kbd}`.trim().toLowerCase() : label.trim().toLowerCase();
    const accessibleName = (btn.getAttribute('aria-label') || btn.textContent || '')
      .replace(/[()]/g, '')
      .trim()
      .toLowerCase();
    if (normalizedTip !== accessibleName && !btn.hasAttribute('aria-describedby')) {
      tip.setAttribute('role', 'tooltip');
      btn.setAttribute('aria-describedby', tip.id);
    }

    btn.setAttribute('interestfor', tip.id);
    btn.removeAttribute('title');
    document.body.appendChild(tip);
  }
}

export function announceStudioStatus(message: string): void {
  const el = document.getElementById('studio-live-status');
  if (el) {
    el.textContent = '';
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        el.textContent = message;
      });
    } else {
      el.textContent = message;
    }
  }
}
