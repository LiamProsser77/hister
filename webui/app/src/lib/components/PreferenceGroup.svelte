<script lang="ts">
  import { preferenceFields, preferenceKeys, type PreferenceGroupKey } from '#lib/preferences.js';
  import PreferenceField from './PreferenceField.svelte';

  let { group }: { group: PreferenceGroupKey } = $props();
  const keys = $derived(preferenceKeys.filter((key) => preferenceFields[key].group === group));
</script>

<div class="divide-border-brand-muted divide-y">
  {#each keys as key (key)}
    <div class="space-y-1 py-2 first:pt-0 last:pb-0">
      <PreferenceField preferenceKey={key} />
    </div>
  {/each}
</div>
