// SPDX-License-Identifier: AGPL-3.0-or-later

import type { AppConfig } from './api.js';

type BooleanConfigKey = {
  [Key in keyof AppConfig]-?: AppConfig[Key] extends boolean | undefined ? Key : never;
}[keyof AppConfig];

interface BooleanPreferenceField {
  kind: 'boolean';
  label: string;
  group: string;
  instanceDefault: BooleanConfigKey;
  fallback: boolean;
  browserKey: string;
}

export const preferenceFields = {
  showSuggestions: {
    kind: 'boolean',
    label: 'Show suggestions',
    group: 'search',
    instanceDefault: 'showSuggestions',
    fallback: false,
    browserKey: 'hister-show-suggestions',
  },
} as const satisfies Record<string, BooleanPreferenceField>;

export type PreferenceKey = keyof typeof preferenceFields;

/** A patch may reset any known preference to its inherited value with null. */
export function isPreferenceChange(key: string, value: unknown): boolean {
  if (!Object.hasOwn(preferenceFields, key)) return false;
  return value === null || typeof value === preferenceFields[key as PreferenceKey].kind;
}

const keys = Object.keys(preferenceFields) as PreferenceKey[];

export interface BrowserPreference {
  value?: boolean;
  temporary: boolean;
}

export const browserPreferences = {
  read(key: PreferenceKey): BrowserPreference {
    try {
      const raw = localStorage.getItem(preferenceFields[key].browserKey);
      const value = raw === 'true' || raw === 'false' ? raw === 'true' : undefined;
      return { value, temporary: !(localStorage instanceof Storage) };
    } catch {
      return { temporary: true };
    }
  },

  write(key: PreferenceKey, value: boolean | undefined): BrowserPreference {
    const { browserKey } = preferenceFields[key];
    try {
      if (value === undefined) localStorage.removeItem(browserKey);
      else localStorage.setItem(browserKey, String(value));
      return { value, temporary: !(localStorage instanceof Storage) };
    } catch {
      return { value, temporary: true };
    }
  },

  subscribe(refresh: (key: PreferenceKey) => void) {
    function onStorage(event: StorageEvent) {
      if (event.storageArea !== localStorage) return;
      for (const key of keys) {
        if (event.key === null || event.key === preferenceFields[key].browserKey) refresh(key);
      }
    }

    window.addEventListener('storage', onStorage);
    for (const key of keys) refresh(key);
    return () => window.removeEventListener('storage', onStorage);
  },
};
