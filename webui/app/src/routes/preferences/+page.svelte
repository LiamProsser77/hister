<script lang="ts">
  import { resolve } from '$app/paths';
  import { PageHeader } from '@nogon/components';
  import { Button } from '@nogon/components/ui/button';
  import PreferenceTransferPreview from '#lib/components/PreferenceTransferPreview.svelte';
  import PreferenceStatus from '#lib/components/PreferenceStatus.svelte';
  import PreferenceGroup from '#lib/components/PreferenceGroup.svelte';
  import {
    downloadPreferences,
    preferenceFields,
    preferenceGroups,
    preferenceValueLabel,
  } from '#lib/preferences.js';
  import { getPreferences, type PreferencePreview } from '#lib/preferences.svelte.js';
  import { publicConfig } from '#lib/stores.js';

  const preferences = getPreferences();
  const exportChoices = $derived(preferences.exportChoices);
  const olderChoices = $derived(exportChoices?.filter((choice) => choice.ambiguous) ?? []);
  let preview = $state.raw<PreferencePreview>();
  const copyLabel = 'Copy preferences from this browser';
  $effect.pre(() => {
    if (preview && !preview.isCurrent()) preview = undefined;
  });

  function exportPreferences(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
    event.preventDefault();
    if (!exportChoices) return;
    const selected = new FormData(event.currentTarget);
    downloadPreferences(
      exportChoices.filter(
        ({ key, value, ambiguous }) => !ambiguous || selected.get(key) === String(value),
      ),
    );
  }
</script>

<svelte:head><title>My preferences | Nogon</title></svelte:head>

<div class="bg-page-bg text-text-brand flex-1 overflow-y-auto px-4 py-6 md:px-12 md:py-10">
  <div class="mx-auto max-w-2xl space-y-6">
    <header class="space-y-2">
      <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <PageHeader>My preferences</PageHeader>
        {#if $publicConfig?.canConfigure}
          <a
            href={resolve('/settings')}
            class="text-nogon-indigo text-sm underline underline-offset-2"
          >
            Instance settings
          </a>
        {/if}
      </div>
      {#if preferences.scope}
        <p class="font-inter text-text-brand-secondary text-sm">
          {#if preferences.scope === 'account'}
            Saved to your account{$publicConfig?.username ? `, ${$publicConfig.username}` : ''}
          {:else if preferences.scope === 'tab'}
            Changes apply to this tab
          {:else if preferences.temporary}
            Some choices apply only to this tab
          {:else}
            Saved in this browser
          {/if}
        </p>
      {/if}
      <PreferenceStatus />
      <form onsubmit={exportPreferences} class="space-y-2">
        <div class="flex flex-wrap gap-2">
          <Button type="submit" variant="outline" size="sm" disabled={!exportChoices}>
            Export preferences
          </Button>
          {#if preferences.browserCopyChoices.length}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onclick={() => (preview = preferences.previewBrowserCopy())}
            >
              {copyLabel}
            </Button>
          {/if}
        </div>
        {#if olderChoices.length}
          <details aria-labelledby="older-export-choices" class="text-text-brand-secondary text-sm">
            <summary id="older-export-choices" class="cursor-pointer font-semibold">
              Older browser choices for export
            </summary>
            <p class="mt-2">
              Older versions of Nogon may have saved these values automatically. Select any you want
              to include in the file.
            </p>
            {#each olderChoices as choice (choice.key)}
              {#key choice.value}
                <label class="flex w-fit cursor-pointer items-center gap-2 py-1">
                  <input
                    type="checkbox"
                    name={choice.key}
                    value={String(choice.value)}
                    class="accent-nogon-indigo size-4"
                  />
                  {preferenceFields[choice.key].label} ({preferenceValueLabel(
                    choice.key,
                    choice.value,
                  )})
                </label>
              {/key}
            {/each}
          </details>
        {/if}
      </form>
    </header>
    {#each preferenceGroups as group (group.key)}
      <section
        aria-labelledby={group.key}
        class="border-brutal-border bg-card-surface border-[3px] shadow-[4px_4px_0_var(--brutal-shadow)]"
      >
        <h2
          id={group.key}
          class="font-outfit border-brutal-border bg-muted-surface border-b-2 px-5 py-3 text-xl font-bold"
        >
          {group.label}
        </h2>
        <div class="p-5"><PreferenceGroup group={group.key} /></div>
      </section>
    {/each}
  </div>
</div>
{#if preview}
  <PreferenceTransferPreview
    {preview}
    title={copyLabel}
    destination={$publicConfig?.username
      ? `your account, ${$publicConfig.username}`
      : 'your account'}
    onClose={() => (preview = undefined)}
  />
{/if}
