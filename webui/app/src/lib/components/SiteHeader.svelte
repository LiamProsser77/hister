<script lang="ts">
  import { page } from '$app/state';
  import { asset, resolve } from '$app/paths';
  import { Button } from '@nogon/components/ui/button';
  import * as DropdownMenu from '@nogon/components/ui/dropdown-menu';
  import { ExternalLink, Keyboard, LogIn, LogOut, Menu, UserRound } from '@lucide/svelte';
  import type { AppConfig } from '#lib/api.js';
  import { redirectToAuth } from '#lib/auth-navigation.js';
  import { detectExtensionBrowser, extensionStores } from '#lib/extension.js';
  import { showHelp } from '#lib/stores.js';
  import ThemeMenu from './ThemeMenu.svelte';
  import PreferenceStatus from './PreferenceStatus.svelte';

  let { config, onLogout }: { config: AppConfig | null; onLogout: () => void } = $props();
  let menuOpen = $state(false);
  const navItems = [
    { label: 'History', href: 'history', color: 'var(--nogon-indigo)' },
    { label: 'Rules', href: 'rules', color: 'var(--nogon-teal)' },
  ];
  const addMenuItem = { label: 'Add', href: 'add', color: 'var(--nogon-coral)' };

  const secondaryItems = [
    { label: 'Help', href: 'help', color: 'var(--nogon-indigo)' },
    { label: 'Extractors', href: 'extractors', color: 'var(--nogon-cyan)' },
    { label: 'About', href: 'about', color: 'var(--nogon-teal)' },
    { label: 'API', href: 'api-docs', color: 'var(--nogon-coral)' },
    {
      label: 'GitHub',
      href: 'https://github.com/asciimoo/nogon/',
      color: 'var(--nogon-amber)',
      external: true,
    },
  ];

  const extensionBrowser = detectExtensionBrowser(navigator.userAgent);
  const secondaryMenuItems = $derived([
    { label: 'My preferences', href: 'preferences', color: 'var(--nogon-indigo)' },
    ...(config?.canConfigure
      ? [{ label: 'Instance settings', href: 'settings', color: 'var(--nogon-indigo)' }]
      : []),
    ...secondaryItems,
  ]);
  const menuItems = $derived(
    extensionBrowser
      ? [
          ...secondaryMenuItems,
          { ...extensionStores[extensionBrowser], color: 'var(--nogon-rose)', external: true },
        ]
      : secondaryMenuItems,
  );

  const menuItem =
    'font-space text-text-brand-muted data-[highlighted]:bg-muted-surface data-[highlighted]:text-text-brand cursor-pointer rounded-none px-3 py-2 text-xs font-semibold tracking-wider uppercase';
  const navLink =
    'primary-link font-space relative p-3 text-[11px] font-semibold tracking-[1px] uppercase no-underline transition-colors hover:no-underline md:p-6 md:text-[13px] md:tracking-[1.5px]';

  const showWriteNav = $derived(!config?.public || !!config?.canWrite);
  const showLogin = $derived(
    !!config &&
      !config.authenticated &&
      (config.authMode === 'user' || config.authMode === 'token'),
  );
  const showLogout = $derived(
    !!config && config.authenticated && (config.authMode === 'user' || config.authMode === 'token'),
  );
  const showProfile = $derived(
    config?.authMode === 'user' && !!config.authenticated && !!config.username,
  );
  const appTitle = $derived(config?.title ?? 'Nogon');
</script>

<header
  class="site-header bg-brutal-bg border-brutal-border sticky top-0 z-50 flex h-12 shrink-0 items-center justify-between gap-2 overflow-hidden border-b-[3px] px-3 md:grid md:h-16 md:grid-cols-[12rem_auto_12rem] md:justify-stretch md:gap-4 md:px-6"
