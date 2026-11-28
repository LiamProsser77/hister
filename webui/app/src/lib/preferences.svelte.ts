// SPDX-License-Identifier: AGPL-3.0-or-later

import { createContext, untrack } from 'svelte';
import type { AppConfig } from './api.js';
import { AccountPreferences } from './account-preferences.svelte.js';
import { BrowserPreferences } from './browser-preferences.svelte.js';
import { preferenceFields, type PreferenceKey, type PreferenceValue } from './preferences.js';

class Preferences {
  private browser = new BrowserPreferences();
  private userId = $derived.by(() => {
    const config = this.config();
    if (config?.authMode !== 'user' || !config.authenticated) return null;
    const id = config.userId ?? 0;
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  });
  private account = $derived(this.userId === null ? null : new AccountPreferences(this.userId));
  private storage = $derived.by(() => this.account ?? (this.config() ? this.browser : null));

  constructor(private config: () => AppConfig | null) {
    $effect(() => {
      const account = this.account;
      if (account) {
        untrack(() => void account.load());
        return () => account.close();
      }
    });
  }

  read(key: PreferenceKey) {
    const field = preferenceFields[key];
    const choice = this.storage?.read(key);
    const configured = this.config()?.[field.instanceDefault];
    return {
      value: choice?.value ?? configured ?? field.fallback,
      overridden: choice?.value !== undefined,
      temporary: choice?.temporary ?? false,
      status: this.storage?.status ?? 'loading',
    } as const;
  }

  set<K extends PreferenceKey>(key: K, value: PreferenceValue<K>) {
    this.storage?.write(key, value);
  }

  reset(key: PreferenceKey) {
    this.storage?.write(key, null);
  }

  retry() {
    this.account?.retry();
  }
}

const [getPreferences, setPreferences] = createContext<Preferences>();
export { getPreferences };

export function providePreferences(config: () => AppConfig | null) {
  setPreferences(new Preferences(config));
}
