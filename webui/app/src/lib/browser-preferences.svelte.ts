// SPDX-License-Identifier: AGPL-3.0-or-later

import { onMount } from 'svelte';
import {
  preferenceFields,
  preferenceKeys,
  type PreferenceChoice,
  type PreferenceKey,
  type PreferenceValue,
} from './preferences.js';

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
    const { browserKey } = preferenceFields[key];
    let temporary: boolean;
    try {
      if (value === null) localStorage.removeItem(browserKey);
      else localStorage.setItem(browserKey, String(value));
      temporary = !(localStorage instanceof Storage);
    } catch {
      temporary = true;
    }
    this.choices[key] = { value: value ?? undefined, temporary };
  }

  private refresh(key: PreferenceKey) {
    if (this.choices[key]?.temporary) return;
    try {
      const raw = localStorage.getItem(preferenceFields[key].browserKey);
      const value = raw === 'true' || raw === 'false' ? raw === 'true' : undefined;
      this.choices[key] = { value, temporary: !(localStorage instanceof Storage) };
    } catch {
      this.choices[key] = { temporary: true };
    }
  }
}
