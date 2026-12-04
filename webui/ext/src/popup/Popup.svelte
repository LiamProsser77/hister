<script lang="ts">
  import { Button } from '@nogon/components/ui/button';
  import { Input } from '@nogon/components/ui/input';
  import { Label } from '@nogon/components/ui/label';
  import { Switch } from '@nogon/components/ui/switch';
  import * as Card from '@nogon/components/ui/card';
  import SettingsInput from '../options/SettingsInput.svelte';
  import * as Tooltip from '@nogon/components/ui/tooltip';
  import { SkipRuleActions, buildUrlSkipPattern, buildDomainSkipPattern } from '@nogon/components';
  import { Settings, Sun, Moon, Save, Info, Check, TriangleAlert } from '@lucide/svelte';
  import { slide } from 'svelte/transition';
  import { ModeWatcher, toggleMode, mode } from 'mode-watcher';
  import { fetchAPI, syncServerCookies } from '../modules/network';
  import {
    createProfileSettings,
    DEFAULT_SERVER_URL,
    ensureDefaultServerURL,
    profileMessages,
    saveConnection,
  } from '../modules/settings';
  import { getTabPageURL } from '../modules/tabs';

  let url = $state(DEFAULT_SERVER_URL);
  let accessToken = $state('');
  let customHeaders: { name: string; value: string }[] = $state([]);
  let indexingEnabled = $state(true);
  let showIndexedBadge = $state(false);
  const profile = createProfileSettings();
  let message = $state('');
  let messageType: 'success' | 'error' | 'info' = $state('success');
  let showSettings = $state(false);
  let isPageSkipped = $state(false);
  let tabURL = $state('');
  let sourceTabURL = $state('');
  let messageKey = $state(0); // to reappear message every time it is updated
  let pageLabel = $state('');

  function setMessage(mType, msg) {
    message = msg;
    messageType = mType;
    messageKey++;
  }

  function setErrorMessage(msg) {
    setMessage('error', msg);
  }

  function setInfoMessage(msg) {
    setMessage('info', msg);
  }

  function setSuccessMessage(msg) {
    setMessage('success', msg);
  }

  chrome.storage.local.get(
    [
      'histerURL',
      'histerToken',
      'histerCustomHeaders',
      'indexingEnabled',
      'histerLabel',
      'showIndexedBadge',
    ],
    (data) => {
      if (!data['histerURL']) {
        chrome.storage.local.set({ histerURL: DEFAULT_SERVER_URL });
      }
      url = data['histerURL'] || DEFAULT_SERVER_URL;
      accessToken = data['histerToken'] || '';
      customHeaders = Array.isArray(data['histerCustomHeaders']) ? data['histerCustomHeaders'] : [];
      indexingEnabled = data['indexingEnabled'] !== false;
      showIndexedBadge = data['showIndexedBadge'] === true;
      pageLabel = data['histerLabel'] || '';

      void profile.check();

      chrome.tabs.query({ active: true, currentWindow: true }, async (tabs) => {
        if (!tabs?.length) return;
        const tab = tabs[0];
        chrome.action.getBadgeText({ tabId: tab.id! }, (badgeText) => {
          if (badgeText === '!') {
            setErrorMessage('Failed to send page data to server');
          }
        });
        const currentTabURL = tab.url;
        if (currentTabURL) {
          sourceTabURL = currentTabURL;
          tabURL = await getTabPageURL(tab.id!, currentTabURL);
          chrome.runtime.sendMessage(
            { action: 'getTabState', tabId: tab.id, url: currentTabURL },
            (resp) => {
              if (resp?.isSensitive) {
                setInfoMessage('Page not indexed: it contains sensitive data');
              }
            },
          );
        }
      });
    },
  );

  $effect(() => {
    if ($profile?.status === 'connected' && tabURL) void checkTabSkipRule(tabURL);
  });

  async function handleAddSkipRule(type: 'url' | 'domain', deleteMatches: boolean) {
    const pattern = type === 'url' ? buildUrlSkipPattern(tabURL) : buildDomainSkipPattern(tabURL);
    const deleteQuery = deleteMatches
      ? type === 'url'
        ? `url:"${tabURL.replaceAll('"', '\\"')}"`
        : `domain:${new URL(tabURL).hostname}`
      : undefined;
    try {
      const response = await chrome.runtime.sendMessage({
        action: 'addSkipRule',
        pattern,
        deleteQuery,
      });
      if (response?.ok) {
        await checkTabSkipRule(tabURL);
      } else {
        setErrorMessage(response?.error ?? 'Failed to add skip rule');
      }
    } catch (e: any) {
      setErrorMessage(e.message ?? 'Failed to add skip rule');
    }
  }

  async function checkTabSkipRule(tabURL: string) {
    try {
      const response = await chrome.runtime.sendMessage({
        action: 'checkSkipRule',
        url: tabURL,
        sourceURL: sourceTabURL,
      });
      isPageSkipped = response?.isSkipped === true;
    } catch (_) {}
  }

  async function save(e: Event) {
    e.preventDefault();

    const serverURL = url;
    const verifyURL = serverURL.endsWith('/') ? serverURL : serverURL + '/';
    const headersToSave = $state.snapshot(customHeaders);
    const tokenToSave = accessToken.trim();
    const response = await fetchAPI(verifyURL + 'api/config', {
      customHeaders: headersToSave,
      accessToken: tokenToSave,
    }).catch(() => null);
    if (!response) {
      setErrorMessage('Server unreachable. Check the server URL and try again.');
      return;
    }
    if (response.status === 401 || response.status === 403) {
      setErrorMessage(
        tokenToSave
          ? 'The access token was rejected.'
          : 'Authentication required. Sign in to Nogon and try again.',
      );
      return;
    }
    if (response.status !== 200) {
      setErrorMessage(`Server returned status ${response.status}`);
      return;
    }
    try {
      await response.json();
    } catch {
      setErrorMessage('The server returned an invalid response. Check the server URL.');
      return;
    }
    try {
      await saveConnection(serverURL, tokenToSave, headersToSave);
      accessToken = tokenToSave;
      const status = await profile.check();
      if (tokenToSave && status === 'rejected') {
        setErrorMessage('Settings saved, but the access token was rejected.');
      } else {
        setSuccessMessage('Settings saved');
      }

      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        if (tabs?.length) {
          chrome.action.setBadgeText({ text: '', tabId: tabs[0].id! });
        }
      });
    } catch (error) {
      setErrorMessage((error as Error).message);
    }
  }

  function toggleIndexing() {
    chrome.storage.local.set({ indexingEnabled: indexingEnabled });
    setSuccessMessage(`Automatic indexing ${indexingEnabled ? 'enabled' : 'disabled'}`);
  }

  function toggleShowIndexedBadge() {
    chrome.storage.local.set({ showIndexedBadge: showIndexedBadge });
  }

  async function authenticate() {
    try {
      const cookieHeader = await syncServerCookies(await ensureDefaultServerURL());
      if (!cookieHeader) {
        setErrorMessage(
          'No cookies found for server URL. Make sure you are logged in to the Nogon web app.',
        );
        return;
      }
      const status = await profile.check();
      if (status === 'connected') {
        setSuccessMessage('Authentication successful');
      } else if (status === 'rejected') {
        setErrorMessage('Authentication failed. Make sure you are logged in to the Nogon web app.');
      }
    } catch (error) {
      setErrorMessage((error as Error).message ?? 'Failed to read browser cookies.');
    }
  }

  function reindex() {
    chrome.runtime.sendMessage({ action: 'indexCurrentPage' }, (r) => {
      const error = chrome.runtime.lastError;
      if (r?.status === 'ok' && r.status_code === 201) {
        setSuccessMessage('Index successful');
        return;
      }
      let msg = 'Reindex failed';
      if (error) {
        msg += ': ' + error.message;
      } else if (r?.error) {
        msg += ': ' + r.error;
      }
      if (r?.status_code === 403) {
        msg += ': Unauthorized';
      }
      setErrorMessage(msg);
    });
  }

  function saveLabel() {
    chrome.storage.local.set({ histerLabel: pageLabel }, () => {
      setSuccessMessage('Label saved');
      //reindex();
    });
  }

  async function applyLabel() {
    const serverURL = url.endsWith('/') ? url.slice(0, -1) : url;
    try {
      const res = await fetchAPI(`${serverURL}/api/label`, {
        body: { url: tabURL, label: pageLabel },
        customHeaders,
      });
      if (res.ok) {
        pageLabel = '';
        setSuccessMessage('Label applied to this page');
      } else {
        setErrorMessage('Failed to apply label');
      }
    } catch (e: unknown) {
      setErrorMessage((e as Error).message ?? 'Failed to apply label');
    }
  }

  function toggleSettings() {
    showSettings = !showSettings;
    message = '';
  }
