// SPDX-License-Identifier: AGPL-3.0-or-later

import {
  fetchSettingsResponse,
  settingsRequest,
  SettingsError,
  type SettingField,
  type SettingsDraft,
  type SettingsReview,
  type PendingAccess,
} from './settings.js';

interface SettingsValidation {
  revision: string;
  review?: SettingsReview;
  requires_confirmation?: boolean;
}

type SaveState =
  | { phase: 'validating' | 'applying' | 'saved' }
  | {
      phase: 'review';
      details: SettingsReview;
      confirm: (current: SettingsDraft) => void;
      reject: (reason: unknown) => void;
    };

export interface AccessConfirmation {
  destination: string;
  initial?: PendingAccess;
  warning?: string;
}

/** One save owns its draft and acknowledgment until the page leaves or the server replies. */
export class SettingsSave {
  private readonly lifetime = new AbortController();
  readonly signal = this.lifetime.signal;
  private state = $state.raw<SaveState>({ phase: 'validating' });
  readonly result: Promise<AccessConfirmation | null>;

  constructor(
    draft: SettingsDraft,
    fields: SettingField[],
    private readonly uninterrupted: boolean,
    currentAddress: string,
  ) {
    this.result = this.submit(draft, fields, currentAddress);
  }

  get phase() {
    return this.state.phase;
  }

  get review() {
    return this.state.phase === 'review' ? this.state.details : null;
  }

  get message() {
    switch (this.phase) {
      case 'validating':
        return 'Validating settings…';
      case 'review':
        return 'Review the sensitive changes before applying this draft.';
      case 'applying':
        return this.uninterrupted
          ? 'Applying settings…'
          : 'Applying settings. Service may be briefly interrupted…';
      case 'saved':
        return this.uninterrupted
          ? 'Reading active settings…'
          : 'Reconnecting and reading active settings…';
    }
  }

  get submitted() {
    return this.phase === 'applying' || this.phase === 'saved';
  }

  confirm(draft: SettingsDraft) {
    if (this.state.phase === 'review') this.state.confirm(draft);
  }

  cancel() {
    this.lifetime.abort();
    if (this.state.phase === 'review') this.state.reject(this.signal.reason);
  }

  private async submit(
    draft: SettingsDraft,
    fields: SettingField[],
    currentAddress: string,
  ): Promise<AccessConfirmation | null> {
    const { signal } = this;
    const review = await readSettingsReview(draft, fields, signal);
    signal.throwIfAborted();
    if (review) {
      const current = await new Promise<SettingsDraft>((confirm, reject) => {
        this.state = { phase: 'review', details: review, confirm, reject };
      });
      signal.throwIfAborted();
      if (JSON.stringify(draft) !== JSON.stringify(current))
        throw new SettingsError(
          422,
          'draft_changed',
          'The draft changed. Save and apply again to review the current changes.',
        );
    }

    // Once dispatched, an apply can commit even if the user leaves.
    this.state = { phase: 'applying' };
    try {
      const pending = await applySettings(draft, review);
      signal.throwIfAborted();
      if (pending) return { destination: pending.destination_url, initial: pending };
      this.state = { phase: 'saved' };
      return null;
    } catch (error) {
      signal.throwIfAborted();
      if (review?.mode === 'access' && !(error instanceof SettingsError))
        return {
          destination: review.destination_url ?? currentAddress,
          warning:
            'Nogon could not confirm whether the access change was applied. Check the pending change at the reviewed address. Unconfirmed changes roll back after two minutes.',
        };
      throw error;
    }
  }
}

async function applySettings(
  draft: SettingsDraft,
  review?: SettingsReview,
): Promise<PendingAccess | null> {
  const { status, body } = await fetchSettingsResponse(
    '/apply',
    review ? { ...draft, acknowledgment: review.acknowledgment } : draft,
  );
  if (status === 200 && body?.saved === true && review?.mode !== 'access') return null;
  if (
    status === 202 &&
    typeof body?.revision === 'string' &&
    body.revision.trim() &&
    typeof body.deadline === 'string' &&
    Number.isFinite(Date.parse(body.deadline)) &&
    typeof body.destination_url === 'string' &&
    body.destination_url.trim()
  )
    return body;
  throw new Error('Unconfirmed settings save');
}

async function readSettingsReview(
  draft: SettingsDraft,
  fields: SettingField[],
  signal: AbortSignal,
): Promise<SettingsReview | undefined> {
  const validation = await settingsRequest<SettingsValidation>('/validate', draft, signal);
  if (validation.revision !== draft.revision)
    throw new SettingsError(
      409,
      'stale_revision',
      'The server validated a different settings revision. No changes were applied.',
    );
  if (validation.review) {
    const review = validation.review;
    if (!review.acknowledgment || !review.changes?.length || !review.consequences?.length)
      throw new SettingsError(
        422,
        'invalid_review',
        'The server did not provide a complete review. No changes were applied.',
      );
    return review;
  }
  if (validation.requires_confirmation === false) return;
  if (
    validation.requires_confirmation === true ||
    draft.edits.some((edit) =>
      fields.some((field) => field.path === edit.path && field.requires_confirmation),
    )
  )
    throw new SettingsError(
      422,
      'review_required',
      'The server did not provide a sensitive change review. No changes were applied.',
    );
}
