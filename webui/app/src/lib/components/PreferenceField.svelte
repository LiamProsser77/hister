<script lang="ts">
  import { Button } from '@nogon/components/ui/button';
  import {
    isPreferenceValue,
    preferenceFields,
    preferenceValueLabel,
    type PreferenceKey,
  } from '#lib/preferences.js';
  import { getPreferences } from '#lib/preferences.svelte.js';
  import PreferenceStatus from './PreferenceStatus.svelte';

  let {
    preferenceKey,
    compact = false,
    disabled: contextDisabled = false,
  }: { preferenceKey: PreferenceKey; compact?: boolean; disabled?: boolean } = $props();
  const preferences = getPreferences();
  const sourceId = $props.id();
  const field = $derived(preferenceFields[preferenceKey]);
  const preference = $derived(preferences.read(preferenceKey));
  const saveId = `${sourceId}-save`;
  const describedBy = $derived(preference.saveStatus ? `${sourceId} ${saveId}` : sourceId);
  const defaultLabel = $derived(preferenceValueLabel(preferenceKey, preference.defaultValue));
  const disabled = $derived(contextDisabled || !preferences.canEdit(preferenceKey));
  let draft = $state<number>();
  let keyHeld = false;
  const rangeValue = $derived(draft ?? Number(preference.value));
  const rangeBounds = $derived.by(() => {
    if (field.kind !== 'number') return;
    const value = Number(preference.value);
    // An instance can use zero. Personal thresholds must be positive.
    const min = 'exclusiveMin' in field ? Math.min(value, field.min + field.step) : field.min;
    // Native range inputs round values between ticks, including values loaded from configuration.
    const nearestTick = Math.round(value / field.step) * field.step;
    const step = Math.abs(nearestTick - value) < Number.EPSILON ? field.step : 'any';
    return { min, max: field.max, step };
  });

  $effect(() => {
    if (disabled) {
      keyHeld = false;
      draft = undefined;
    }
  });

  function commitRange() {
    keyHeld = false;
    if (!disabled && isPreferenceValue(preferenceKey, draft)) preferences.set(preferenceKey, draft);
    draft = undefined;
  }

  function keepControlKeys(event: KeyboardEvent) {
    // Inline preview and History controls share their page's result shortcuts.
    if (compact && event.key !== 'Escape') event.stopPropagation();
  }
</script>

<label
  class={compact
    ? 'flex cursor-pointer items-center gap-1.5 whitespace-nowrap'
    : 'font-inter text-text-brand-secondary flex min-h-8 cursor-pointer items-center gap-2 text-xs'}
  class:flex-col={field.kind === 'number'}
>
  {#if field.kind === 'boolean'}
    <input
      type="checkbox"
      checked={preference.value === true}
      aria-invalid={preference.saveStatus === 'rejected'}
      aria-describedby={describedBy}
      {disabled}
      onchange={(event) => preferences.set(preferenceKey, event.currentTarget.checked)}
      onkeydown={keepControlKeys}
      class="accent-nogon-indigo size-4 cursor-pointer"
    />
    {field.label}
  {:else if field.kind === 'number'}
    <span class="flex w-full justify-between gap-2">
      {field.label}
      <span class="font-fira text-nogon-indigo" aria-hidden="true">{rangeValue}</span>
    </span>
    <input
      type="range"
      {...rangeBounds}
      value={rangeValue}
      aria-label={field.label}
      aria-invalid={preference.saveStatus === 'rejected'}
      aria-describedby={describedBy}
      {disabled}
      oninput={(event) => (draft = event.currentTarget.valueAsNumber)}
      onchange={() => {
        if (!keyHeld) commitRange();
      }}
      onkeydown={(event) => {
        keepControlKeys(event);
        keyHeld = true;
      }}
      onkeyup={commitRange}
      onblur={() => {
        if (keyHeld) commitRange();
      }}
      onpointercancel={() => (draft = undefined)}
      class="accent-nogon-indigo w-full disabled:opacity-50"
    />
  {:else if field.kind === 'choice'}
    {field.label}
    <select
      class="border-brutal-border bg-card-surface text-text-brand rounded-sm border px-2 py-1.5 text-sm"
      value={preference.overridden ? preference.value : ''}
      aria-invalid={preference.saveStatus === 'rejected'}
      aria-describedby={describedBy}
      {disabled}
      onchange={(event) => preferences.select(preferenceKey, event.currentTarget.value)}
      onkeydown={keepControlKeys}
    >
      <option value="">Use instance default ({defaultLabel})</option>
      {#each field.options as option (option.value)}
        <option value={option.value}>{option.label}</option>
      {/each}
    </select>
  {/if}
</label>
<p id={sourceId} class="font-inter text-text-brand-muted text-xs" class:sr-only={compact}>
  {preference.overridden ? 'Your choice. Instance default' : 'Using instance default'} ({defaultLabel})
  {#if 'description' in field}{field.description}{/if}
</p>
{#if !compact && preference.overridden && field.kind !== 'choice'}
  <Button
    variant="link"
    size="sm"
    disabled={!preferences.editable}
    aria-label={`Use default for ${field.label}`}
    aria-describedby={describedBy}
    onclick={() => preferences.reset(preferenceKey)}
  >
    Use default
  </Button>
{/if}
{#if preference.saveStatus}
  <PreferenceStatus {preferenceKey} id={saveId} />
{/if}
