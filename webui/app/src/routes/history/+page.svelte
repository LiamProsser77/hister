<script lang="ts">
  import { onMount } from 'svelte';
  import { resolve } from '$app/paths';
  import { fetchConfig } from '#lib/api.js';
  import { StatusMessage } from '#lib/components/index.js';
  import PreferenceStatus from '#lib/components/PreferenceStatus.svelte';
  import { getPreferences } from '#lib/preferences.svelte.js';
  import { publicConfig } from '#lib/stores.js';
  import HistoryView from './HistoryView.svelte';

  const preferences = getPreferences();
  const savedFilter = preferences.observeValue('historyOpenedOnly', { requireLoaded: true });
  const openedOnly = $derived(savedFilter());
  const available = $derived(preferences.read('historyOpenedOnly').available);
  let configError = $state('');

  onMount(() => {
    fetchConfig().catch((error) => (configError = String(error)));
  });

  $effect(() => {
    if ($publicConfig && !available) window.location.replace(resolve('/'));
  });
</script>

<svelte:head><title>Nogon - History</title></svelte:head>

{#if configError && !$publicConfig}
  <StatusMessage message={configError} type="error" />
{:else}
  <PreferenceStatus />
  {#if available && openedOnly !== undefined}
    {#key $publicConfig?.userId}
      <HistoryView {openedOnly} />
    {/key}
  {/if}
{/if}
