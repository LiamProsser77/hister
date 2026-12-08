// SPDX-License-Identifier: AGPL-3.0-or-later
import { apiFetch } from '#lib/api.js';

export interface SettingCondition {
  any_of: string[];
  values?: string[];
}

// Keep the supported shapes aligned with config.SettingSchema.ValidateDefinition.
// HTTP responses still need the runtime checks in supportsControl before editing.
export type SettingSchema =
  | ({
      type: 'string';
      collection: 'none';
      max_length?: number;
      min_length?: number;
    } & (
      | { control: 'text'; sensitivity: 'none' }
      | {
          control: 'select';
          sensitivity: 'none';
          choices: string[];
          choice_labels?: Record<string, string>;
        }
      | { control: 'secret'; sensitivity: 'secret' }
      | { control: 'url'; sensitivity: 'none' | 'url' }
    ))
  | { type: 'boolean'; control: 'switch'; collection: 'none'; sensitivity: 'none' }
  | {
      type: 'integer' | 'number';
      control: 'number';
      collection: 'none';
      sensitivity: 'none';
      unit?: string;
      min?: number;
      max?: number;
    }
  | {
      type: 'list';
      control: 'list';
      collection: 'replace';
      sensitivity: 'none' | 'mixed' | 'secret';
      max_items?: number;
      items: SettingSchema;
    }
  | {
      type: 'dictionary';
      control: 'dictionary';
      collection: 'replace';
      sensitivity: 'none' | 'mixed' | 'secret';
      max_items?: number;
      key_label?: string;
      value_label?: string;
      items: SettingSchema;
    }
  | {
      type: 'object';
      control: 'object';
      collection: 'none' | 'replace';
      sensitivity: 'none' | 'mixed';
      secret_scope?: string[];
      properties: {
        name: string;
        label: string;
        description?: string;
        required?: boolean;
        available_when?: SettingCondition;
        schema: SettingSchema;
      }[];
    }
  | { type: 'unknown'; control: 'none'; collection: 'unknown'; sensitivity: 'unknown' };

export interface SettingField {
  path: string;
  category: string;
  group?: string;
  label: string;
  description: string;
  enabled_description?: string;
  available_when?: SettingCondition & {
    message?: string;
    reset_when_unavailable?: boolean;
  };
  schema: SettingSchema;
  default?: unknown;
  effect: string;
  applies_without_reload?: boolean;
  read_only_reason?: string;
  requires_confirmation: boolean;
}

// The open item is separate from the page draft until Add or Done succeeds.
export interface SettingItemEditor {
  path: string;
  index: number | null;
  name: string;
  value: unknown;
}

export interface SettingRemoval {
  path: string;
  value: unknown;
}

export function emptySettingValue(schema: SettingSchema): unknown {
  if (schema.sensitivity === 'secret' || schema.sensitivity === 'url') return { action: 'clear' };
  if (schema.type === 'object')
    return Object.fromEntries(
      schema.properties.map((property) => [property.name, emptySettingValue(property.schema)]),
    );
  if (schema.type === 'list') return [];
  if (schema.type === 'dictionary') return {};
  if (schema.type === 'boolean') return false;
  if (schema.type === 'integer' || schema.type === 'number') return schema.min ?? 0;
  return '';
}

export function choiceLabel(schema: SettingSchema, value: string): string {
  return schema.control === 'select' ? (schema.choice_labels?.[value] ?? value) : value;
}

export function settingValueSummary(schema: SettingSchema, value: unknown): string {
  if (schema.sensitivity === 'secret' || schema.sensitivity === 'url')
    return schema.type === 'string' ? secretSummary(value) : 'Value hidden';
  if (!['none', 'mixed'].includes(schema.sensitivity)) return 'Value hidden';
  if (schema.type === 'object') {
    const item = (value ?? {}) as Record<string, unknown>;
    return schema.properties
      .map(
        (property) =>
          `${property.label}: ${settingValueSummary(property.schema, item[property.name])}`,
      )
      .join(' · ');
  }
  if (schema.type === 'list' && Array.isArray(value))
    return value.map((item) => settingValueSummary(schema.items, item)).join(', ');
  if (schema.type === 'dictionary')
    return Object.entries((value ?? {}) as Record<string, unknown>)
      .map(([name, item]) => `${name}: ${settingValueSummary(schema.items, item)}`)
      .join(' · ');
  if (schema.sensitivity !== 'none') return 'Value hidden';
  if (schema.control === 'url' && typeof value === 'string' && value) {
    try {
      const url = new URL(value);
      if (url.username || url.password) return 'URL with credentials (hidden)';
    } catch {
      return 'Invalid URL';
    }
  }
  if (schema.control === 'number' && schema.unit && typeof value === 'number')
    return `${value} ${schema.unit}`;
  if (typeof value === 'boolean') return value ? 'Enabled' : 'Disabled';
  return choiceLabel(schema, String(value ?? ''));
}

