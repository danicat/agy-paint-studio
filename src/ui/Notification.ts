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

import { announceStudioStatus } from './a11y.ts';
import { ICONS } from './icons.ts';

export interface FileNotFoundOptions {
  displayName: string;
  filePath: string;
  onOpenBlankCanvas: () => void;
}

export class NotificationManager {
  private static container: HTMLElement | null = null;
  private static pendingTimers: Set<ReturnType<typeof setTimeout>> = new Set();

  private static getContainer(): HTMLElement {
    if (!this.container) {
      this.container = document.createElement('div');
      this.container.className = 'notification-container';
      this.container.setAttribute('role', 'region');
      this.container.setAttribute('aria-label', 'Notifications');
      document.body.appendChild(this.container);
    }
    return this.container;
  }

  public static show(
    message: string,
    type: 'info' | 'success' | 'error' = 'info',
    duration = 4000,
    detail?: string
  ): void {
    const container = this.getContainer();

    const toast = document.createElement('div');
    toast.className = `notification-toast toast-${type}`;
    toast.setAttribute('role', type === 'error' ? 'alert' : 'status');

    const icon = document.createElement('span');
    icon.className = 'toast-icon';
    if (type === 'success') icon.innerHTML = ICONS.check;
    else if (type === 'error') icon.innerHTML = ICONS.alertTriangle;
    else icon.innerHTML = ICONS.info;

    const content = document.createElement('div');
    content.className = 'toast-message';

    const titleEl = document.createElement('div');
    titleEl.className = 'toast-title';
    titleEl.textContent = message;
    content.appendChild(titleEl);

    if (detail) {
      const detailEl = document.createElement('pre');
      detailEl.className = 'toast-detail';
      detailEl.textContent = detail;
      content.appendChild(detailEl);
    }

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'toast-close';
    closeBtn.innerHTML = ICONS.close;
    closeBtn.title = 'Dismiss';
    closeBtn.setAttribute('aria-label', 'Dismiss notification');
    closeBtn.onclick = () => toast.remove();

    toast.appendChild(icon);
    toast.appendChild(content);
    toast.appendChild(closeBtn);

    container.appendChild(toast);
    announceStudioStatus(detail ? `${message}: ${detail}` : message);

    // Fail-fast rule: Errors stay visible until explicitly dismissed by user
    if (duration > 0) {
      const fadeTimer = setTimeout(() => {
        this.pendingTimers.delete(fadeTimer);
        toast.classList.add('toast-fade-out');
        const removeTimer = setTimeout(() => {
          this.pendingTimers.delete(removeTimer);
          toast.remove();
        }, 250);
        this.pendingTimers.add(removeTimer);
      }, duration);
      this.pendingTimers.add(fadeTimer);
    }
  }

  public static error(message: string, detail?: string): void {
    console.error('[NotificationManager Error]', message, detail || '');
    this.show(message, 'error', 0, detail);
  }

  public static success(message: string): void {
    this.show(message, 'success', 3500);
  }

  public static info(message: string, duration = 3000): void {
    this.show(message, 'info', duration);
  }

  public static clearToasts(): void {
    for (const timer of this.pendingTimers) {
      clearTimeout(timer);
    }
    this.pendingTimers.clear();
    if (this.container) {
      this.container.textContent = '';
    }
  }

