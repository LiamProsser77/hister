// SPDX-License-Identifier: AGPL-3.0-or-later

import { onMount } from 'svelte';
import {
  isPreferenceValue,
  preferenceFields,
  preferenceKeys,
  type PreferenceChoice,
  type PreferenceKey,
  type PreferenceValue,
} from './preferences.js';

// The legacy skip flag stores the opposite of the confirmation preference.
function browserBoolean(key: PreferenceKey, value: boolean) {
  return 'invertedBrowserValue' in preferenceFields[key] ? !value : value;
}

function decodeBrowserValue(key: PreferenceKey, raw: string | null) {
  const kind = preferenceFields[key].kind;
  if (kind === 'boolean') {
    return raw === 'true' || raw === 'false' ? browserBoolean(key, raw === 'true') : undefined;
  }
  if (kind === 'number' && raw?.trim()) {
    const value = Number(raw);
    return isPreferenceValue(key, value) ? value : undefined;
  }
  return isPreferenceValue(key, raw) ? raw : undefined;
}

export class BrowserPreferences {
  readonly status = 'ready';
  private choices = $state<Partial<Record<PreferenceKey, PreferenceChoice>>>({});

  constructor() {
    onMount(() => {
      const onStorage = (event: StorageEvent) => {
        if (event.storageArea !== localStorage) return;
        for (const key of preferenceKeys) {
          if (event.key === null || event.key === preferenceFields[key].browserKey)
            this.refresh(key);
        }
      };
      window.addEventListener('storage', onStorage);
      for (const key of preferenceKeys) this.refresh(key);
      return () => window.removeEventListener('storage', onStorage);
    });
  }

  read(key: PreferenceKey) {
    return this.choices[key];
  }

  write(key: PreferenceKey, value: PreferenceValue | null) {
    const field = preferenceFields[key];
    const stored = value ?? ('resetMarker' in field ? field.resetMarker : null);
    let temporary: boolean;
    try {
      if (stored === null) localStorage.removeItem(field.browserKey);
      else {
        const encoded = typeof stored === 'boolean' ? browserBoolean(key, stored) : stored;
        localStorage.setItem(field.browserKey, String(encoded));
      }
      temporary = !(localStorage instanceof Storage);
    } catch {
      temporary = true;
    }
    this.choices[key] = { value: value ?? undefined, temporary };
  }

  private refresh(key: PreferenceKey) {
    if (this.choices[key]?.temporary) return;
    try {
      const field = preferenceFields[key];
      const raw = localStorage.getItem(field.browserKey);
      const legacy =
        raw === null && 'legacyValue' in field ? field.legacyValue(localStorage) : undefined;
      if (legacy !== undefined) {
        this.write(key, legacy);
        return;
      }
      this.choices[key] = {
        value: decodeBrowserValue(key, raw),
        temporary: !(localStorage instanceof Storage),
      };
    } catch {
      this.choices[key] = { temporary: true };
    }
  }
}