export function secretSummary(value: unknown) {
  const secret = value as { action?: string; value?: string } | undefined;
  if (secret?.action === 'keep') return 'Value stored';
  if (secret?.action === 'replace' && secret.value) return 'New value';
  return 'Empty value';
}

export interface SettingValue {
  path: string;
  value?: unknown;
  editable: boolean;
  reason?: string;
  secret_present: boolean;
  source: {
    kind: string;
    name?: string;
    locked: boolean;
    reason?: string;
    web_selected: boolean;
  };
}

export interface SettingsState {
  revision: string;
  fields: SettingField[];
  values: SettingValue[];
  pending_access?: PendingAccess | null;
  pending?: {
    status: 'changed' | 'invalid' | 'unreadable';
    values?: SettingValue[];
  } | null;
}

export interface PendingAccess {
  revision: string;
  deadline: string;
  destination_url: string;
  confirmation_token?: string;
  authentication?: 'credentials' | 'password' | 'oauth';
  oauth_provider?: string;
}

export interface SettingsCompletion {
  revision: string;
  confirmation_token?: string;
}

export function sameSetting(a?: SettingValue, b?: SettingValue): boolean {
  return (
    !!a &&
    !!b &&
    JSON.stringify(a.value) === JSON.stringify(b.value) &&
    a.secret_present === b.secret_present &&
    a.editable === b.editable &&
    a.source.kind === b.source.kind &&
    a.source.name === b.source.name &&
    a.source.locked === b.source.locked &&
    a.source.web_selected === b.source.web_selected
  );
}

export async function reloadConfiguration(): Promise<void> {
  const response = await apiFetch('/reload', { method: 'POST', redirectOnForbidden: false });
  if (!response.ok) {
    throw new SettingsError(
      response.status,
      'reload_failed',
      'Could not reload configuration. Check the configuration file and server logs, then refresh settings.',
    );
  }
}

export type SettingEdit =
  { path: string; action: 'set'; value: unknown } | { path: string; action: 'reset' };

export function draftSettingValue(field: SettingField, active: SettingValue, edit?: SettingEdit) {
  if (edit?.action === 'reset') return field.default;
  return edit?.action === 'set' ? edit.value : active.value;
}

export function describeDraftValue(
  field: SettingField,
  active: SettingValue,
  edit?: SettingEdit,
  conflicted = false,
) {
  const value = draftSettingValue(field, active, edit);
  if (!edit && value == null && active.secret_present) return 'Value stored (hidden)';
  if (edit?.action === 'reset' && value === undefined) return 'Use inherited value';
  // A retained collection or secret reference may belong to a previous schema.
  if (conflicted && edit?.action === 'set' && value !== null && typeof value === 'object')
    return 'Value hidden until the conflict is resolved';
  const text = settingValueSummary(field.schema, value) || 'Empty';
  return edit?.action === 'reset' ? `Use inherited value (${text})` : text;
}

