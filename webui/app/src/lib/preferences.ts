// SPDX-License-Identifier: AGPL-3.0-or-later

import type { AppConfig } from './api.js';

type BooleanConfigKey = {
  [Key in keyof AppConfig]-?: AppConfig[Key] extends boolean | undefined ? Key : never;
}[keyof AppConfig];

interface BooleanPreferenceField {
  kind: 'boolean';
  label: string;
  group: PreferenceGroupKey;
  instanceDefault: BooleanConfigKey;
  fallback: boolean;
  browserKey: string;
}

export const preferenceGroups = [{ key: 'search', label: 'Search' }] as const;
export type PreferenceGroupKey = (typeof preferenceGroups)[number]['key'];

export const preferenceFields = {
  showSuggestions: {
    kind: 'boolean',
    label: 'Show suggestions',
    group: 'search',
    instanceDefault: 'showSuggestions',
    fallback: false,
    browserKey: 'hister-show-suggestions',
  },
} as const satisfies Record<string, BooleanPreferenceField>;

export type PreferenceKey = keyof typeof preferenceFields;
type ValueByKind = { boolean: boolean };
export type PreferenceValue<K extends PreferenceKey = PreferenceKey> =
  ValueByKind[(typeof preferenceFields)[K]['kind']];

/** A patch may reset any known preference to its inherited value with null. */
export function isPreferenceChange(key: string, value: unknown): value is PreferenceValue | null {
  if (!Object.hasOwn(preferenceFields, key)) return false;
  return value === null || typeof value === preferenceFields[key as PreferenceKey].kind;
}

export const preferenceKeys = Object.keys(preferenceFields) as PreferenceKey[];

export interface PreferenceChoice {
  value?: PreferenceValue;
  temporary: boolean;
}
