<script lang="ts">
  import { Button } from '@nogon/components/ui/button';
  import { getPreferences } from '#lib/preferences.svelte.js';
  import { preferenceFields, preferenceValueLabel } from '#lib/preferences.js';

  const preferences = getPreferences();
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
  const problem = $derived(problems[preferences.status]);
</script>

{#if preferences.status === 'conflict' || preferences.status === 'save-error'}
  {#each preferences.conflicts as field (field.key)}
    <fieldset class="border-border-brand-muted space-y-1 border p-2 text-sm">
      <legend class="font-semibold">{preferenceFields[field.key].label} conflict</legend>
      <p role="alert">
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
  <p role="alert" class="text-nogon-rose text-xs">{problem.message}</p>
  <Button variant="link" size="sm" onclick={() => preferences.retry()}>{problem.action}</Button>
{:else if preferences.status === 'saving'}
  <p role="status" class="text-text-brand-muted text-xs">Saving preferences…</p>
{:else if preferences.status === 'loading'}
  <p role="status" class="text-text-brand-muted text-xs">Loading preferences…</p>
{:else if preferences.temporary}
  <p role="status" class="text-text-brand-muted text-xs">
    Browser storage is unavailable. Changes apply to this tab.
  </p>
{/if}
