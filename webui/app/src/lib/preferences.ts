// SPDX-License-Identifier: AGPL-3.0-or-later

import type { AppConfig } from './api.js';
import { downloadJSON } from './search.js';
import { defaultTheme, legacyTheme, themeOptions } from './theme.js';

export const preferenceGroups = [
  { key: 'appearance', label: 'Appearance' },
  { key: 'search', label: 'Search' },
  { key: 'previews', label: 'Previews' },
  { key: 'history', label: 'History and actions' },
] as const;
export type PreferenceGroupKey = (typeof preferenceGroups)[number]['key'];

interface PreferenceCapability {
  label: string;
  unavailable: string;
  available(config: AppConfig | null): boolean;
}

const semanticSearch: PreferenceCapability = {
  label: 'Semantic search',
  unavailable: 'Semantic search is unavailable on this instance.',
  available: (config: AppConfig | null) => config?.semanticEnabled === true,
};

const previews: PreferenceCapability = {
  label: 'Document previews',
  unavailable: 'Preview panels are disabled on this instance.',
  available: (config) => config !== null && !config.disablePreviews,
};

interface Field {
  label: string;
  description?: string;
  group: PreferenceGroupKey;
  browserKey: string;
  // True covers every stored value. A string identifies the specific value older clients wrote.
  legacyMayBeDefault?: true | string;
  legacyValue?: (storage: Storage) => string | undefined;
  resetMarker?: string;
  capability?: PreferenceCapability;
  enabledBy?: string;
}

type PreferenceField = Field &
  (
    | {
        kind: 'boolean';
        defaultValue: (config: AppConfig | null) => boolean;
        invertedBrowserValue?: true;
      }
    | {
        kind: 'number';
        min: number;
        max: number;
        step: number;
        exclusiveMin?: true;
        defaultValue: (config: AppConfig | null) => number;
      }
    | {
        kind: 'choice';
        options: readonly { value: string; label: string }[];
        defaultValue: (config: AppConfig | null) => string;
      }
  );

export const preferenceFields = {
  showSuggestions: {
    kind: 'boolean',
    label: 'Show suggestions',
    group: 'search',
    defaultValue: (config) => config?.showSuggestions ?? false,
    browserKey: 'hister-show-suggestions',
  },
  openResultsOnNewTab: {
    kind: 'boolean',
    label: 'Open results in a new tab',
    group: 'search',
    defaultValue: (config) => config?.openResultsOnNewTab ?? false,
    browserKey: 'nogon-open-results-in-new-tab',
  },
  expandSnippets: {
    kind: 'boolean',
    label: 'Always expand snippets',
    group: 'search',
    defaultValue: () => false,
    browserKey: 'hister-expanded-snippets',
  },
  useSemanticSearch: {
    kind: 'boolean',
    label: 'Use semantic search',
    group: 'search',
    capability: semanticSearch,
    defaultValue: () => false,
    browserKey: 'hister-semantic-on',
    legacyMayBeDefault: true,
  },
  similarityThreshold: {
    kind: 'number',
    label: 'Similarity threshold',
    description: 'Higher values require a closer match.',
    group: 'search',
    capability: semanticSearch,
    enabledBy: 'useSemanticSearch',
    min: 0,
    max: 1,
    step: 0.002,
    exclusiveMin: true,
    defaultValue: (config) => config?.similarityThreshold ?? 0.1,
    browserKey: 'hister-semantic-threshold',
    legacyMayBeDefault: true,
  },
  semanticWeight: {
    kind: 'number',
    label: 'Semantic weight',
    group: 'search',
    capability: semanticSearch,
    enabledBy: 'useSemanticSearch',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: (config) => config?.semanticWeight ?? 0.4,
    browserKey: 'hister-semantic-weight',
    legacyMayBeDefault: true,
  },
  openSearchPanel: {
    kind: 'boolean',
    label: 'Open side panel in Search',
    group: 'previews',
    capability: previews,
    defaultValue: () => true,
    browserKey: 'hister-panel-open',
    legacyMayBeDefault: true,
  },
  openHistoryPanel: {
    kind: 'boolean',
    label: 'Open side panel in History',
    group: 'previews',
    capability: previews,
    defaultValue: () => true,
    browserKey: 'hister-history-panel-open',
    legacyMayBeDefault: true,
  },
  blockRemotePreviewImages: {
    kind: 'boolean',
    label: 'Block remote preview images',
    group: 'previews',
    capability: previews,
    defaultValue: () => true,
    browserKey: 'nogon-block-remote-preview-images',
  },
  expandDocumentDetails: {
    kind: 'boolean',
    label: 'Expand document details',
    group: 'previews',
    capability: previews,
    defaultValue: () => false,
    browserKey: 'hister-preview-details-open',
  },
  highlightCode: {
    kind: 'boolean',
    label: 'Highlight code',
    group: 'previews',
    defaultValue: () => true,
    browserKey: 'hister-code-highlight',
  },
  wrapCodeLines: {
    kind: 'boolean',
    label: 'Wrap lines',
    group: 'previews',
    defaultValue: () => true,
    browserKey: 'hister-code-wrap',
  },
  showLineNumbers: {
    kind: 'boolean',
    label: 'Show line numbers',
    group: 'previews',
    defaultValue: () => false,
    browserKey: 'hister-code-numbers',
  },
  historyOpenedOnly: {
    kind: 'boolean',
    label: 'Show only opened results',
    group: 'history',
    capability: {
      label: 'History',
      unavailable: 'History is unavailable for this session.',
      available: (config) => config?.historyEnabled === true,
    },
    defaultValue: () => false,
    browserKey: 'historyOpenedOnly',
    legacyMayBeDefault: 'false',
  },
  confirmDeleteResult: {
    kind: 'boolean',
    label: 'Ask before deleting a single result',
    group: 'history',
    defaultValue: () => true,
    browserKey: 'hister-skip-delete-confirm',
    invertedBrowserValue: true,
  },
  theme: {
    kind: 'choice',
    label: 'Theme',
    group: 'appearance',
    options: themeOptions,
    defaultValue: defaultTheme,
    browserKey: 'hister-theme-preference',
    legacyValue: legacyTheme,
    // An empty choice suppresses migration of the old mode watcher cache after a reset.
    resetMarker: '',
  },
} as const satisfies Record<string, PreferenceField>;

