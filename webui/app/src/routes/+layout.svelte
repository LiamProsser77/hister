<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { systemPrefersMode } from 'mode-watcher';
  import SiteHeader from '#lib/components/SiteHeader.svelte';
  import { Toaster, toast } from '@nogon/components/ui/sonner';
  import { fetchConfig, logout, resetConfig, type AppConfig } from '#lib/api.js';
  import { accessChangeInitiator, publicConfig } from '#lib/stores.js';
  import { providePreferences } from '#lib/preferences.svelte.js';
  import { setFlashMessage, showFlashMessage } from '#lib/flash.js';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import '../style.css';

  let { children } = $props();

  const config = $derived($publicConfig);
  let changingSession = $state(false);
  const preferences = providePreferences(() => (changingSession ? null : config));
  let color = $state<'light' | 'dark'>();

  function sameIdentity(a: AppConfig, b: AppConfig) {
    return (
      a.authMode === b.authMode && a.authenticated === b.authenticated && a.userId === b.userId
    );
  }

  onMount(() => {
    void showQueuedNotice();

    fetchConfig().catch(() => {});
    let previous: AppConfig | null = null;
    return publicConfig.subscribe((current) => {
      if (!current || changingSession) return;
      const last = previous;
      previous = current;
      if (!last || sameIdentity(current, last)) return;
      // Keep the initiating tab's confirmation code through activation and rollback.
      const initiator = $accessChangeInitiator;
      if (
        initiator &&
        ((sameIdentity(last, initiator) && current.authMode === 'none') ||
          (last.authMode === 'none' && sameIdentity(current, initiator)))
      )
        return;
      // Tear down the old views and sockets before loading the route with the new credentials.
      changingSession = true;
      const route = page.route.id;
      const destination = resolve(route && route !== '/preview' ? route : '/');
      void tick().then(() => window.location.replace(destination));
    });
  });

  $effect(() => {
    if (!config || preferences.status === 'loading') return;
    const theme = preferences.read('theme').value;
    color = theme === 'system' ? (systemPrefersMode.current ?? 'light') : theme;
    document.documentElement.classList.toggle('dark', color === 'dark');
    document.documentElement.style.colorScheme = color;
  });

  async function showQueuedNotice() {
    if (await showFlashMessage()) return;
    await tick();
    const params = new URLSearchParams(window.location.search);
    if (params.get('notice') === 'logged_out') {
      toast.success('You have been logged out.');
      params.delete('notice');
      const qs = params.toString();
      window.history.replaceState({}, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`);
    }
  }

  async function handleLogout() {
    await logout();
    const isPublic = config?.public;
    resetConfig();
    publicConfig.set(null);
    setFlashMessage('You have been logged out.');
    window.location.href = isPublic ? resolve('/') : resolve('auth');
  }
</script>

<svelte:window
  onfocus={() => void preferences.refreshIdentity()}
  onpagehide={(event) => {
    if (event.persisted) preferences.suspend();
  }}
  onpageshow={(event) => {
    if (event.persisted) void preferences.refreshIdentity();
  }}
/>
<svelte:document
  onvisibilitychange={() => {
    if (document.visibilityState === 'visible') void preferences.refreshIdentity();
  }}
/>

{#if !changingSession}
  <Toaster theme={color ?? 'system'} position="top-center" richColors offset="4.75rem" />

  <div class="flex h-dvh flex-col overflow-hidden">
    <SiteHeader {config} onLogout={handleLogout} />

    <main class="flex min-h-0 flex-1 flex-col overflow-clip">
      {@render children()}
    </main>
  </div>
{/if}
