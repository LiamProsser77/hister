// SPDX-License-Identifier: AGPL-3.0-or-later

import { createContext, onMount } from 'svelte';
import type { AppConfig } from './api.js';
import {
  browserPreferences,
  preferenceFields,
  type BrowserPreference,
  type PreferenceKey,
} from './preferences.js';

class Preferences {
  private choices = $state<Partial<Record<PreferenceKey, BrowserPreference>>>({});

  constructor(private config: () => AppConfig | null) {
    onMount(() =>
      browserPreferences.subscribe((key) => {
        if (!this.choices[key]?.temporary) this.choices[key] = browserPreferences.read(key);
      }),
    );
  }

  read(key: PreferenceKey) {
    const field = preferenceFields[key];
    const choice = this.choices[key];
    const configured = this.config()?.[field.instanceDefault];
    return {
      value: choice?.value ?? configured ?? field.fallback,
      overridden: choice?.value !== undefined,
      temporary: choice?.temporary ?? false,
    };
  }

  set(key: PreferenceKey, value: boolean) {
    this.choices[key] = browserPreferences.write(key, value);
  }

  reset(key: PreferenceKey) {
    this.choices[key] = browserPreferences.write(key, undefined);
  }
}

const [getPreferences, setPreferences] = createContext<Preferences>();
export { getPreferences };

export function providePreferences(config: () => AppConfig | null) {
  setPreferences(new Preferences(config));
}
