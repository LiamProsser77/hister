// SPDX-License-Identifier: AGPL-3.0-or-later

import { apiFetch } from './api.js';
import {
  isPreferenceChange,
  preferenceFields,
  type PreferenceChoice,
  type PreferenceKey,
  type PreferenceValue,
} from './preferences.js';

type Overrides = Partial<Record<PreferenceKey, PreferenceValue>>;
type Changes = Partial<Record<PreferenceKey, PreferenceValue | null>>;
type Snapshot = { revision: string; overrides: Overrides };
type Status = 'loading' | 'ready' | 'saving' | 'load-error' | 'save-error' | 'conflict';

function readOverrides(raw: unknown): Overrides {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new Error('Invalid account preference overrides');
  const overrides: Overrides = {};
  for (const [key, value] of Object.entries(raw)) {
    // A newer server can return fields this client does not edit.
    if (!Object.hasOwn(preferenceFields, key)) continue;
    if (!isPreferenceChange(key, value) || value === null)
      throw new Error('Invalid preference value');
    overrides[key as PreferenceKey] = value;
  }
  return overrides;
}

/** Each account owns its snapshot, pending edits and requests until the identity changes. */
export class AccountPreferences {
  status = $state<Status>('loading');
  private snapshot = $state.raw<Snapshot | null>(null);
  private pending = $state.raw<Changes>({});
  private readonly lifetime = new AbortController();

  constructor(private readonly userId: number) {}

  private async request(patch?: { revision: string; changes: Changes }): Promise<Snapshot> {
    const options = patch
      ? {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        }
      : {};
    const response = await apiFetch('/preferences', {
      ...options,
      redirectOnForbidden: false,
      signal: this.lifetime.signal,
    });
    if (!response.ok)
      throw new Error('Account preferences request failed', { cause: response.status });
    const body = await response.json();
    if (body?.user_id !== this.userId || typeof body.revision !== 'string' || !body.revision) {
      throw new Error('Invalid account preference snapshot');
    }
    return { revision: body.revision, overrides: readOverrides(body.overrides) };
  }

  async load() {
    this.status = 'loading';
    try {
      const snapshot = await this.request();
      if (this.lifetime.signal.aborted) return;
      this.snapshot = snapshot;
      this.pending = {};
      this.status = 'ready';
    } catch {
      if (!this.lifetime.signal.aborted) this.status = 'load-error';
    }
  }

  read(key: PreferenceKey): PreferenceChoice {
    const value = Object.hasOwn(this.pending, key)
      ? this.pending[key]
      : this.snapshot?.overrides[key];
    return { value: value ?? undefined, temporary: false };
  }

  write(key: PreferenceKey, value: PreferenceValue | null) {
    if (this.status !== 'ready' && this.status !== 'saving') return;
    this.pending = { ...this.pending, [key]: value };
    if (this.status === 'ready') void this.save();
  }

  private async save() {
    if (!this.snapshot || this.lifetime.signal.aborted) return;
    const sent = this.pending;
    this.status = 'saving';
    try {
      const snapshot = await this.request({ revision: this.snapshot.revision, changes: sent });
      if (this.lifetime.signal.aborted) return;
      this.snapshot = snapshot;
      const remaining = { ...this.pending };
      for (const key of Object.keys(sent) as PreferenceKey[]) {
        if (remaining[key] === sent[key]) delete remaining[key];
      }
      this.pending = remaining;
      this.status = 'ready';
      if (Object.keys(remaining).length) void this.save();
    } catch (error) {
      if (this.lifetime.signal.aborted) return;
      this.status = error instanceof Error && error.cause === 409 ? 'conflict' : 'save-error';
    }
  }

  retry() {
    if (this.status === 'save-error') void this.save();
    else if (this.status === 'load-error' || this.status === 'conflict') void this.load();
  }

  close() {
    this.lifetime.abort();
  }
}
