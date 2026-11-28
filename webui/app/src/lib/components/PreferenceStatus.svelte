<script lang="ts">
  import { Button } from '@nogon/components/ui/button';
  import { getPreferences } from '#lib/preferences.svelte.js';

  const preferences = getPreferences();
  const problems: Partial<Record<typeof preferences.status, { message: string; action: string }>> =
    {
      'load-error': { message: 'Could not load account preferences.', action: 'Retry load' },
      'save-error': { message: 'Could not save account preferences.', action: 'Retry save' },
      conflict: {
        message: 'Account preferences changed. Refresh to use the saved values.',
        action: 'Refresh preferences',
      },
    };
  const problem = $derived(problems[preferences.status]);
</script>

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
