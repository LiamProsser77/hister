// SPDX-License-Identifier: AGPL-3.0-or-later

import { apiFetch, type AppConfig } from '#lib/api.js';
import { quoteQueryValue } from '#lib/query-filters.js';

interface DocumentDeletionResponse {
  matched?: number;
  deleted?: number;
}

async function requestDocumentDeletion(
  query: string,
  dryRun: boolean,
  signal?: AbortSignal,
): Promise<DocumentDeletionResponse> {
  const res = await apiFetch('/delete', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, ...(dryRun && { dry_run: true }) }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(body.trim() || 'Document deletion failed');
  }
  return res.json();
}

export async function previewDocumentDeletion(query: string): Promise<number> {
  const result = await requestDocumentDeletion(query, true);
  return Number(result.matched ?? 0);
}

export async function deleteDocuments(query: string, signal?: AbortSignal): Promise<number> {
  const result = await requestDocumentDeletion(query, false, signal);
  if (
    typeof result.deleted !== 'number' ||
    !Number.isSafeInteger(result.deleted) ||
    result.deleted < 0
  ) {
    throw new Error('Invalid deletion count');
  }
  return result.deleted;
}

export function canDeleteDocumentByID(config: AppConfig | null): boolean {
  return !!(
    config?.canWrite &&
    config.search?.fields.some((field) => field.name === 'id' && field.kind === 'document_id')
  );
}

export async function deleteDocumentByID(id: string, signal?: AbortSignal): Promise<void> {
  const unconfirmed = 'Could not confirm deletion. Refresh the results before trying again.';
  let count: number;
  try {
    count = await deleteDocuments(`id:${quoteQueryValue(id)}`, signal);
  } catch {
    throw new Error(unconfirmed);
  }
  if (count === 0) throw new Error('Document not found or unavailable for deletion.');
  if (count !== 1) throw new Error(unconfirmed);
}
