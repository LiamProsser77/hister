<script lang="ts">
  import { Button } from '@nogon/components/ui/button';
  import { preferenceFields, type PreferenceKey } from '#lib/preferences.js';
  import { getPreferences } from '#lib/preferences.svelte.js';

  let { preferenceKey }: { preferenceKey: PreferenceKey } = $props();
  const preferences = getPreferences();
  const sourceId = $props.id();
  const field = $derived(preferenceFields[preferenceKey]);
  const preference = $derived(preferences.read(preferenceKey));
  const defaultLabel = $derived(
    field.kind === 'choice'
      ? field.options.find((option) => option.value === preference.defaultValue)?.label
      : preference.defaultValue
        ? 'on'
        : 'off',
  );

  function keepControlKeys(event: KeyboardEvent) {
    if (event.key !== 'Escape') event.stopPropagation();
  }
</script>

<label
  class="font-inter text-text-brand-secondary flex min-h-8 cursor-pointer items-center gap-2 text-xs"
>
  {#if field.kind === 'boolean'}
    <input
      type="checkbox"
      checked={preference.value === true}
      aria-describedby={sourceId}
      disabled={!preferences.editable}
      onchange={(event) => preferences.set(preferenceKey, event.currentTarget.checked)}
      onkeydown={keepControlKeys}
      class="accent-nogon-indigo size-4 cursor-pointer"
    />
    {field.label}
  {:else}
    {field.label}
    <select
      class="border-brutal-border bg-card-surface text-text-brand rounded-sm border px-2 py-1.5 text-sm"
      value={preference.overridden ? preference.value : ''}
      aria-describedby={sourceId}
      disabled={!preferences.editable}
      onchange={(event) => preferences.select(preferenceKey, event.currentTarget.value)}
      onkeydown={keepControlKeys}
    >
      <option value="">Use instance default</option>
      {#each field.options as option (option.value)}
        <option value={option.value}>{option.label}</option>
      {/each}
    </select>
  {/if}
</label>
<p id={sourceId} class="font-inter text-text-brand-muted text-xs">
  {preference.overridden ? 'Your choice. ' : ''}Instance default ({defaultLabel})
</p>
{#if preference.overridden && field.kind === 'boolean'}
  <Button
    variant="link"
    size="sm"
    disabled={!preferences.editable}
    aria-label={`Use default for ${field.label}`}
    onclick={() => preferences.reset(preferenceKey)}
  >
    Use default
  </Button>
{/if}