// Project the submitted edits separately from the user's selections so undoing
// a prerequisite edit also restores the dependent control and its draft.
export function resolveSettingsDraft(
  fields: SettingField[],
  values: Map<string, SettingValue>,
  edits: Record<string, SettingEdit>,
) {
  const submitted = { ...edits };
  const unavailable = new Set<string>();
  const initiallyUnavailable = new Set<string>();
  const byPath = new Map(fields.map((field) => [field.path, field]));

  function isSet(path: string, edit?: SettingEdit, choices?: string[]) {
    const field = byPath.get(path);
    const active = values.get(path);
    if (!field || !active) return false;
    const value = draftSettingValue(field, active, edit);
    if (choices)
      return (
        field.schema.sensitivity === 'none' && typeof value === 'string' && choices.includes(value)
      );
    if (field.schema.sensitivity === 'none')
      return value === true || (typeof value === 'string' && value.length > 0);
    if (!edit) return active.secret_present;
    if (edit.action === 'reset') return false;
    const secret = value as { action?: string; value?: string } | null;
    if (secret?.action === 'keep') return active.secret_present;
    return secret?.action === 'replace' && typeof secret.value === 'string' && secret.value !== '';
  }

  function matches(
    condition: SettingCondition,
    hidden: Set<string>,
    changes?: Record<string, SettingEdit>,
  ) {
    return condition.any_of.some(
      (path) => !hidden.has(path) && isSet(path, changes?.[path], condition.values),
    );
  }
  function isAvailable(condition?: SettingCondition) {
    return !condition || matches(condition, unavailable, submitted);
  }

  const visited = new Set<string>();
  function resolve(field: SettingField) {
    const condition = field.available_when;
    if (!condition || visited.has(field.path)) return;
    visited.add(field.path);
    for (const path of condition.any_of) {
      const prerequisite = byPath.get(path);
      if (prerequisite) resolve(prerequisite);
    }
    const wasAvailable = matches(condition, initiallyUnavailable);
    if (!wasAvailable) initiallyUnavailable.add(field.path);
    if (isAvailable(condition)) return;
    unavailable.add(field.path);
    delete submitted[field.path];
    const active = values.get(field.path);
    if (
      condition.reset_when_unavailable &&
      active?.source.web_selected &&
      canEditSetting(field, active) &&
      wasAvailable &&
      JSON.stringify(active.value) !== JSON.stringify(field.default)
    )
      submitted[field.path] = { path: field.path, action: 'reset' };
  }
  fields.forEach(resolve);
  // An object edit replaces the whole map. Retain stored members, including
  // opaque secret references, while their controls are hidden.
  for (const field of fields) {
    const edit = submitted[field.path];
    const active = values.get(field.path);
    if (!edit || !active || field.schema.type !== 'object' || unavailable.has(field.path)) continue;
    const hidden = field.schema.properties.filter(
      (property) => !isAvailable(property.available_when),
    );
    if (!hidden.length) continue;
    const stored = (active.value ?? {}) as Record<string, unknown>;
    const draft = (draftSettingValue(field, active, edit) ?? {}) as Record<string, unknown>;
    if (
      edit.action === 'reset' &&
      hidden.every(({ name }) => JSON.stringify(stored[name]) === JSON.stringify(draft[name]))
    )
      continue;
    const selected = { ...stored };
    for (const property of field.schema.properties) {
      if (hidden.includes(property)) continue;
      if (Object.hasOwn(draft, property.name)) selected[property.name] = draft[property.name];
      else delete selected[property.name];
    }
    if (JSON.stringify(selected) === JSON.stringify(stored)) delete submitted[field.path];
    else submitted[field.path] = { path: field.path, action: 'set', value: selected };
  }
  return { edits: submitted, unavailable, isAvailable };
}

export interface SettingsDraft {
  revision: string;
  edits: SettingEdit[];
  acknowledgment?: string;
}

// Contract for sensitive validation: the server must supply redacted changes
// and bind acknowledgments to the actor, revision and complete candidate.
export interface SettingsReview {
  mode?: 'acknowledge' | 'access';
  acknowledgment: string;
  changes: { path: string; before: string; after: string }[];
  consequences: string[];
  destination_url?: string;
}

interface SettingsValidation {
  revision: string;
  values: SettingValue[];
  review?: SettingsReview;
  requires_confirmation?: boolean;
}

export interface SettingError {
  path: string;
  code: string;
  message: string;
}

export class SettingsError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public fields: SettingError[] = [],
  ) {
    super(message);
  }
}

async function fetchSettingsResponse(
  operation: string,
  draft?: SettingsDraft | SettingsCompletion,
) {
  const response = await apiFetch(`/settings${operation}`, {
    redirectOnForbidden: false,
    cache: 'no-store',
    ...(draft
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(draft),
        }
      : {}),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new SettingsError(
      response.status,
      body?.code ?? '',
      body?.error ?? 'Could not complete the settings request.',
      body?.errors ?? [],
    );
  }
  return { status: response.status, body };
}

export async function settingsRequest<T>(
  operation = '',
  draft?: SettingsDraft | SettingsCompletion,
): Promise<T> {
  const { body } = await fetchSettingsResponse(operation, draft);
  return body as T;
}