>
  <h1 class="flex min-w-0 items-center gap-1.5 md:gap-2">
    <a
      data-sveltekit-reload
      href="./"
      class="group flex min-w-0 items-center gap-1.5 no-underline md:gap-2"
    >
      <img src={asset('logo.png')} alt={`${appTitle} logo`} class="h-6 w-6 md:h-8 md:w-8" />
      <span
        class="font-space text-text-brand truncate text-lg font-extrabold tracking-[1px] uppercase group-hover:underline md:text-[28px] md:tracking-[2px]"
      >
        {appTitle}
      </span>
    </a>
  </h1>

  <nav class="flex items-center justify-self-center" aria-label="Primary">
    {#if showWriteNav}
      {#each navItems as item (item.href)}
        {@const active = page.url.pathname === new URL(item.href, page.url.href).pathname}
        <a
          class="{navLink} {active
            ? 'is-active text-text-brand font-bold'
            : 'text-text-brand-muted hover:bg-muted-surface hover:text-text-brand'}"
          style="--nav-color: {item.color};"
          aria-current={active ? 'page' : undefined}
          href={item.href}
        >
          {item.label}
        </a>
      {/each}
    {/if}
  </nav>

  <div class="flex items-center justify-self-end">
    <DropdownMenu.Root bind:open={menuOpen}>
      <DropdownMenu.Trigger>
        {#snippet child({ props })}
          <Button
            {...props}
            variant="ghost"
            size="icon"
            class="text-text-brand-muted hover:text-nogon-indigo hover:bg-muted-surface size-8 shrink-0 transition-all md:size-10"
            title="Open menu"
            aria-label="Open navigation menu"
          >
            <Menu class="size-5 md:size-6" />
          </Button>
        {/snippet}
      </DropdownMenu.Trigger>

      <DropdownMenu.Content
        align="end"
        sideOffset={8}
        class="border-brutal-border bg-card-surface w-64 rounded-none border-[3px] p-2 shadow-[4px_4px_0_var(--brutal-shadow)]"
      >
        {#if showWriteNav}
          {@const active = page.route.id === `/${addMenuItem.href}`}
          <DropdownMenu.Item
            class="primary-menu-item font-space cursor-pointer rounded-none border-l-4 px-3 py-2.5 text-sm font-extrabold tracking-widest uppercase {active
              ? 'is-active text-text-brand'
              : 'text-text-brand-muted'}"
            style="--menu-color: {addMenuItem.color};"
          >
            {#snippet child({ props })}
              <a {...props} aria-current={active ? 'page' : undefined} href={addMenuItem.href}>
                {addMenuItem.label}
              </a>
            {/snippet}
          </DropdownMenu.Item>
          <DropdownMenu.Separator class="bg-border-brand-muted mx-0 my-2 h-[2px]" />
        {/if}

        {#each menuItems as item (item.href)}
          {@const active = !item.external && page.route.id === `/${item.href}`}
          <DropdownMenu.Item
            class="secondary-menu-item {menuItem} {active ? 'is-active text-text-brand' : ''}"
            style="--menu-color: {item.color};"
          >
            {#snippet child({ props })}
              <a
                {...props}
                aria-current={active ? 'page' : undefined}
                href={item.href}
                target={item.external ? '_blank' : undefined}
                rel={item.external ? 'noopener' : undefined}
              >
                {item.label}
                {#if item.external}<ExternalLink class="ml-auto size-3.5" />{/if}
              </a>
            {/snippet}
          </DropdownMenu.Item>
        {/each}

        <DropdownMenu.Separator class="bg-border-brand-muted mx-0 my-2 h-[2px]" />

        {#if page.route.id === '/'}
          <DropdownMenu.Item
            class={menuItem}
            onSelect={() => ($showHelp = !$showHelp)}
            textValue="Keyboard shortcuts"
          >
            <Keyboard class="size-4" />
            Keyboard shortcuts
          </DropdownMenu.Item>
        {/if}
        <ThemeMenu />

        {#if showProfile || showLogin || showLogout}
          <DropdownMenu.Separator class="bg-border-brand-muted mx-0 my-2 h-[2px]" />
        {/if}
        {#if showProfile}
          <DropdownMenu.Item
            class={menuItem}
            onSelect={() => (window.location.href = resolve('profile'))}
          >
            <UserRound class="size-4" />
            Profile
          </DropdownMenu.Item>
        {:else if showLogin}
          <DropdownMenu.Item class={menuItem} onSelect={() => redirectToAuth()}>
            <LogIn class="size-4" />
            Login
          </DropdownMenu.Item>
        {/if}
        {#if showLogout}
          <DropdownMenu.Item class={menuItem} onSelect={() => onLogout()}>
            <LogOut class="size-4" />
            {config?.username ? `Logout ${config.username}` : 'Logout'}
          </DropdownMenu.Item>
        {/if}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  </div>
</header>
{#if !menuOpen && page.route.id !== '/preferences'}
  <PreferenceStatus preferenceKey="theme" />
{/if}

<style>
  .site-header {
    box-shadow: 0 1px 0 color-mix(in srgb, white 6%, transparent) inset;
  }

  .primary-link:hover {
    color: color-mix(in srgb, var(--nav-color) 76%, var(--text-primary-brand));
  }

  .primary-link.is-active {
    background: color-mix(in srgb, var(--nav-color) 9%, transparent);
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--nav-color) 10%, transparent) inset;
  }

  .primary-menu-item {
    border-left-color: var(--menu-color);
  }

  .primary-menu-item[data-highlighted],
  .primary-menu-item.is-active {
    color: color-mix(in srgb, var(--menu-color) 76%, var(--text-primary-brand));
    background: color-mix(in srgb, var(--menu-color) 9%, transparent);
  }

  .secondary-menu-item[data-highlighted],
  .secondary-menu-item.is-active {
    color: color-mix(in srgb, var(--menu-color) 78%, var(--text-primary-brand));
  }

  :global(.dark) .site-header {
    box-shadow: 0 1px 0 color-mix(in srgb, white 8%, transparent) inset;
  }

  :global(.dark) .primary-link:hover {
    color: color-mix(in srgb, var(--nav-color) 84%, white);
  }

  :global(.dark) .primary-link.is-active {
    background: color-mix(in srgb, var(--nav-color) 13%, transparent);
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--nav-color) 16%, transparent) inset;
  }

  :global(.dark) .primary-menu-item[data-highlighted],
  :global(.dark) .primary-menu-item.is-active {
    color: color-mix(in srgb, var(--menu-color) 84%, white);
    background: color-mix(in srgb, var(--menu-color) 13%, transparent);
  }

  :global(.dark) .secondary-menu-item[data-highlighted],
  :global(.dark) .secondary-menu-item.is-active {
    color: color-mix(in srgb, var(--menu-color) 86%, white);
  }
</style>
