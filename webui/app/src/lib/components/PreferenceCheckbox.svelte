<script lang="ts">
  import { Button } from '@nogon/components/ui/button';
  import { preferenceFields, type PreferenceKey } from '#lib/preferences.js';
  import { getPreferences } from '#lib/preferences.svelte.js';

  let { preferenceKey }: { preferenceKey: PreferenceKey } = $props();
  const preferences = getPreferences();
  const label = $derived(preferenceFields[preferenceKey].label);
  const sourceId = $props.id();
  const preference = $derived(preferences.read(preferenceKey));
  const editable = $derived(preference.status === 'ready' || preference.status === 'saving');
  const problems: Partial<Record<typeof preference.status, { message: string; action: string }>> = {
    'load-error': { message: 'Could not load account preferences.', action: 'Retry load' },
    'save-error': { message: 'Could not save account preferences.', action: 'Retry save' },
    conflict: {
      message: 'Account preferences changed. Refresh to use the saved values.',
      action: 'Refresh preferences',
    },
  };
  const problem = $derived(problems[preference.status]);
</script>

<label
  class="font-inter text-text-brand-secondary flex min-h-8 cursor-pointer items-center gap-2 text-xs"
>
  <input
    type="checkbox"
    checked={preference.value}
    aria-describedby={sourceId}
    disabled={!editable}
    onchange={(event) => preferences.set(preferenceKey, event.currentTarget.checked)}
    onkeydown={(event) => {
      if (event.key !== 'Escape') event.stopPropagation();
    }}
    class="accent-nogon-indigo size-4 cursor-pointer"
  />
  {label}
</label>
<p id={sourceId} class="font-inter text-text-brand-muted text-xs">
  {preference.overridden ? 'Your choice. ' : ''}Instance default ({preference.defaultValue
    ? 'on'
    : 'off'})
</p>
{#if preference.overridden}
  <Button
    variant="link"
    size="sm"
    disabled={!editable}
    aria-label={`Use default for ${label}`}
    onclick={() => preferences.reset(preferenceKey)}
  >
    Use default
  </Button>
{/if}
{#if problem}
  <p role="alert" class="text-nogon-rose text-xs">{problem.message}</p>
  <Button variant="link" size="sm" onclick={() => preferences.retry()}>{problem.action}</Button>
{:else if preference.status === 'saving'}
  <p role="status" class="text-text-brand-muted text-xs">Saving preferences…</p>
{:else if preference.status === 'loading'}
  <p role="status" class="text-text-brand-muted text-xs">Loading preferences…</p>
{:else if preference.temporary}
  <p role="status" class="text-text-brand-muted text-xs">
    Browser storage is unavailable. Changes apply to this tab.
  </p>
{/if}