export type PreferenceKey = keyof typeof preferenceFields;
type FieldValue<F extends PreferenceField> = F extends { kind: 'choice' }
  ? F['options'][number]['value']
  : F extends { kind: 'number' }
    ? number
    : boolean;
export type PreferenceValue<K extends PreferenceKey = PreferenceKey> = FieldValue<
  (typeof preferenceFields)[K]
>;

export function isPreferenceValue<K extends PreferenceKey>(
  key: K,
  value: unknown,
): value is PreferenceValue<K> {
  const field = preferenceFields[key];
  switch (field.kind) {
    case 'boolean':
      return typeof value === 'boolean';
    case 'number':
      return (
        typeof value === 'number' &&
        Number.isFinite(value) &&
        value <= field.max &&
        ('exclusiveMin' in field ? value > field.min : value >= field.min)
      );
    case 'choice':
      return field.options.some((option) => option.value === value);
  }
}

/** A patch may reset any known preference to its inherited value with null. */
export function isPreferenceChange(key: string, value: unknown): value is PreferenceValue | null {
  return (
    Object.hasOwn(preferenceFields, key) &&
    (value === null || isPreferenceValue(key as PreferenceKey, value))
  );
}

export const preferenceKeys = Object.keys(preferenceFields) as PreferenceKey[];

export function preferenceCapability(key: PreferenceKey) {
  const field = preferenceFields[key];
  return 'capability' in field ? field.capability : undefined;
}

export function preferenceValueLabel(key: PreferenceKey, value: PreferenceValue | null) {
  if (value === null) return 'Use instance default';
  const field = preferenceFields[key];
  if (field.kind === 'boolean') return value ? 'on' : 'off';
  if (field.kind === 'number') return String(value);
  return field.options.find((option) => option.value === value)?.label;
}

export interface PreferenceChoice {
  value?: PreferenceValue;
  temporary: boolean;
  ambiguous?: boolean;
  saveStatus?: 'saving' | 'save-error' | 'conflict' | 'rejected';
}

export type PreferenceChanges = Partial<Record<PreferenceKey, PreferenceValue | null>>;

export interface PreferenceEntry {
  key: PreferenceKey;
  value: PreferenceValue;
  ambiguous?: boolean;
}

const fileFormat = 'nogon-preferences';
const fileVersion = 1;
const maxFileKiB = 64;

export function downloadPreferences(choices: PreferenceEntry[]) {
  const overrides = Object.fromEntries(choices.map(({ key, value }) => [key, value]));
  downloadJSON({ format: fileFormat, version: fileVersion, overrides }, 'nogon-preferences.json');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkUniqueFileKeys(source: string) {
  // JSON.parse has checked the syntax. Match whole strings so braces and colons in values are skipped.
  const objects: Set<string>[] = [];
  const tokens = /[{}]|("(?:[^"\\]|\\.)*")(\s*:)?/g;
  for (const [token, quotedString, colon] of source.matchAll(tokens)) {
    if (token === '{') objects.push(new Set());
    else if (token === '}') objects.pop();
    else if (colon) {
      const key: string = JSON.parse(quotedString);
      const keys = objects[objects.length - 1];
      if (keys.has(key))
        throw new Error(
          `The file contains “${key}” more than once. Keep one entry and import the file again.`,
        );
      keys.add(key);
    }
  }
}

export async function readPreferenceFile(file: File): Promise<PreferenceEntry[]> {
  if (file.size > maxFileKiB * 1024)
    throw new Error(`Choose a preferences file of ${maxFileKiB} KiB or less.`);
  let source: string;
  let data: unknown;
  try {
    source = await file.text();
    data = JSON.parse(source);
  } catch {
    throw new Error('Could not read the JSON file. Choose a file created by Export preferences.');
  }
  checkUniqueFileKeys(source);
  if (!isObject(data) || data.format !== fileFormat)
    throw new Error('Choose a Nogon preferences export.');
  if (data.version !== fileVersion)
    throw new Error(
      `Unsupported preferences file version. This Nogon installation reads version ${fileVersion}.`,
    );
  if (!isObject(data.overrides))
    throw new Error('The file must contain a preferences overrides object.');
  return Object.entries(data.overrides).map(([name, value]) => {
    if (!Object.hasOwn(preferenceFields, name))
      throw new Error(`Unknown preference “${name}”. Check the file or update Nogon.`);
    const key = name as PreferenceKey;
    if (!isPreferenceValue(key, value))
      throw new Error(
        `Invalid value for “${preferenceFields[key].label}”. Check the file and try again.`,
      );
    return { key, value };
  });
}
