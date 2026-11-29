// SPDX-License-Identifier: AGPL-3.0-or-later

import { createContext, untrack } from 'svelte';
import { fetchConfig, type AppConfig } from './api.js';
import { AccountPreferences } from './account-preferences.svelte.js';
import { BrowserPreferences } from './browser-preferences.svelte.js';
import {
  preferenceFields,
  preferenceCapability,
  isPreferenceValue,
  preferenceKeys,
  type PreferenceChanges,
  type PreferenceKey,
  type PreferenceValue,
} from './preferences.js';

function storedChoices(storage: AccountPreferences | BrowserPreferences) {
  return preferenceKeys.flatMap((key) => {
    const choice = storage.read(key);
    return choice?.value === undefined
      ? []
      : [{ key, value: choice.value, ambiguous: choice.ambiguous }];
  });
}

class Preferences {
  private browser = new BrowserPreferences();
  private verification = $state<'ready' | 'suspended' | 'checking' | 'error'>('ready');
  private generation = 0;
  private userId = $derived.by(() => {
    const config = this.config();
    if (config?.authMode !== 'user' || !config.authenticated) return null;
    const id = config.userId ?? 0;
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  });
  private account = $derived(this.userId === null ? null : new AccountPreferences(this.userId));
  private storage = $derived.by(() =>
    this.verification === 'ready' && this.config() ? (this.account ?? this.browser) : null,
  );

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
    if (this.verification === 'error') return 'identity-error';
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
      available: preferenceCapability(key)?.available(this.config()) ?? true,
      defaultValue,
      overridden: value !== undefined,
    } as const;
  }

  /** Keep the last value during identity checks. With requireLoaded, failed reads hide it until retry. */
  observeValue<K extends PreferenceKey>(key: K, { requireLoaded = false } = {}) {
    let applied = $state.raw<{ owner: AccountPreferences | null; value: PreferenceValue<K> }>();
    $effect.pre(() => {
      const status = this.status;
      if (requireLoaded && (status === 'load-error' || status === 'identity-error')) {
        applied = undefined;
      } else if (status !== 'loading') {
        applied = { owner: this.account, value: this.read(key).value };
      }
    });
    return () => (applied?.owner === this.account ? applied.value : undefined);
  }

  canEdit(key: PreferenceKey) {
    const field = preferenceFields[key];
    return (
      this.editable &&
      this.read(key).available &&
      (!('enabledBy' in field) || this.read(field.enabledBy).value === true)
    );
  }

  set<K extends PreferenceKey>(key: K, value: PreferenceValue<K>) {
    this.storage?.write(key, value);
  }

  reset(key: PreferenceKey) {
    this.storage?.write(key, null);
  }

  get browserCopyChoices() {
    const account = this.account;
    if (!account || this.status !== 'ready') return [];
    return storedChoices(this.browser).flatMap((choice) => {
      const current = account.read(choice.key).value;
      return choice.value === current
        ? []
        : [{ ...choice, preselected: current === undefined && !choice.ambiguous }];
    });
  }

  get exportChoices() {
    const storage = this.storage;
    if (storage && this.status === 'ready') return storedChoices(storage);
  }

  previewBrowserCopy() {
    const account = this.account;
    const choices = this.browserCopyChoices;
    if (!account || !choices.length) return;
    return {
      choices,
      isCurrent: () => this.account === account,
      apply: (selection: PreferenceChanges) => {
        if (this.storage !== account || this.status !== 'ready') return false;
        const changes: PreferenceChanges = {};
        for (const { key, value } of choices) {
          const current = account.read(key).value ?? null;
          if (selection[key] === current && current !== value) changes[key] = value;
        }
        if (!Object.keys(changes).length) return false;
        account.writeChanges(changes);
        return true;
      },
    };
  }

  select<K extends PreferenceKey>(key: K, value: string) {
    if (value === '') this.reset(key);
    else if (isPreferenceValue(key, value)) this.set(key, value);
  }

  retry() {
    if (this.verification === 'error') void this.refreshIdentity();
    else if (this.verification === 'ready') this.account?.retry();
  }

  get conflicts() {
    return this.verification === 'ready' ? (this.account?.conflicts ?? []) : [];
  }

  resolve(key: PreferenceKey, choice: 'local' | 'saved') {
    if (this.verification === 'ready') this.account?.resolve(key, choice === 'local');
  }

  suspend() {
    this.generation++;
    this.verification = 'suspended';
    this.account?.pause();
  }

  async refreshIdentity() {
    if (this.verification === 'checking' || (!this.config() && this.verification === 'ready'))
      return;
    const generation = ++this.generation;
    const previous = this.account;
    this.verification = 'checking';
    previous?.pause();
    try {
      const current = await fetchConfig({ fresh: true });
      if (generation !== this.generation) return;
      if (current !== this.config()) throw new Error('Configuration request was superseded');
      this.verification = 'ready';
      // A new identity gets its own adapter and initial read through the layout context.
      if (previous === this.account) void previous?.load();
    } catch {
      if (generation === this.generation) this.verification = 'error';
    }
  }
}

export type PreferencePreview = NonNullable<ReturnType<Preferences['previewBrowserCopy']>>;
const [getPreferences, setPreferences] = createContext<Preferences>();
export { getPreferences };

export function providePreferences(config: () => AppConfig | null) {
  const preferences = new Preferences(config);
  setPreferences(preferences);
  return preferences;
}
