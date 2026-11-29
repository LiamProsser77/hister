<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<script lang="ts">
  import { untrack } from 'svelte';
  import { Button } from '@nogon/components/ui/button';
  import * as Dialog from '@nogon/components/ui/dialog';
  import { getPreferences, type PreferencePreview } from '#lib/preferences.svelte.js';
  import {
    preferenceFields,
    preferenceValueLabel,
    preferenceCapability,
    type PreferenceChanges,
    type PreferenceKey,
  } from '#lib/preferences.js';
  import PreferenceStatus from './PreferenceStatus.svelte';

  let {
    preview,
    title,
    onClose,
  }: {
    preview: PreferencePreview;
    title: string;
    onClose: () => void;
  } = $props();
  const preferences = getPreferences();
  let saved = $state<PreferenceKey[]>([]);
  let temporary = $state<PreferenceKey[]>([]);
  // Selection records the override reviewed by the user. A new destination value needs a fresh selection.
  let selection = $state<PreferenceChanges>(
    untrack(() =>
      Object.fromEntries(
        preview.choices.filter((choice) => choice.preselected).map(({ key }) => [key, null]),
      ),
    ),
  );
  const ready = $derived(preferences.status === 'ready');
  const rows = $derived(
    preview.choices.map((choice) => {
      const current = preferences.read(choice.key);
      const override = current.overridden ? current.value : null;
      const selectable = override !== choice.value || current.temporary;
      return {
        ...choice,
        current,
        override,
        selectable,
        checked: selection[choice.key] === override && selectable,
      };
    }),
  );
  const hasSelection = $derived(rows.some((row) => row.checked));
  const tabOnly = $derived(temporary.filter((key) => preferences.read(key).temporary));

  function applySelection() {
    const reviewed = Object.fromEntries(
      rows.filter((row) => row.checked).map(({ key, override }) => [key, override]),
    );
    const result = preview.apply(reviewed);
    if (!result) return;
    if (!result.temporary.length) {
      onClose();
      return;
    }
    saved = [...new Set([...saved, ...result.saved])];
    temporary = result.temporary;
    selection = Object.fromEntries(
      rows.filter(({ key }) => temporary.includes(key)).map(({ key, value }) => [key, value]),
    );
  }
</script>

<Dialog.Root
  open
  onOpenChange={(open) => {
    if (!open) onClose();
  }}
>
  <Dialog.Content
    showCloseButton={false}
    class="border-brutal-border bg-card-surface flex max-h-[85dvh] max-w-lg flex-col gap-0 overflow-hidden rounded-none border-[3px] p-0"
  >
    <Dialog.Header class="border-brutal-border border-b-2 px-5 py-4">
      <Dialog.Title>{title}</Dialog.Title>
      <Dialog.Description>
        Choose which preferences to save to {preview.destination}.
      </Dialog.Description>
    </Dialog.Header>
    <div class="min-h-0 overflow-y-auto px-5 py-2">
      {#if ready}
        {#if temporary.length}
          <div role="status" class="space-y-1 py-2 text-sm">
            {#if saved.length}<p>
                Saved in this browser · {saved.map((key) => preferenceFields[key].label).join(', ')}
              </p>{/if}
            {#if tabOnly.length}<p>
                Only in this tab · {tabOnly.map((key) => preferenceFields[key].label).join(', ')}
              </p>{/if}
            {#if tabOnly.length < temporary.length}<p>
                Another tab saved a choice. Review the current value before replacing it.
              </p>{/if}
          </div>
        {/if}
        {#each rows as row (row.key)}
          <div class="border-border-brand-muted border-b py-3 last:border-0">
            <label class="flex items-center gap-2 text-sm font-semibold">
              <input
                type="checkbox"
                class="accent-nogon-indigo size-4"
                checked={row.checked}
                disabled={!row.selectable}
                aria-describedby={'copy-value-' + row.key}
                onchange={(event) => {
                  selection[row.key] = event.currentTarget.checked ? row.override : undefined;
                }}
              />
              {preferenceFields[row.key].label}
            </label>
            <p id={'copy-value-' + row.key} class="text-text-brand-secondary mt-1 ml-6 text-sm">
              Current {row.current.overridden ? 'choice' : 'default'} · {preferenceValueLabel(
                row.key,
                row.current.value,
              )}. Incoming · {preferenceValueLabel(row.key, row.value)}.
              {#if row.ambiguous}An older version of Nogon may have saved this automatically.{/if}
              {#if !row.current.available}{preferenceCapability(row.key)?.unavailable}{/if}
            </p>
          </div>
        {/each}
      {:else}
        <PreferenceStatus />
      {/if}
    </div>
    <Dialog.Footer class="border-brutal-border border-t-2 px-5 py-3">
      <Button variant="outline" onclick={onClose}>{temporary.length ? 'Done' : 'Cancel'}</Button>
      <Button disabled={!ready || !hasSelection} onclick={applySelection}>
        {temporary.length ? 'Retry saving' : 'Apply selected preferences'}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
