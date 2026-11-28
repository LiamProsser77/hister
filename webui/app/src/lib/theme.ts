// SPDX-License-Identifier: AGPL-3.0-or-later

import type { AppConfig } from './api.js';

export const themeOptions = [
  { value: 'system', label: 'Use device theme' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
] as const;

export function defaultTheme(config: AppConfig | null) {
  const scheme = config?.colorScheme;
  return scheme === 'light' || scheme === 'dark' ? scheme : 'system';
}

export function legacyTheme(storage: Storage) {
  const mode = storage.getItem('mode-watcher-mode');
  return mode === 'light' || mode === 'dark' ? mode : undefined;
}
