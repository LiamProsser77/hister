<script lang="ts">
  import {
    preferenceCapability,
    preferenceFields,
    preferenceKeys,
    type PreferenceGroupKey,
    type PreferenceKey,
  } from '#lib/preferences.js';
  import { getPreferences } from '#lib/preferences.svelte.js';
  import PreferenceField from './PreferenceField.svelte';

  let { group }: { group: PreferenceGroupKey } = $props();
  const keys = $derived(preferenceKeys.filter((key) => preferenceFields[key].group === group));
  const sections = $derived(Map.groupBy(keys, preferenceCapability));
  const preferences = getPreferences();
</script>

{#snippet fields(keys: PreferenceKey[])}
  {#each keys as key (key)}
    <div class="space-y-1 py-2 first:pt-0 last:pb-0">
      <PreferenceField preferenceKey={key} />
    </div>
  {/each}
{/snippet}

<div class="divide-border-brand-muted divide-y">
  {#each sections as [capability, members] (capability)}
    {#if capability}
      <fieldset class="divide-border-brand-muted min-w-0 divide-y">
        <legend class="text-sm font-semibold" class:sr-only={sections.size === 1}>
          {capability.label}
        </legend>
        {#if !preferences.read(members[0]).available}
          <p class="font-inter text-text-brand-muted py-1 text-xs">{capability.unavailable}</p>
        {/if}
        {@render fields(members)}
      </fieldset>
    {:else}
      {@render fields(members)}
    {/if}
  {/each}
</div>
