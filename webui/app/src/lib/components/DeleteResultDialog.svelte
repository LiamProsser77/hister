<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<script lang="ts">
  import { Button } from '@nogon/components/ui/button';
  import * as Dialog from '@nogon/components/ui/dialog';
  import { Trash2 } from '@lucide/svelte';
  import { canDeleteDocumentByID } from '#lib/document-delete.js';
  import { getPreferences } from '#lib/preferences.svelte.js';
  import { publicConfig } from '#lib/stores.js';
  import { isIMEKeyboardEvent } from '#lib/search.js';
  import PreferenceStatus from './PreferenceStatus.svelte';

  let { onDelete }: { onDelete: (id: string) => void } = $props();
  const preferences = getPreferences();
  let pendingDeletion = $state<{ id: string; url: string; title: string; userId?: number }>();
  let deleteConfirmSkip = $state(false);
  const canRememberDeleteChoice = $derived(preferences.canEdit('confirmDeleteResult'));
  const sameDeleteOwner = $derived(
    canDeleteDocumentByID($publicConfig) && pendingDeletion?.userId === $publicConfig?.userId,
  );

  $effect.pre(() => {
    if (pendingDeletion && !sameDeleteOwner) cancelDelete();
  });

  export function request({
    id,
    url,
    title,
  }: {
    id?: string | number;
    url: string;
    title: string;
  }) {
    if (typeof id !== 'string' || !id || !canDeleteDocumentByID($publicConfig)) return;
    if (canRememberDeleteChoice && !preferences.read('confirmDeleteResult').value) {
      onDelete(id);
      return;
    }
    pendingDeletion = { id, url, title, userId: $publicConfig?.userId };
    deleteConfirmSkip = false;
  }

  function confirmDelete() {
    if (!pendingDeletion || !sameDeleteOwner || !preferences.scope) return;
    if (deleteConfirmSkip && canRememberDeleteChoice) preferences.set('confirmDeleteResult', false);
    onDelete(pendingDeletion.id);
    cancelDelete();
  }

  function cancelDelete() {
    pendingDeletion = undefined;
  }

  export function handleKeydown(event: KeyboardEvent): boolean {
    if (!pendingDeletion) return false;
    if (event.defaultPrevented || isIMEKeyboardEvent(event)) return true;
    if (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)) {
      event.preventDefault();
      confirmDelete();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      cancelDelete();
    }
    return true;
  }
</script>

<Dialog.Root
  open={!!pendingDeletion}
  onOpenChange={(open) => {
    if (!open) cancelDelete();
  }}
>
  <Dialog.Content
    escapeKeydownBehavior="ignore"
    showCloseButton={false}
    class="border-border-brand bg-card-surface flex max-h-[80vh] max-w-md flex-col gap-0 overflow-hidden rounded-none border-[3px] p-0 shadow-[6px_6px_0px_var(--brutal-shadow)]"
  >
    <Dialog.Header class="bg-nogon-rose flex-row items-center justify-between gap-2 px-5 py-4">
      <Dialog.Title class="flex items-center gap-2">
        <Trash2 class="text-primary-foreground size-5" />
        <span class="font-outfit text-primary-foreground text-lg font-extrabold">
          Delete result
        </span>
      </Dialog.Title>
    </Dialog.Header>
    <div class="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
      <p class="font-inter text-text-brand-secondary text-sm">
        Delete {pendingDeletion?.title ? `“${pendingDeletion.title}”` : 'this result'} from the index?
      </p>
      <code
        class="font-fira bg-muted-surface text-text-brand-muted block px-2 py-1 text-xs break-all"
        title={pendingDeletion?.url}
      >
        {pendingDeletion?.url}
      </code>
      <label class="flex cursor-pointer items-center gap-2">
        <input
          type="checkbox"
          bind:checked={deleteConfirmSkip}
          disabled={!canRememberDeleteChoice}
          class="accent-nogon-rose"
        />
        <span class="font-inter text-text-brand-secondary text-sm">Don't ask again</span>
      </label>
      <PreferenceStatus
        preferenceKey={preferences.read('confirmDeleteResult').saveStatus
          ? 'confirmDeleteResult'
          : undefined}
      />
    </div>
    <div class="border-border-brand-muted flex shrink-0 justify-end gap-2 border-t-[3px] px-5 py-3">
      <Button
        variant="outline"
        size="sm"
        class="border-border-brand-muted text-text-brand-secondary rounded-none"
        onclick={cancelDelete}
      >
        No
      </Button>
      <Button
        size="sm"
        class="bg-nogon-rose text-primary-foreground hover:bg-nogon-rose/90 rounded-none border-0"
        disabled={!preferences.scope}
        onclick={confirmDelete}
      >
        Yes, delete
      </Button>
    </div>
  </Dialog.Content>
</Dialog.Root>
{#if !pendingDeletion}
  <PreferenceStatus preferenceKey="confirmDeleteResult" />
{/if}
