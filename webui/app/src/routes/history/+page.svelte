<script lang="ts">
  import { resolve } from '$app/paths';
  import PreferenceStatus from '#lib/components/PreferenceStatus.svelte';
  import { getPreferences } from '#lib/preferences.svelte.js';
  import { publicConfig } from '#lib/stores.js';
  import HistoryView from './HistoryView.svelte';

  const preferences = getPreferences();
  const savedFilter = preferences.observeValue('historyOpenedOnly', { requireLoaded: true });
  const openedOnly = $derived(savedFilter());
  const available = $derived(preferences.read('historyOpenedOnly').available);

  $effect(() => {
    if ($publicConfig && !available) window.location.replace(resolve('/'));
  });
</script>

<svelte:head><title>Nogon - History</title></svelte:head>

<PreferenceStatus sessionOnly />
{#if available && openedOnly !== undefined}
  {#key $publicConfig?.userId}
    <HistoryView {openedOnly} />
  {/key}
{/if}
