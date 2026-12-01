// SPDX-License-Identifier: AGPL-3.0-or-later

import { createContext, untrack } from 'svelte';
import { toast } from '@nogon/components/ui/sonner';
import { fetchConfig, type AppConfig } from './api.js';
import { AccountPreferences } from './account-preferences.svelte.js';
import { BrowserPreferences } from './browser-preferences.svelte.js';
import {
  preferenceFields,
  preferenceCapability,
  isPreferenceValue,
  preferenceKeys,
  type PreferenceChanges,
  type PreferenceEntry,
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

const saveToastId = 'preference-save';

function showSavedToast(keys: PreferenceKey[], destination: 'in this browser' | 'to your account') {
  const subject =
    keys.length === 1 ? `“${preferenceFields[keys[0]].label}”` : `${keys.length} preferences`;
  toast.success(`Saved ${subject} ${destination}.`, { id: saveToastId });
}

class Preferences {
  private browser = new BrowserPreferences();
  private verification = $state<'ready' | 'suspended' | 'checking' | 'error'>('ready');
  private initialConfigFailed = $state(false);
  private generation = 0;
  private userId = $derived.by(() => {
    const config = this.config();
    if (config?.authMode !== 'user' || !config.authenticated) return null;
    const id = config.userId ?? 0;
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  });
  private account = $derived(
    this.userId === null
      ? null
      : new AccountPreferences(this.userId, (keys) => showSavedToast(keys, 'to your account')),
  );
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
    if (this.initialConfigFailed && !this.config()) return 'config-error';
    return this.storage?.status ?? 'loading';
  }

  get editable() {
    const storage = this.storage;
    return storage instanceof AccountPreferences ? storage.editable : storage === this.browser;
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
      temporary: choice?.temporary === true,
      saveStatus: choice?.saveStatus,
    } as const;
  }

  /** Keep the last value during identity checks. With requireLoaded, failed reads hide it until retry. */
  observeValue<K extends PreferenceKey>(key: K, { requireLoaded = false } = {}) {
    let applied = $state.raw<{ owner: AccountPreferences | null; value: PreferenceValue<K> }>();
    $effect.pre(() => {
      const status = this.status;
      if (
        requireLoaded &&
        (status === 'load-error' || status === 'identity-error' || status === 'config-error')
      ) {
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
    this.writeChanges({ [key]: value });
  }

  reset(key: PreferenceKey) {
    this.writeChanges({ [key]: null });
  }

  private writeChanges(changes: PreferenceChanges) {
    const storage = this.storage;
    if (!storage) return;
    const temporary = storage.writeChanges(changes) ?? [];
    const saved =
      storage === this.browser
        ? preferenceKeys.filter((key) => changes[key] !== undefined && !temporary.includes(key))
        : [];
    if (saved.length && !temporary.length) showSavedToast(saved, 'in this browser');
    else toast.dismiss(saveToastId);
    return { saved, temporary };
  }

  get browserCopyChoices() {
    const account = this.account;
    if (!account || this.status !== 'ready') return [];
    return storedChoices(this.browser).filter(
      (choice) => choice.value !== account.read(choice.key).value,
    );
  }

  get exportChoices() {
    const storage = this.storage;
    if (storage && this.status === 'ready') return storedChoices(storage);
  }

  previewBrowserCopy() {
    const choices = this.browserCopyChoices;
    if (choices.length) return this.prepareTransfer()?.preview(choices);
  }

  prepareTransfer() {
    const destination = this.storage;
    if (!destination || this.status !== 'ready') return;
    const isCurrent = () => (this.account ?? this.browser) === destination;
    const username = this.config()?.username;
    const destinationLabel = this.account
      ? username
        ? `your account, ${username}`
        : 'your account'
      : this.scope === 'tab'
        ? 'this tab'
        : 'this browser';
    const apply = (entries: PreferenceEntry[], selection: PreferenceChanges) => {
      if (this.storage !== destination || this.status !== 'ready') return;
      const changes: PreferenceChanges = {};
      for (const { key, value } of entries) {
        if (selection[key] === undefined) continue;
        // A different tab can write before its storage event reaches the preview.
        if (destination instanceof BrowserPreferences) destination.refresh(key);
        const current = destination.read(key);
        if (selection[key] !== (current?.value ?? null)) return;
        if (current?.value !== value || current.temporary) changes[key] = value;
      }
      if (!Object.keys(changes).length) return;
      return this.writeChanges(changes);
    };
    return {
      isCurrent,
      preview: (entries: PreferenceEntry[]): PreferencePreview => ({
        destination: destinationLabel,
        choices: entries.map((entry) => ({
          ...entry,
          preselected: destination.read(entry.key)?.value === undefined && !entry.ambiguous,
        })),
        isCurrent,
        apply: (selection) => apply(entries, selection),
      }),
    };
  }

  select<K extends PreferenceKey>(key: K, value: string) {
    if (value === '') this.reset(key);
    else if (isPreferenceValue(key, value)) this.set(key, value);
  }

  retry() {
    if (this.status === 'identity-error' || this.status === 'config-error')
      void this.refreshIdentity();
    else if (this.verification === 'ready') this.account?.retry();
  }

  get conflicts() {
    return this.verification === 'ready' ? (this.account?.conflicts ?? []) : [];
  }

  get rejections() {
    return this.verification === 'ready' ? (this.account?.rejections ?? []) : [];
  }

  discard(key: PreferenceKey) {
    if (this.verification === 'ready') this.account?.discard(key);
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
    if (this.verification === 'checking') return;
    // Share the initial configuration request with the route. Recheck the server on retry or resume.
    const hasConfig = this.config() !== null;
    const fresh = hasConfig || this.initialConfigFailed || this.verification !== 'ready';
    this.initialConfigFailed = false;
    const generation = ++this.generation;
    const previous = this.account;
    this.verification = 'checking';
    previous?.pause();
    try {
      const current = await fetchConfig({ fresh });
      if (generation !== this.generation) return;
      if (current !== this.config()) throw new Error('Configuration request was superseded');
      this.verification = 'ready';
      // A new identity gets its own adapter and initial read through the layout context.
      if (previous === this.account) void previous?.load();
    } catch {
      if (generation !== this.generation) return;
      // Another route can recover the first configuration. A failed recheck must keep existing edits paused.
      this.initialConfigFailed = !hasConfig;
      this.verification = hasConfig ? 'error' : 'ready';
    }
  }
}

export interface PreferencePreview {
  destination: string;
  choices: (PreferenceEntry & { preselected: boolean })[];
  isCurrent(): boolean;
  apply(
    selection: PreferenceChanges,
  ): { saved: PreferenceKey[]; temporary: PreferenceKey[] } | undefined;
}
const [getPreferences, setPreferences] = createContext<Preferences>();
export { getPreferences };

export function providePreferences(config: () => AppConfig | null) {
  const preferences = new Preferences(config);
  setPreferences(preferences);
  return preferences;
}
