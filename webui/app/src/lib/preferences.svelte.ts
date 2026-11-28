// SPDX-License-Identifier: AGPL-3.0-or-later

import { createContext, untrack } from 'svelte';
import type { AppConfig } from './api.js';
import { AccountPreferences } from './account-preferences.svelte.js';
import { BrowserPreferences } from './browser-preferences.svelte.js';
import {
  preferenceFields,
  isPreferenceValue,
  preferenceKeys,
  type PreferenceKey,
  type PreferenceValue,
} from './preferences.js';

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

  get scope() {
    if (!this.storage) return null;
    if (this.account) return 'account';
    return preferenceKeys.every((key) => this.browser.read(key)?.temporary) ? 'tab' : 'browser';
  }

  get status() {
    return this.storage?.status ?? 'loading';
  }

  get editable() {
    return this.status === 'ready' || this.status === 'saving';
  }

  get temporary() {
    return (
      this.storage === this.browser &&
      preferenceKeys.some((key) => this.browser.read(key)?.temporary)
    );
  }

  read<K extends PreferenceKey>(key: K) {
    const choice = this.storage?.read(key);
    const defaultValue = preferenceFields[key].defaultValue(this.config()) as PreferenceValue<K>;
    const value = isPreferenceValue(key, choice?.value) ? choice.value : undefined;
    return {
      value: value ?? defaultValue,
      defaultValue,
      overridden: value !== undefined,
    } as const;
  }

  set<K extends PreferenceKey>(key: K, value: PreferenceValue<K>) {
    this.storage?.write(key, value);
  }

  reset(key: PreferenceKey) {
    this.storage?.write(key, null);
  }

  select<K extends PreferenceKey>(key: K, value: string) {
    if (value === '') this.reset(key);
    else if (isPreferenceValue(key, value)) this.set(key, value);
  }

  retry() {
    this.account?.retry();
  }
}

const [getPreferences, setPreferences] = createContext<Preferences>();
export { getPreferences };

export function providePreferences(config: () => AppConfig | null) {
  const preferences = new Preferences(config);
  setPreferences(preferences);
  return preferences;
}
