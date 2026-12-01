// SPDX-License-Identifier: AGPL-3.0-or-later

import { onMount } from 'svelte';
import {
  isPreferenceValue,
  preferenceFields,
  preferenceKeys,
  type PreferenceChoice,
  type PreferenceChanges,
  type PreferenceKey,
  type PreferenceValue,
} from './preferences.js';

// The legacy skip flag stores the opposite of the confirmation preference.
function browserBoolean(key: PreferenceKey, value: boolean) {
  return 'invertedBrowserValue' in preferenceFields[key] ? !value : value;
}

// Older clients wrote some defaults on load. Remember the exact value of a deliberate edit.
function explicitChoiceKey(key: PreferenceKey) {
  return `nogon-explicit-${key}`;
}

function writeStorageValue(key: string, raw: string | null) {
  if (raw === null) localStorage.removeItem(key);
  else localStorage.setItem(key, raw);
}

function isAmbiguous(key: PreferenceKey, raw: string | null) {
  const field = preferenceFields[key];
  if (raw === null || !('legacyMayBeDefault' in field)) return false;
  if (field.legacyMayBeDefault !== true && field.legacyMayBeDefault !== raw) return false;
  try {
    return localStorage.getItem(explicitChoiceKey(key)) !== raw;
  } catch {
    return true;
  }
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
  private lastStored: Partial<Record<PreferenceKey, string | null>> = {};

  constructor() {
    onMount(() => {
      const onStorage = (event: StorageEvent) => {
        if (event.storageArea !== localStorage) return;
        for (const key of preferenceKeys) {
          const field = preferenceFields[key];
          if (
            event.key === null ||
            event.key === field.browserKey ||
            ('legacyMayBeDefault' in field && event.key === explicitChoiceKey(key))
          )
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

  writeChanges(changes: PreferenceChanges) {
    const temporary: PreferenceKey[] = [];
    for (const key of preferenceKeys) {
      const value = changes[key];
      if (value === undefined) continue;
      this.write(key, value);
      if (this.choices[key]?.temporary) temporary.push(key);
    }
    return temporary;
  }

  private write(key: PreferenceKey, value: PreferenceValue | null) {
    const field = preferenceFields[key];
    const stored = value ?? ('resetMarker' in field ? field.resetMarker : null);
    let temporary = true;
    try {
      const encoded = typeof stored === 'boolean' ? browserBoolean(key, stored) : stored;
      const raw = encoded === null ? null : String(encoded);
      writeStorageValue(field.browserKey, raw);
      this.lastStored[key] = raw;
      temporary = !(localStorage instanceof Storage);
      if ('legacyMayBeDefault' in field) writeStorageValue(explicitChoiceKey(key), raw);
    } catch {
      // If only the marker failed, the preference is still saved and future copies can ask.
    }
    this.choices[key] = { value: value ?? undefined, temporary };
  }

  refresh(key: PreferenceKey) {
    try {
      const field = preferenceFields[key];
      const raw = localStorage.getItem(field.browserKey);
      // Keep a tab-only edit until the underlying stored choice changes.
      if (this.choices[key]?.temporary && raw === this.lastStored[key]) return;
      this.lastStored[key] = raw;
      const legacy =
        raw === null && 'legacyValue' in field ? field.legacyValue(localStorage) : undefined;
      if (legacy !== undefined) {
        this.write(key, legacy);
        return;
      }
      this.choices[key] = {
        value: decodeBrowserValue(key, raw),
        ambiguous: isAmbiguous(key, raw),
        temporary: !(localStorage instanceof Storage),
      };
    } catch {
      this.choices[key] = { ...this.choices[key], temporary: true };
    }
  }
}