  public static fileNotFound(options: FileNotFoundOptions): void {
    console.warn('[Paint Studio] File not found:', options.filePath);

    this.clearToasts();

    document.getElementById('fatal-error-overlay')?.remove();
    document.getElementById('file-not-found-overlay')?.remove();

    const overlay = document.createElement('div');
    overlay.id = 'file-not-found-overlay';
    overlay.className = 'modal-overlay file-not-found-overlay';
    overlay.setAttribute('role', 'alertdialog');
    overlay.setAttribute('aria-modal', 'true');

    const card = document.createElement('div');
    card.className = 'file-not-found-card';

    const iconEl = document.createElement('div');
    iconEl.className = 'file-not-found-icon';
    iconEl.innerHTML = ICONS.fileMissing;

    const headingEl = document.createElement('h2');
    headingEl.className = 'file-not-found-title';
    headingEl.textContent = 'File Not Found';

    const descEl = document.createElement('p');
    descEl.className = 'file-not-found-desc';
    descEl.textContent = `"${options.displayName}" no longer exists at this location. It may have been moved, renamed, or cleaned up after a temporary task.`;

    const pathEl = document.createElement('pre');
    pathEl.className = 'file-not-found-path';
    pathEl.textContent = options.filePath;

    const actionsEl = document.createElement('div');
    actionsEl.className = 'file-not-found-actions';

    const blankBtn = document.createElement('button');
    blankBtn.id = 'file-not-found-blank-btn';
    blankBtn.type = 'button';
    blankBtn.className = 'btn btn-primary';
    blankBtn.textContent = 'Open Blank Canvas';

    let dismissed = false;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        openBlank();
      }
    };

    const openBlank = () => {
      if (dismissed) return;
      dismissed = true;
      window.removeEventListener('keydown', onKeyDown);
      overlay.remove();
      options.onOpenBlankCanvas();
    };

    blankBtn.addEventListener('click', openBlank);
    window.addEventListener('keydown', onKeyDown);

    actionsEl.appendChild(blankBtn);
    card.appendChild(iconEl);
    card.appendChild(headingEl);
    card.appendChild(descEl);
    card.appendChild(pathEl);
    card.appendChild(actionsEl);
    overlay.appendChild(card);

    document.body.appendChild(overlay);
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => blankBtn.focus());
    }
  }

  public static fatal(title: string, error: unknown, context?: string): void {
    console.error('[FATAL]', title, error, context ?? '');

    this.clearToasts();

    document.getElementById('fatal-error-overlay')?.remove();
    document.getElementById('file-not-found-overlay')?.remove();

    const overlay = document.createElement('div');
    overlay.id = 'fatal-error-overlay';
    overlay.className = 'modal-overlay fatal-error-overlay';
    overlay.setAttribute('role', 'alertdialog');
    overlay.setAttribute('aria-modal', 'true');

    const errorMessage =
      error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    const errorStack = error instanceof Error && error.stack ? error.stack : '';

    const iconEl = document.createElement('div');
    iconEl.className = 'fatal-error-icon';
    iconEl.innerHTML = ICONS.alertOctagon;

    const headingEl = document.createElement('h2');
    headingEl.className = 'fatal-error-title';
    headingEl.textContent = title;

    const descEl = document.createElement('p');
    descEl.className = 'fatal-error-desc';
    descEl.textContent =
      'A critical error occurred in Paint Studio. The app has failed fast to prevent data corruption.';

    overlay.appendChild(iconEl);
    overlay.appendChild(headingEl);
    overlay.appendChild(descEl);

    if (context) {
      const contextEl = document.createElement('div');
      contextEl.className = 'fatal-error-context';
      contextEl.textContent = `Context: ${context}`;
      overlay.appendChild(contextEl);
    }

    const preEl = document.createElement('pre');
    preEl.className = 'fatal-error-pre';
    const normalizedStack =
      errorStack && errorStack.startsWith(errorMessage)
        ? errorStack.slice(errorMessage.length).replace(/^\r?\n/, '')
        : errorStack;
    const detailLines = [
      context ? `[Context] ${context}` : '',
      errorMessage,
      normalizedStack && normalizedStack !== errorMessage ? normalizedStack : '',
    ].filter(Boolean);
    preEl.textContent = detailLines.join('\n\n');
    overlay.appendChild(preEl);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cleanup();
      }
    };

    const cleanup = () => {
      window.removeEventListener('keydown', onKeyDown);
      overlay.remove();
    };

    window.addEventListener('keydown', onKeyDown);

    const actionsEl = document.createElement('div');
    actionsEl.className = 'fatal-error-actions';

    const reloadBtn = document.createElement('button');
    reloadBtn.type = 'button';
    reloadBtn.className = 'btn fatal-reload-btn';
    reloadBtn.textContent = 'Reload Application';
    reloadBtn.addEventListener('click', () => {
      window.location.reload();
    });

    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'btn btn-outline';
    dismissBtn.textContent = 'Dismiss (Esc)';
    dismissBtn.addEventListener('click', () => {
      cleanup();
    });

    actionsEl.appendChild(reloadBtn);
    actionsEl.appendChild(dismissBtn);
    overlay.appendChild(actionsEl);

    document.body.appendChild(overlay);
  }
}