export async function applySettings(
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

export async function readSettingsReview(
  draft: SettingsDraft,
  fields: SettingField[],
): Promise<SettingsReview | undefined> {
  const validation = await settingsRequest<SettingsValidation>('/validate', draft);
  if (validation.revision !== draft.revision)
    throw new SettingsError(
      409,
      'stale_revision',
      'The server validated a different settings revision. No changes were applied.',
    );
  if (validation.review) {
    requireCompleteReview(validation.review, validation.revision === draft.revision);
    return validation.review;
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

function requireCompleteReview(review: SettingsReview, currentRevision: boolean) {
  if (
    ![
      currentRevision,
      review.acknowledgment,
      review.changes?.length,
      review.consequences?.length,
    ].every(Boolean)
  )
    throw new SettingsError(
      422,
      'invalid_review',
      'The server did not provide a complete review. No changes were applied.',
    );
}

export const categoryLabels: Record<string, string> = {
  app: 'App',
  server: 'Server',
  indexer: 'Indexer',
  crawler: 'Crawler',
  semantic_search: 'Semantic search',
  extractors: 'Extractors',
  hotkeys: 'Hotkeys',
  sensitive_content_patterns: 'Sensitive content patterns',
};

interface SettingMatch {
  field: SettingField;
  path: string;
  label: string;
  controlId?: string;
  availableWhen?: SettingCondition;
}

export function findSettings(fields: SettingField[], query: string): SettingMatch[] {
  const terms = query.toLowerCase().match(/\S+/g) ?? [];
  if (!terms.length) return [];
  const results: SettingMatch[] = [];
  function match(entry: SettingMatch, description?: string) {
    const text = [entry.label, entry.path, description].join(' ').toLowerCase();
    if (terms.every((term) => text.includes(term))) results.push(entry);
  }
  for (const field of fields) {
    match(
      { field, path: field.path, label: field.label },
      [field.description, field.enabled_description].join(' '),
    );
    const schema =
      field.schema.type === 'list' || field.schema.type === 'dictionary'
        ? field.schema.items
        : field.schema;
    if (schema?.type !== 'object' || !supportsControl(field.schema)) continue;
    for (const property of schema.properties) {
      // Collection members belong to individual items. Open the collection so the user can choose one.
      match(
        {
          field,
          path: `${field.path}.${property.name}`,
          label: property.label,
          availableWhen: property.available_when,
          controlId:
            field.schema.type === 'object' ? `setting-${field.path}-${property.name}` : undefined,
        },
        property.description,
      );
    }
  }
  return results;
}

export function groupSettings(fields: SettingField[], category: string) {
  const groups = new Map<string, SettingField[]>();
  const ungrouped: SettingField[] = [];
  for (const field of fields) {
    if (field.category !== category) continue;
    if (!field.group) {
      ungrouped.push(field);
      continue;
    }
    const members = groups.get(field.group) ?? [];
    members.push(field);
    groups.set(field.group, members);
  }
  const result = [...groups].map(([label, fields]) => ({ label, fields }));
  if (ungrouped.length) {
    result.push({ label: groups.size ? 'Other settings' : '', fields: ungrouped });
  }
  return result;
}

export function sourceLabel(source: SettingValue['source']): string {
  return (
    (
      {
        default: 'Built in default',
        web: 'Web selection',
        file: 'Main configuration',
        environment: 'Environment',
        flag: 'Startup flag',
        mixed: 'Multiple sources',
      } as Record<string, string>
    )[source.kind] ?? source.kind
  );
}

export function canEditSetting(field: SettingField, value: SettingValue): boolean {
  return (
    value.editable &&
    !value.source.locked &&
    !field.read_only_reason &&
    supportsControl(field.schema)
  );
}

function supportsControl(schema: SettingSchema): boolean {
  if (!schema || typeof schema !== 'object') return false;
  if (!['none', 'secret', 'url', 'mixed'].includes(schema.sensitivity)) return false;
  if (schema.type === 'list' || schema.type === 'dictionary')
    return (
      schema.control === schema.type &&
      schema.collection === 'replace' &&
      ['none', 'mixed', 'secret'].includes(schema.sensitivity) &&
      !!schema.items &&
      (schema.items.sensitivity === 'none' || schema.sensitivity !== 'none') &&
      supportsControl(schema.items)
    );
  if (schema.type === 'object')
    return (
      schema.control === 'object' &&
      ['none', 'replace'].includes(schema.collection) &&
      ['none', 'mixed'].includes(schema.sensitivity) &&
      Array.isArray(schema.properties) &&
      !!schema.properties.length &&
      schema.properties.every(
        (property) =>
          !!property &&
          supportsControl(property.schema) &&
          (property.schema.sensitivity === 'none' || schema.sensitivity === 'mixed'),
      )
    );
  if (schema.collection !== 'none') return false;
  if (schema.type === 'string') {
    switch (schema.control) {
      case 'text':
        return schema.sensitivity === 'none';
      case 'select':
        return (
          schema.sensitivity === 'none' &&
          Array.isArray(schema.choices) &&
          schema.choices.length > 0
        );
      case 'secret':
        return schema.sensitivity === 'secret';
      case 'url':
        return schema.sensitivity === 'none' || schema.sensitivity === 'url';
      default:
        return false;
    }
  }
  return (
    schema.sensitivity === 'none' &&
    ((schema.type === 'boolean' && schema.control === 'switch') ||
      ((schema.type === 'integer' || schema.type === 'number') && schema.control === 'number'))
  );
}