</script>

<ModeWatcher />

<main class="w-80">
  <!-- Header bar -->
  <div
    class="bg-nogon-indigo/90 border-brutal-border flex items-center justify-between border-b-[3px] px-5 py-3"
  >
    <a
      href={url}
      onclick={(e) => {
        e.preventDefault();
        chrome.tabs.create({ url });
      }}
      class="font-outfit cursor-pointer text-lg font-black tracking-widest text-white uppercase hover:underline"
    >
      Nogon
    </a>
    <div class="flex items-center gap-2">
      <button
        onclick={toggleSettings}
        class="hover:text-nogon-coral cursor-pointer border-0 bg-transparent p-0 text-white transition-colors"
        aria-label="Settings"
      >
        <Settings size={20} />
      </button>
    </div>
  </div>

  {#if !$profile}
    <p
      role="status"
      class="border-brutal-border text-text-brand-muted border-b-[3px] px-5 py-3 text-sm"
    >
      Checking connection…
    </p>
  {:else if $profile.status !== 'connected'}
    <div class="bg-nogon-rose/15 border-brutal-border space-y-3 border-b-[3px] px-5 py-3">
      <div class="flex items-center justify-between gap-3">
        <p
          role="alert"
          class="font-outfit text-text-brand flex items-center gap-2 text-sm font-bold"
        >
          <TriangleAlert class="text-nogon-rose size-5 shrink-0" aria-hidden="true" />
          {profileMessages[$profile.status]}
        </p>
        {#if $profile.status !== 'rejected'}
          <Button variant="outline" size="sm" onclick={() => profile.check()}>Retry</Button>
        {/if}
      </div>
      {#if $profile.status === 'rejected' && !showSettings}
        <Button
          variant="outline"
          onclick={authenticate}
          class="border-brutal-border font-outfit hover:border-nogon-indigo h-9 w-full border-[3px] text-sm font-bold tracking-wide transition-all hover:shadow-[3px_3px_0_var(--brutal-shadow)]"
        >
          Authenticate with Browser Session
        </Button>
      {/if}
    </div>
  {/if}

  {#if message && messageType === 'error'}
    {#key messageKey}
      <p
        role="alert"
        class="border-nogon-rose bg-nogon-rose/15 text-text-brand mx-5 my-3 border-l-4 px-3 py-2 text-sm font-semibold"
        {@attach (element) => element.scrollIntoView({ block: 'nearest' })}
      >
        {message}
      </p>
    {/key}
  {/if}

  {#if showSettings}
    <!-- Settings View -->
    <Card.Root
      class="border-brutal-border gap-0 rounded-none border-0 border-b-[3px] py-0 shadow-none"
    >
      <Card.Content class="space-y-4 p-5">
        <form onsubmit={save} class="space-y-4">
          <SettingsInput label="Server URL" bind:value={url} placeholder="Server URL..." />

          <SettingsInput
            label="Access Token"
            bind:value={accessToken}
            type="password"
            placeholder="Optional access token..."
            description="Authenticate with a global or personal access token. Leave blank to use browser cookies."
          />

          <Button
            type="submit"
            class="bg-nogon-coral border-brutal-border font-outfit h-9 w-full border-[3px] text-sm font-bold tracking-wide text-white shadow-[3px_3px_0_var(--brutal-shadow)] transition-all hover:translate-x-px hover:translate-y-px hover:shadow-[1px_1px_0_var(--brutal-shadow)]"
          >
            Save
          </Button>
        </form>

        <div class="flex items-center justify-between">
          <Label
            for="show-indexed-badge"
            class="font-outfit text-text-brand cursor-pointer text-sm font-bold"
          >
            Show indicator for indexed pages
          </Label>
          <Switch
            id="show-indexed-badge"
            bind:checked={showIndexedBadge}
            onCheckedChange={toggleShowIndexedBadge}
          />
        </div>

        {#if $profile?.status === 'connected' && $profile.userID > 0}
          <div class="flex items-center justify-between">
            <Label
              for="submit-public-documents"
              class="font-outfit text-text-brand cursor-pointer text-sm font-bold"
            >
              Submit as public documents
            </Label>
            <Switch
              id="submit-public-documents"
              checked={$profile.submitPublicDocuments}
              onCheckedChange={profile.setPublicDocuments}
            />
          </div>
        {/if}

        <div class="flex items-center justify-between">
          <Label class="font-outfit text-text-brand text-sm font-bold">Theme</Label>
          <button
            type="button"
            onclick={toggleMode}
            class="border-brutal-border hover:border-nogon-indigo flex cursor-pointer items-center gap-2 rounded border-[3px] bg-transparent px-3 py-1.5 transition-all"
            aria-label="Toggle theme"
          >
            {#if mode.current === 'light'}
              <Sun size={16} />
              <span class="font-outfit text-text-brand text-sm font-bold">Light</span>
            {:else}
              <Moon size={16} />
              <span class="font-outfit text-text-brand text-sm font-bold">Dark</span>
            {/if}
          </button>
        </div>
      </Card.Content>
    </Card.Root>
  {:else}
    <!-- Main View -->
    <!-- Automatic Indexing Toggle -->
    <div class="border-brutal-border border-b-[3px] px-5 py-4">
      <div class="flex items-center justify-between">
        <Label for="indexing" class="font-outfit text-text-brand cursor-pointer text-sm font-bold">
          Automatic indexing
        </Label>
        <Switch id="indexing" bind:checked={indexingEnabled} onCheckedChange={toggleIndexing} />
      </div>
    </div>

    <!-- Reindex section -->
    {#if tabURL && $profile?.status === 'connected'}
      <div class="border-brutal-border border-b-[3px] px-5 py-4">
        {#if isPageSkipped}
          <p class="text-text-brand mb-3 text-sm">
            Indexing rules block automatic indexing. You can still index this page manually.
          </p>
        {/if}
        <Button
          variant="outline"
          onclick={reindex}
          class="border-brutal-border font-outfit hover:border-nogon-indigo h-9 w-full border-[3px] text-sm font-bold tracking-wide transition-all hover:shadow-[3px_3px_0_var(--brutal-shadow)]"
        >
          Index this page now
        </Button>
      </div>

      <!-- Label section -->
      <div class="border-brutal-border border-b-[3px] px-5 py-4">
        <div class="mb-2 flex items-center gap-1">
          <p class="font-outfit text-text-brand text-xs font-bold tracking-widest">Label</p>
          <Tooltip.Provider delayDuration={0}>
            <Tooltip.Root>
              <Tooltip.Trigger>
                <Info size={16} class="cursor-help" />
              </Tooltip.Trigger>
              <Tooltip.Portal>
                <Tooltip.Content class="max-w-52 text-xs">
                  Search with <span class="font-mono">label:yourtext</span> to filter results.<br />
                  Useful for labeling pages, research sessions or differentiating browser profiles.
                </Tooltip.Content>
              </Tooltip.Portal>
            </Tooltip.Root>
          </Tooltip.Provider>
        </div>
        <div class="flex gap-2">
          <Input
            type="text"
            bind:value={pageLabel}
            placeholder="Add label..."
            class="bg-page-bg border-nogon-indigo font-fira text-text-brand placeholder:text-text-brand-muted focus-visible:border-nogon-coral h-9 flex-1 border-[3px] px-3 text-sm shadow-none transition-colors focus-visible:ring-0"
          />
          <Tooltip.Provider delayDuration={0}>
            <Tooltip.Root>
              <Tooltip.Trigger>
                {#snippet child({ props })}
                  <Button
                    {...props}
                    variant="outline"
                    onclick={saveLabel}
                    aria-label="Save label"
                    class="border-brutal-border font-outfit hover:border-nogon-indigo h-9 border-[3px] px-3 text-sm font-bold tracking-wide transition-all hover:shadow-[3px_3px_0_var(--brutal-shadow)]"
                  >
                    <Save size={16} />
                  </Button>
                {/snippet}
              </Tooltip.Trigger>
              <Tooltip.Portal>
                <Tooltip.Content class="max-w-52 text-xs">
                  Save as default label applied to all pages you index from now on with this profile
                </Tooltip.Content>
              </Tooltip.Portal>
            </Tooltip.Root>
          </Tooltip.Provider>
          <Tooltip.Provider delayDuration={0}>
            <Tooltip.Root>
              <Tooltip.Trigger>
                {#snippet child({ props })}
                  <Button
                    {...props}
                    variant="outline"
                    onclick={applyLabel}
                    aria-label="Apply label to this page"
                    class="border-brutal-border font-outfit hover:border-nogon-indigo h-9 border-[3px] px-3 text-sm font-bold tracking-wide transition-all hover:shadow-[3px_3px_0_var(--brutal-shadow)]"
                  >
                    <Check size={16} />
                  </Button>
                {/snippet}
              </Tooltip.Trigger>
              <Tooltip.Portal>
                <Tooltip.Content class="max-w-52 text-xs">
                  Apply label to this page only
                </Tooltip.Content>
              </Tooltip.Portal>
            </Tooltip.Root>
          </Tooltip.Provider>
        </div>
      </div>

      <!-- Disable indexing section -->
      {#if !isPageSkipped}
        <SkipRuleActions
          urlLabel="This Page"
          onAddSkipRule={handleAddSkipRule}
          class="border-brutal-border border-b-[3px] px-5 py-4"
        />
      {/if}
    {/if}
  {/if}
  <!-- Status message -->
  {#if message && messageType !== 'error'}
    {#key messageKey}
      <div
        transition:slide
        class="font-inter mx-5 my-4 border-l-[4px] px-4 py-3 text-sm {messageType === 'success'
          ? 'border-l-nogon-teal bg-nogon-teal/10 text-nogon-teal'
          : 'border-l-nogon-indigo/60 bg-nogon-indigo/10 text-nogon-indigo'}"
      >
        {message}
      </div>
    {/key}
  {/if}
</main>
