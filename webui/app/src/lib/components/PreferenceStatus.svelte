<script lang="ts">
  import { Button } from '@nogon/components/ui/button';
  import { getPreferences } from '#lib/preferences.svelte.js';
  import { preferenceFields, preferenceValueLabel, type PreferenceKey } from '#lib/preferences.js';

  let {
    preferenceKey,
    sessionOnly = false,
    id,
  }: {
    preferenceKey?: PreferenceKey;
    sessionOnly?: boolean;
    id?: string;
  } = $props();
  const preferences = getPreferences();
  const label = $derived(preferenceKey && preferenceFields[preferenceKey].label);
  const status = $derived.by(() => {
    if (preferenceKey) return preferences.read(preferenceKey).saveStatus;
    const status = preferences.status;
    if (sessionOnly && (status === 'saving' || status === 'save-error' || status === 'conflict'))
      return;
    return status;
  });
  const conflicts = $derived(
    preferenceKey
      ? preferences.conflicts.filter((field) => field.key === preferenceKey)
      : preferences.conflicts,
  );
  const rejections = $derived(
    preferenceKey
      ? preferences.rejections.filter((field) => field.key === preferenceKey)
      : preferences.rejections,
  );
  const problems: Partial<Record<typeof preferences.status, { message: string; action: string }>> =
    {
      'load-error': { message: 'Could not load account preferences.', action: 'Retry load' },
      'config-error': {
        message: 'Could not load the server configuration.',
        action: 'Retry connection',
      },
      'identity-error': {
        message: 'Could not verify the current session.',
        action: 'Retry connection',
      },
      'save-error': { message: 'Could not save account preferences.', action: 'Retry save' },
    };
  const problem = $derived(status && problems[status]);
</script>

{#if !sessionOnly}
  {#each rejections as field (field.key)}
    <div class="flex flex-wrap items-center gap-x-2">
      <p {id} role="alert" class="text-nogon-rose text-xs">
        Could not save “{preferenceFields[field.key].label}”. {field.message}
      </p>
      <Button
        variant="link"
        size="sm"
        aria-label={`Discard change to ${preferenceFields[field.key].label}`}
        aria-describedby={id}
        onclick={() => preferences.discard(field.key)}
      >
        Discard change
      </Button>
    </div>
  {/each}
{/if}
{#if status === 'conflict' || status === 'save-error'}
  {#each conflicts as field (field.key)}
    <fieldset class="border-border-brand-muted space-y-1 border p-2 text-sm">
      <legend class="font-semibold">{preferenceFields[field.key].label} conflict</legend>
      <p {id} role="alert">
        {preferenceFields[field.key].label} also changed in another tab or browser.
      </p>
      <dl class="grid grid-cols-[auto_1fr] gap-x-3">
        <dt>Your choice</dt>
        <dd>{preferenceValueLabel(field.key, field.local)}</dd>
        <dt>Saved choice</dt>
        <dd>{preferenceValueLabel(field.key, field.saved)}</dd>
      </dl>
      <div class="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onclick={() => preferences.resolve(field.key, 'saved')}>
          Use saved choice
        </Button>
        <Button variant="outline" size="sm" onclick={() => preferences.resolve(field.key, 'local')}>
          Keep my choice
        </Button>
      </div>
    </fieldset>
  {/each}
{/if}
{#if problem}
  <div class="flex flex-wrap items-center gap-x-2">
    <p {id} role="alert" class="text-nogon-rose text-xs">
      {label ? `Could not save “${label}”.` : problem.message}
    </p>
    <Button variant="link" size="sm" aria-describedby={id} onclick={() => preferences.retry()}>
      {problem.action}
    </Button>
  </div>
{:else if status === 'saving'}
  <p {id} role="status" class="text-text-brand-muted text-xs">
    {label ? `Saving “${label}”…` : 'Saving preferences…'}
  </p>
{:else if status === 'loading'}
  <p role="status" class="text-text-brand-muted text-xs">Loading preferences…</p>
{:else if !preferenceKey && preferences.temporary}
  <p role="status" class="text-text-brand-muted text-xs">
    Browser storage is unavailable. Changes apply to this tab.
  </p>
{/if}
