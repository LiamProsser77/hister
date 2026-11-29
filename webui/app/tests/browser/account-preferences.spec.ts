// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test, type Page } from '@playwright/test';
import { mockAPI } from './fixtures';

const alice = { authMode: 'user', userId: 7, username: 'alice', authenticated: true, public: true };
const snapshot = (
  revision: string,
  overrides: { showSuggestions?: boolean; theme?: string },
  user_id = 7,
) => ({
  user_id,
  revision,
  overrides,
});

async function openPreferences(page: Page) {
  await page.goto('/?q=sve');
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  return page.getByRole('checkbox', { name: 'Show suggestions' });
}

async function mockHistoryReads(page: Page) {
  const reads = { entries: [] as boolean[], timeline: [] as boolean[] };
  await page.route('**/api/history**', (route) => {
    const url = new URL(route.request().url());
    const opened = url.searchParams.get('opened') === 'true';
    if (url.pathname.endsWith('/timeline')) {
      reads.timeline.push(opened);
      return route.fulfill({
        json: { days: [], older: { key: 'older', to: 0, count: 0 }, months: [] },
      });
    }
    reads.entries.push(opened);
    return route.fulfill({
      json: {
        documents: [
          {
            title: opened ? 'Opened article' : 'Indexed article',
            url: 'https://example.com/article',
            added: 1700000000,
          },
        ],
      },
    });
  });
  return reads;
}

test('History waits for the account filter before requesting entries and timeline counts', async ({
  page,
}) => {
  await mockAPI(page, { config: alice });
  const reads = await mockHistoryReads(page);
  const release = Promise.withResolvers<void>();
  const patches: unknown[] = [];
  let opened = true;
  await page.route('**/api/preferences', async (route) => {
    if (route.request().method() === 'PATCH') {
      const { changes } = route.request().postDataJSON();
      patches.push(changes);
      opened = changes.historyOpenedOnly;
    } else await release.promise;
    return route.fulfill({
      json: {
        user_id: 7,
        revision: String(patches.length),
        overrides: { historyOpenedOnly: opened },
      },
    });
  });
  const control = page.getByRole('checkbox', { name: 'Show only opened results' });
  const results = page.locator('[data-result-link]');
  try {
    await page.goto('/history?filter=article');
    await expect(page.getByText('Loading preferences…')).toBeVisible();
    await expect(results).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'RSS feed' })).toHaveCount(0);
    expect(reads).toEqual({ entries: [], timeline: [] });
  } finally {
    release.resolve();
  }
  await expect(results).toHaveText('Opened article');
  await expect(control).toBeChecked();
  await expect(page.getByRole('link', { name: 'RSS feed' })).toHaveAttribute('href', /opened=true/);
  await expect.poll(() => reads).toEqual({ entries: [true], timeline: [true] });
  expect(patches).toEqual([]);
  await control.uncheck();
  await expect(results).toHaveText('Indexed article');
  await expect.poll(() => reads).toEqual({ entries: [true, false], timeline: [true, false] });
  await expect.poll(() => patches).toEqual([{ historyOpenedOnly: false }]);
  await page.goto('/preferences');
  await expect(control).toBeEnabled();
  await expect(control).not.toBeChecked();
  await control.check();
  await expect
    .poll(() => patches)
    .toEqual([{ historyOpenedOnly: false }, { historyOpenedOnly: true }]);
  await page.goto('/history');
  await expect(results).toHaveText('Opened article');
  expect(await page.evaluate(() => localStorage.getItem('historyOpenedOnly'))).toBeNull();
});

test('retrying the first History preference read waits for the saved filter', async ({ page }) => {
  await mockAPI(page, { config: alice });
  const reads = await mockHistoryReads(page);
  const retry = Promise.withResolvers<void>();
  let attempts = 0;
  await page.route('**/api/preferences', async (route) => {
    if (++attempts === 1) return route.fulfill({ status: 503 });
    await retry.promise;
    return route.fulfill({
      json: { user_id: 7, revision: '1', overrides: { historyOpenedOnly: true } },
    });
  });
  await page.goto('/history');
  await expect(page.getByRole('alert')).toContainText('Could not load account preferences.');
  const rows = page.locator('[data-result-link]');
  try {
    await page.getByRole('button', { name: 'Retry load' }).click();
    await expect.poll(() => attempts).toBe(2);
    await expect(page.getByText('Loading preferences…')).toBeVisible();
    await expect(rows).toHaveCount(0);
    expect(reads).toEqual({ entries: [], timeline: [] });
  } finally {
    retry.resolve();
  }
  await expect(rows).toHaveText('Opened article');
  await expect.poll(() => reads).toEqual({ entries: [true], timeline: [true] });
});

test('browser History uses the legacy filter on its first visit and follows edits in another tab', async ({
  page,
  context,
}) => {
  await mockAPI(page);
  const reads = await mockHistoryReads(page);
  await page.goto('/preferences');
  await page.evaluate(() => localStorage.setItem('historyOpenedOnly', 'true'));
  await page.goto('/history');
  const choice = { name: 'Show only opened results' };
  await expect(page.locator('[data-result-link]')).toHaveText('Opened article');
  await expect.poll(() => reads).toEqual({ entries: [true], timeline: [true] });
  const personal = await context.newPage();
  await mockAPI(personal);
  await personal.goto('/preferences');
  const saved = personal.getByRole('checkbox', choice);
  await expect(saved).toBeChecked();
  await personal.getByRole('button', { name: 'Use default for Show only opened results' }).click();
  await expect(page.locator('[data-result-link]')).toHaveText('Indexed article');
  await expect.poll(() => reads).toEqual({ entries: [true, false], timeline: [true, false] });
  await page.reload();
  await expect(page.locator('[data-result-link]')).toHaveText('Indexed article');
  expect(await page.evaluate(() => localStorage.getItem('historyOpenedOnly'))).toBeNull();
  await page.getByRole('checkbox', choice).check();
  await expect(saved).toBeChecked();
  await expect(page.getByRole('link', { name: 'RSS feed' })).toHaveAttribute('href', /opened=true/);
});

test('unavailable History sends no list or timeline requests and retains the saved filter', async ({
  page,
}) => {
  const config = { authMode: 'user', authenticated: false, public: true, historyEnabled: false };
  await mockAPI(page, { config });
  const reads = await mockHistoryReads(page);
  await page.goto('/preferences');
  await page.evaluate(() => localStorage.setItem('historyOpenedOnly', 'true'));
  await page.reload();
  const control = page.getByRole('checkbox', { name: 'Show only opened results' });
  await expect(control).toBeDisabled();
  await expect(control).toBeChecked();
  await expect(page.getByText('History is unavailable for this session.')).toBeVisible();
  await page.goto('/history');
  await expect(page).toHaveURL('/');
  expect(reads).toEqual({ entries: [], timeline: [] });
  Object.assign(config, {
    authMode: 'none',
    authenticated: true,
    public: false,
    historyEnabled: true,
  });
  await page.goto('/history');
  await expect(page.locator('[data-result-link]')).toHaveText('Opened article');
  await expect(control).toBeChecked();
  await expect.poll(() => reads).toEqual({ entries: [true], timeline: [true] });
  Object.assign(config, {
    authMode: 'user',
    authenticated: false,
    public: true,
    historyEnabled: false,
  });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page).toHaveURL('/');
  expect(reads).toEqual({ entries: [true], timeline: [true] });
});

test('deleting an opened History entry keeps the indexed result if the filter changes', async ({
  page,
}) => {
  await mockAPI(page);
  const reads = await mockHistoryReads(page);
  const deletion = Promise.withResolvers<void>();
  await page.route('**/api/history', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await deletion.promise;
    return route.fulfill({ json: {} });
  });
  await page.goto('/history');
  const control = page.getByRole('checkbox', { name: 'Show only opened results' });
  const result = page.locator('[data-result-link]');
  await control.check();
  await expect(result).toHaveText('Opened article');
  try {
    const pending = page.waitForRequest(
      (req) => req.url().endsWith('/api/history') && req.method() === 'POST',
    );
    await page.getByRole('button', { name: 'Delete entry' }).click();
    await pending;
    await control.uncheck();
    await expect(result).toHaveText('Indexed article');
    await expect.poll(() => reads.timeline).toEqual([false, true, false]);
  } finally {
    deletion.resolve();
  }
  await expect.poll(() => reads.timeline).toEqual([false, true, false, false]);
  await expect(result).toHaveText('Indexed article');
});

test('switching accounts on History clears the previous results and reloads even for the same filter', async ({
  page,
}) => {
  const config = { ...alice };
  await mockAPI(page, { config });
  const reads = await mockHistoryReads(page);
  const release = Promise.withResolvers<void>();
  await page.route('**/api/preferences', async (route) => {
    if (config.userId === 8) await release.promise;
    return route.fulfill({
      json: { user_id: config.userId, revision: '1', overrides: { historyOpenedOnly: true } },
    });
  });
  await page.goto('/history');
  const rows = page.locator('[data-result-link]');
  await expect(rows).toHaveText('Opened article');
  await expect.poll(() => reads).toEqual({ entries: [true], timeline: [true] });
  Object.assign(config, { userId: 8, username: 'bob' });
  try {
    const nextAccountRead = page.waitForRequest('**/api/preferences');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await nextAccountRead;
    await expect(rows).toHaveCount(0);
    expect(reads).toEqual({ entries: [true], timeline: [true] });
  } finally {
    release.resolve();
  }
  await expect(rows).toHaveText('Opened article');
  await expect.poll(() => reads).toEqual({ entries: [true, true], timeline: [true, true] });
});

test('visitors can edit their preferences before searching', async ({ page }) => {
  await mockAPI(page, {
    canWrite: false,
    config: {
      authMode: 'user',
      authenticated: false,
      public: true,
      canConfigure: false,
      showSuggestions: true,
    },
  });
  const requests: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/preferences' || path.startsWith('/api/settings')) requests.push(path);
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open navigation menu' }).click();
  await expect(page.getByRole('menuitem', { name: 'Instance settings', exact: true })).toHaveCount(
    0,
  );
  await page.getByRole('menuitem', { name: 'My preferences', exact: true }).click();
  await expect(page).toHaveURL('/preferences');
  await expect(page.getByRole('heading', { name: 'My preferences', exact: true })).toBeVisible();
  await expect(page.getByText('Saved in this browser', { exact: true })).toBeVisible();
  const search = page.getByRole('region', { name: 'Search', exact: true });
  const control = search.getByRole('checkbox', { name: 'Show suggestions', exact: true });
  await expect(control).toBeChecked();
  await expect(search.getByText('Instance default (on)', { exact: true })).toBeVisible();
  await control.focus();
  await control.press('Space');
  await expect(control).not.toBeChecked();
  await page.reload();
  await expect(
    search.getByRole('button', { name: 'Use default for Show suggestions' }),
  ).toBeVisible();
  await expect(control).not.toBeChecked();
  expect(requests).toEqual([]);
});

for (const scope of ['browser', 'account'] as const) {
  test(`Search and My preferences share the ${scope} choice without saving on navigation`, async ({
    page,
  }) => {
    const account = scope === 'account';
    await mockAPI(page, {
      canWrite: false,
      config: { ...alice, authenticated: account, canConfigure: false, showSuggestions: true },
    });
    const patches: unknown[] = [];
    let reads = 0;
    let saved = snapshot('initial', {});
    await page.route('**/api/preferences', (route) => {
      if (route.request().method() === 'GET') reads++;
      else {
        const patch = route.request().postDataJSON();
        if (patch.revision !== saved.revision) return route.fulfill({ status: 409 });
        patches.push(patch);
        const value = patch.changes.showSuggestions;
        saved = snapshot('rev-' + patches.length, value === null ? {} : { showSuggestions: value });
      }
      return route.fulfill({ json: saved });
    });
    const control = await openPreferences(page);
    await expect(control).toBeChecked();
    await control.uncheck();
    await expect(page.getByRole('searchbox')).toHaveAttribute('aria-autocomplete', 'none');
    const personal = page.getByRole('link', { name: 'My preferences', exact: true });
    await expect(personal).toBeVisible();
    await personal.press('Enter');
    await expect(page).toHaveURL('/preferences');
    await expect(
      page.getByText(account ? 'Saved to your account, alice' : 'Saved in this browser', {
        exact: true,
      }),
    ).toBeVisible();
    await expect(control).not.toBeChecked();
    await expect(control).toHaveAccessibleDescription('Your choice. Instance default (on)');
    const set = { revision: 'initial', changes: { showSuggestions: false } };
    expect(patches).toEqual(account ? [set] : []);
    expect(reads).toBe(account ? 1 : 0);
    await page.getByRole('button', { name: 'Use default for Show suggestions' }).click();
    await expect(control).toBeChecked();
    await expect(control).toHaveAccessibleDescription('Instance default (on)');
    await page.goBack();
    const searchbox = page.getByRole('searchbox');
    await expect(searchbox).toHaveAttribute('aria-autocomplete', 'list');
    await page.reload();
    await expect(searchbox).toHaveAttribute('aria-autocomplete', 'list');
    expect(patches).toEqual(
      account ? [set, { revision: 'rev-1', changes: { showSuggestions: null } }] : [],
    );
  });
}

test('a second browser reads account suggestions and logout restores the browser choice', async ({
  page,
  browser,
}) => {
  let saved = snapshot('first', {});
  const patches: unknown[] = [];
  const config = { ...alice, showSuggestions: false };
  async function installAPI(tab: Page) {
    await mockAPI(tab, { config });
    await tab.route('**/api/preferences', async (route) => {
      if (route.request().method() === 'PATCH') {
        const patch = route.request().postDataJSON();
        patches.push(patch);
        if (patch.revision !== saved.revision) return route.fulfill({ status: 409 });
        const value = patch.changes.showSuggestions;
        saved = snapshot(
          'saved-' + patches.length,
          value === null ? {} : { showSuggestions: value },
        );
      }
      await route.fulfill({ json: saved });
    });
  }
  await installAPI(page);
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('hister-show-suggestions', 'true');
      sessionStorage.setItem('seeded', '1');
    }
  });
  const control = await openPreferences(page);
  await expect(control).not.toBeChecked();
  expect(patches).toEqual([]);
  await control.check();
  await expect
    .poll(() => patches)
    .toEqual([{ revision: 'first', changes: { showSuggestions: true } }]);

  const second = await browser.newPage();
  try {
    await installAPI(second);
    await expect(await openPreferences(second)).toBeChecked();
    expect(await second.evaluate(() => localStorage.getItem('hister-show-suggestions'))).toBeNull();
  } finally {
    await second.close();
  }

  await page.getByRole('button', { name: 'Use default for Show suggestions' }).click();
  await expect
    .poll(() => patches[1])
    .toEqual({ revision: 'saved-1', changes: { showSuggestions: null } });
  await expect(control).not.toBeChecked();
  await page.route('**/api/logout', (route) => {
    config.authenticated = false;
    return route.fulfill({ json: {} });
  });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Open navigation menu' }).click();
  await page.getByRole('menuitem', { name: 'Logout alice' }).click();
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('searchbox')).toHaveAttribute('aria-autocomplete', 'list');
  expect(await page.evaluate(() => localStorage.getItem('hister-show-suggestions'))).toBe('true');
  expect(patches).toHaveLength(2);
});

test('rapid edits use the revision from the preceding save', async ({ page }) => {
  await mockAPI(page, { config: alice });
  const release = Promise.withResolvers<void>();
  const patches: unknown[] = [];
  await page.route('**/api/preferences', async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: snapshot('first', {}) });
    const patch = route.request().postDataJSON();
    patches.push(patch);
    if (patches.length === 1) await release.promise;
    await route.fulfill({ json: snapshot('next-' + patches.length, patch.changes) });
  });
  const control = await openPreferences(page);
  try {
    await control.check();
    await expect.poll(() => patches.length).toBe(1);
    await expect(page.getByRole('searchbox')).toHaveAttribute('aria-autocomplete', 'list');
    await control.uncheck();
    await expect(page.getByRole('searchbox')).toHaveAttribute('aria-autocomplete', 'none');
    expect(patches).toHaveLength(1);
  } finally {
    release.resolve();
  }
  await expect
    .poll(() => patches)
    .toEqual([
      { revision: 'first', changes: { showSuggestions: true } },
      { revision: 'next-1', changes: { showSuggestions: false } },
    ]);
  await expect(control).not.toBeChecked();
  await expect(
    page.getByRole('button', { name: 'Use default for Show suggestions' }),
  ).toBeVisible();
});

test('a failed account save can be retried without writing the browser preference', async ({
  page,
}) => {
  await mockAPI(page, { config: alice });
  const patches: unknown[] = [];
  const release = Promise.withResolvers<void>();
  await page.route('**/api/preferences', async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: snapshot('first', {}) });
    patches.push(route.request().postDataJSON());
    if (patches.length === 1) {
      await release.promise;
      return route.fulfill({ status: 503 });
    }
    return route.fulfill({ json: snapshot('saved', { showSuggestions: true }) });
  });
  const control = await openPreferences(page);
  try {
    await control.check();
    await expect(page.getByText('Saving preferences…')).toBeVisible();
    await page.getByRole('link', { name: 'My preferences', exact: true }).click();
    await expect(page).toHaveURL('/preferences');
    await expect(page.getByText('Saving preferences…')).toBeVisible();
  } finally {
    release.resolve();
  }
  await expect(page.getByText('Could not save account preferences.')).toBeVisible();
  await expect(control).toBeChecked();
  expect(await page.evaluate(() => localStorage.getItem('hister-show-suggestions'))).toBeNull();
  await page.getByRole('button', { name: 'Retry save' }).click();
  await expect(page.getByRole('button', { name: 'Retry save' })).toHaveCount(0);
  const patch = { revision: 'first', changes: { showSuggestions: true } };
  await expect.poll(() => patches).toEqual([patch, patch]);
  await expect(control).toBeEnabled();
});

for (const useMine of [false, true]) {
  test(`a same field conflict shows both choices and keeps the ${useMine ? 'local' : 'saved'} one`, async ({
    page,
  }) => {
    await mockAPI(page, { config: alice });
    let saved = snapshot('first', { theme: 'system' });
    const patches: unknown[] = [];
    await page.route('**/api/preferences', (route) => {
      if (route.request().method() === 'PATCH') {
        const patch = route.request().postDataJSON();
        patches.push(patch);
        if (patch.revision !== saved.revision) return route.fulfill({ status: 409 });
        saved = snapshot('resolved', patch.changes.theme === null ? {} : patch.changes);
      }
      return route.fulfill({ json: saved });
    });
    await page.goto('/preferences');
    const theme = page.getByRole('combobox', { name: 'Theme', exact: true });
    await expect(theme).toHaveValue('system');
    saved = snapshot('remote', { theme: 'dark' });
    await theme.selectOption('');
    const conflict = page.getByRole('group', { name: 'Theme conflict' });
    await expect(conflict.getByRole('definition')).toHaveText(['Use instance default', 'Dark']);
    await expect(conflict.getByRole('term')).toHaveText(['Your choice', 'Saved choice']);
    await expect(conflict.getByRole('alert')).toBeVisible();
    expect(patches).toHaveLength(1);
    await conflict
      .getByRole('button', { name: useMine ? 'Keep my choice' : 'Use saved choice' })
      .click();
    await expect(conflict).toHaveCount(0);
    await expect(theme).toBeEnabled();
    await expect(theme).toHaveValue(useMine ? '' : 'dark');
    expect(saved.overrides).toEqual(useMine ? {} : { theme: 'dark' });
    expect(patches).toHaveLength(useMine ? 2 : 1);
  });
}

test('two tabs can save different fields from the same starting revision', async ({
  page,
  context,
}) => {
  const other = await context.newPage();
  let saved = snapshot('initial', {});
  const accepted: unknown[] = [];
  for (const tab of [page, other]) {
    await mockAPI(tab, { config: alice });
    await tab.route('**/api/preferences', (route) => {
      if (route.request().method() === 'PATCH') {
        const patch = route.request().postDataJSON();
        if (patch.revision !== saved.revision) return route.fulfill({ status: 409 });
        accepted.push(patch);
        saved = snapshot(String(accepted.length), { ...saved.overrides, ...patch.changes });
      }
      return route.fulfill({ json: saved });
    });
    await tab.goto('/preferences');
    await expect(tab.getByRole('combobox', { name: 'Theme' })).toBeEnabled();
  }
  await page.getByRole('combobox', { name: 'Theme' }).selectOption('light');
  await expect.poll(() => saved.overrides.theme).toBe('light');
  await other.getByRole('checkbox', { name: 'Show suggestions' }).check();
  await expect.poll(() => saved.overrides).toEqual({ theme: 'light', showSuggestions: true });
  await expect(other.getByRole('combobox', { name: 'Theme' })).toHaveValue('light');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('checkbox', { name: 'Show suggestions' })).toBeChecked();
  expect(accepted).toEqual([
    { revision: 'initial', changes: { theme: 'light' } },
    { revision: '1', changes: { showSuggestions: true } },
  ]);
});

for (const interruptRead of [false, true]) {
  test(`a lost response is reconciled ${interruptRead ? 'after retrying the read' : 'immediately'} without a duplicate write`, async ({
    page,
  }) => {
    await mockAPI(page, { config: alice });
    let saved = snapshot('initial', {});
    const methods: string[] = [];
    await page.route('**/api/preferences', (route) => {
      methods.push(route.request().method());
      if (route.request().method() === 'PATCH') {
        saved = snapshot('committed', route.request().postDataJSON().changes);
        return route.abort('failed');
      }
      if (interruptRead && methods.length === 3) return route.fulfill({ status: 503 });
      return route.fulfill({ json: saved });
    });
    await page.goto('/preferences');
    const theme = page.getByRole('combobox', { name: 'Theme' });
    await theme.selectOption('dark');
    await expect.poll(() => methods).toEqual(['GET', 'PATCH', 'GET']);
    if (interruptRead) {
      await page.getByRole('button', { name: 'Retry save' }).click();
      await expect.poll(() => methods).toEqual(['GET', 'PATCH', 'GET', 'GET']);
    }
    await expect(theme).toBeEnabled();
    await expect(theme).toHaveValue('dark');
    await expect(page.getByRole('button', { name: 'Retry save' })).toHaveCount(0);
  });
}

test('an account read must match the current identity before edits are enabled', async ({
  page,
}) => {
  await mockAPI(page, { config: alice });
  let reads = 0;
  await page.route('**/api/preferences', (route) => {
    expect(route.request().method()).toBe('GET');
    reads++;
    return route.fulfill({
      json: snapshot('revision', { showSuggestions: true }, reads === 1 ? 9 : alice.userId),
    });
  });
  const control = await openPreferences(page);
  await expect(page.getByText('Could not load account preferences.')).toBeVisible();
  await expect(control).toBeDisabled();
  await expect(control).not.toBeChecked();
  await page.getByRole('button', { name: 'Retry load' }).click();
  await expect(control).toBeEnabled();
  await expect(control).toBeChecked();
});

for (const status of [200, 503]) {
  test(`an account switch discards queued edits and a delayed ${status} response`, async ({
    page,
  }) => {
    const config = { ...alice };
    await mockAPI(page, { config });
    const reads: number[] = [];
    const patches: unknown[] = [];
    const release = Promise.withResolvers<void>();
    await page.route('**/api/preferences', async (route) => {
      if (route.request().method() === 'GET') {
        reads.push(config.userId);
        return route.fulfill({ json: snapshot(config.username, {}, config.userId) });
      }
      const patch = route.request().postDataJSON();
      patches.push(patch);
      if (patch.revision === 'alice') {
        await release.promise;
        return route.fulfill({ status, json: snapshot('old-save', { showSuggestions: true }) });
      }
      return route.fulfill({ json: snapshot('new-save', patch.changes, config.userId) });
    });
    const control = await openPreferences(page);
    try {
      await control.check();
      await expect.poll(() => patches.length).toBe(1);
      await control.uncheck();
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Open navigation menu' }).click();
      await page.getByRole('menuitem', { name: 'Instance settings', exact: true }).click();
      Object.assign(config, { userId: 9, username: 'bob' });
      await page.getByRole('button', { name: 'Refresh settings' }).click();
      await expect.poll(() => reads).toEqual([7, 9]);
    } finally {
      release.resolve();
    }
    await page.goBack();
    await page.getByRole('button', { name: 'Actions', exact: true }).click();
    await expect(control).toBeEnabled();
    await expect(control).not.toBeChecked();
    await control.check();
    await expect
      .poll(() => patches)
      .toEqual([
        { revision: 'alice', changes: { showSuggestions: true } },
        { revision: 'bob', changes: { showSuggestions: true } },
      ]);
    expect(await page.evaluate(() => localStorage.getItem('hister-show-suggestions'))).toBeNull();
  });
}

test('visitors and shared credentials use browser storage without account requests', async ({
  page,
}) => {
  const config = { ...alice };
  await mockAPI(page, { config });
  const requests: string[] = [];
  await page.route('**/api/preferences', (route) => {
    requests.push(route.request().method());
    return route.fulfill({ status: 403 });
  });
  let value = false;
  for (const identity of [
    { authMode: 'none', authenticated: true, userId: 0 },
    { authMode: 'token', authenticated: true, userId: 0 },
    { authMode: 'user', authenticated: false, userId: 7 },
    { authMode: 'user', authenticated: true, userId: 0 },
  ]) {
    Object.assign(config, identity);
    const control = await openPreferences(page);
    await expect(control).toBeChecked({ checked: value });
    value = !value;
    await control.setChecked(value);
    expect(await page.evaluate(() => localStorage.getItem('hister-show-suggestions'))).toBe(
      String(value),
    );
  }
  expect(requests).toEqual([]);
});

test('the header and My preferences distinguish the device theme from the instance default', async ({
  page,
}) => {
  await mockAPI(page, { config: { colorScheme: 'dark' } });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/preferences');
  const theme = page.getByRole('combobox', { name: 'Theme', exact: true });
  const menu = page.getByRole('button', { name: 'Open navigation menu' });
  await expect(theme).toHaveValue('');
  await expect(theme).toHaveAccessibleDescription('Instance default (Dark)');
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
  await menu.click();
  await page.getByRole('menuitemradio', { name: 'Use device theme' }).click();
  await expect(theme).toHaveValue('system');
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
  await page.reload();
  await expect(theme).toHaveValue('system');
  await theme.selectOption('light');
  await menu.click();
  await expect(page.getByRole('menuitemradio', { name: 'Light', exact: true })).toBeChecked();
  await page.getByRole('menuitemradio', { name: 'Use instance default' }).click();
  await expect(theme).toHaveValue('');
  await page.reload();
  await expect(theme).toHaveValue('');
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
});

for (const legacy of ['dark', 'light']) {
  test(`a legacy ${legacy} theme survives migration and stays reset across reload`, async ({
    page,
  }) => {
    const instance = legacy === 'light' ? 'dark' : 'light';
    await mockAPI(page, { config: { colorScheme: instance } });
    await page.addInitScript((mode) => localStorage.setItem('mode-watcher-mode', mode), legacy);
    await page.goto('/preferences');
    const theme = page.getByRole('combobox', { name: 'Theme', exact: true });
    await expect(theme).toHaveValue(legacy);
    await expect(page.locator('html')).toHaveCSS('color-scheme', legacy);
    await theme.selectOption('');
    await page.reload();
    await expect(theme).toHaveValue('');
    await expect(page.locator('html')).toHaveCSS('color-scheme', instance);
    expect(await page.evaluate(() => localStorage.getItem('hister-theme-preference'))).toBe('');
  });
}

test('a saved browser theme paints before configuration arrives', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.addInitScript(() => {
    localStorage.setItem('hister-theme-preference', 'dark');
    localStorage.setItem('mode-watcher-mode', 'light');
  });
  await mockAPI(page);
  const release = Promise.withResolvers<void>();
  await page.route('**/api/config', async (route) => {
    await release.promise;
    await route.fallback();
  });
  try {
    await page.goto('/preferences', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
  } finally {
    release.resolve();
  }
});

test('a named account theme stays out of browser storage and logout restores the guest theme', async ({
  page,
}) => {
  const config = { ...alice, colorScheme: 'dark' };
  await mockAPI(page, { config });
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('hister-theme-preference', 'light');
      sessionStorage.setItem('seeded', '1');
    }
  });
  let saved = 'system';
  const patches: unknown[] = [];
  await page.route('**/api/preferences', (route) => {
    if (route.request().method() === 'PATCH') {
      const patch = route.request().postDataJSON();
      patches.push(patch);
      saved = patch.changes.theme;
    }
    return route.fulfill({
      json: { user_id: 7, revision: String(patches.length), overrides: { theme: saved } },
    });
  });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/preferences');
  const theme = page.getByRole('combobox', { name: 'Theme', exact: true });
  await expect(theme).toHaveValue('system');
  await page.getByRole('button', { name: 'Open navigation menu' }).click();
  await page.getByRole('menuitemradio', { name: 'Dark', exact: true }).click();
  await expect.poll(() => patches).toEqual([{ revision: '0', changes: { theme: 'dark' } }]);
  await page.reload();
  await expect(theme).toHaveValue('dark');
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
  expect(await page.evaluate(() => localStorage.getItem('hister-theme-preference'))).toBe('light');
  expect(await page.evaluate(() => localStorage.getItem('mode-watcher-mode'))).not.toBe('dark');
  await page.route('**/api/logout', (route) => {
    config.authenticated = false;
    return route.fulfill({ json: {} });
  });
  await page.getByRole('button', { name: 'Open navigation menu' }).click();
  await page.getByRole('menuitem', { name: 'Logout alice' }).click();
  await expect(page).toHaveURL('/');
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'light');
  expect(patches).toHaveLength(1);
});

test('the device theme and temporary changes work when storage reads are denied', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.addInitScript(() => {
    Storage.prototype.getItem = () => {
      throw new DOMException('Storage read denied', 'SecurityError');
    };
  });
  await mockAPI(page);
  await page.goto('/preferences');
  const theme = page.getByRole('combobox', { name: 'Theme', exact: true });
  await expect(theme).toBeEnabled();
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
  await theme.selectOption('light');
  await expect(page.getByText('Changes apply to this tab', { exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'light');
  await page.reload();
  await expect(theme).toHaveValue('');
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
});

test('browser theme edits update guest tabs and leave an open account theme alone', async ({
  page,
  context,
}) => {
  const guestTab = await context.newPage();
  const accountTab = await context.newPage();
  for (const guest of [page, guestTab]) {
    await mockAPI(guest, { config: { colorScheme: 'light' } });
    await guest.goto('/preferences');
  }
  await mockAPI(accountTab, { config: { ...alice, colorScheme: 'dark' } });
  const writes: string[] = [];
  await accountTab.route('**/api/preferences', (route) => {
    if (route.request().method() !== 'GET') writes.push(route.request().method());
    return route.fulfill({
      json: { user_id: 7, revision: 'first', overrides: { theme: 'light' } },
    });
  });
  await accountTab.goto('/preferences');
  const theme = (tab: Page) => tab.getByRole('combobox', { name: 'Theme', exact: true });
  await expect(theme(accountTab)).toHaveValue('light');
  await theme(page).selectOption('dark');
  await expect(theme(guestTab)).toHaveValue('dark');
  await expect(guestTab.locator('html')).toHaveCSS('color-scheme', 'dark');
  await expect(accountTab.locator('html')).toHaveCSS('color-scheme', 'light');
  await theme(guestTab).selectOption('');
  await expect(theme(page)).toHaveValue('');
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'light');
  expect(writes).toEqual([]);
});

test('restoring a suspended tab verifies the owner before exposing or retrying pending edits', async ({
  page,
}) => {
  const config = { ...alice };
  await mockAPI(page, { config });
  const writes: unknown[] = [];
  await page.route('**/api/preferences', (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill({
        json: snapshot(
          config.username,
          config.userId === 7 ? { theme: 'dark' } : { theme: 'system' },
          config.userId,
        ),
      });
    }
    writes.push(route.request().postDataJSON());
    return route.fulfill({ status: 503 });
  });
  await page.goto('/preferences');
  const theme = page.getByRole('combobox', { name: 'Theme' });
  await expect(theme).toHaveValue('dark');
  await theme.selectOption('light');
  await expect(page.getByRole('button', { name: 'Retry save' })).toBeVisible();
  Object.assign(config, { username: 'bob', userId: 9 });
  const release = Promise.withResolvers<void>();
  let checks = 0;
  await page.route('**/api/config', async (route) => {
    checks++;
    await release.promise;
    if (checks === 1) return route.fulfill({ status: 503 });
    await route.fallback();
  });
  try {
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      window.dispatchEvent(new Event('focus'));
    });
    await expect.poll(() => checks).toBe(1);
    await expect(theme).toBeDisabled();
    await expect(theme).toHaveValue('');
    await expect(page.getByRole('button', { name: 'Retry save' })).toHaveCount(0);
  } finally {
    release.resolve();
  }
  await page.getByRole('button', { name: 'Retry connection' }).click();
  await expect(theme).toHaveValue('system');
  await expect(theme).toBeEnabled();
  await expect(page.getByText('Saved to your account, bob')).toBeVisible();
  expect(writes).toEqual([{ revision: 'alice', changes: { theme: 'light' } }]);
});

test('recovering a lost save preserves newer edits queued while it was in flight', async ({
  page,
}) => {
  await mockAPI(page, { config: alice });
  const release = Promise.withResolvers<void>();
  let saved = snapshot('initial', {});
  const patches: unknown[] = [];
  await page.route('**/api/preferences', async (route) => {
    if (route.request().method() === 'PATCH') {
      const patch = route.request().postDataJSON();
      patches.push(patch);
      if (patch.revision !== saved.revision) return route.fulfill({ status: 409 });
      saved = snapshot(String(patches.length), { ...saved.overrides, ...patch.changes });
      if (patches.length === 1) {
        await release.promise;
        return route.abort('failed');
      }
    }
    return route.fulfill({ json: saved });
  });
  await page.goto('/preferences');
  const theme = page.getByRole('combobox', { name: 'Theme' });
  try {
    await theme.selectOption('dark');
    await expect.poll(() => patches.length).toBe(1);
    await theme.selectOption('light');
    await page.getByRole('checkbox', { name: 'Show suggestions' }).check();
  } finally {
    release.resolve();
  }
  await expect.poll(() => saved.overrides).toEqual({ theme: 'light', showSuggestions: true });
  expect(patches).toEqual([
    { revision: 'initial', changes: { theme: 'dark' } },
    { revision: '1', changes: { theme: 'light', showSuggestions: true } },
  ]);
});

test('an independent queued edit saves while a conflicting choice awaits a decision', async ({
  page,
}) => {
  await mockAPI(page, { config: alice });
  let saved = snapshot('first', { theme: 'system' });
  const release = Promise.withResolvers<void>();
  const attempted: unknown[] = [];
  await page.route('**/api/preferences', async (route) => {
    if (route.request().method() === 'PATCH') {
      const patch = route.request().postDataJSON();
      attempted.push(patch);
      if (attempted.length === 1) await release.promise;
      if (patch.revision !== saved.revision) return route.fulfill({ status: 409 });
      saved = snapshot('merged', { ...saved.overrides, ...patch.changes });
    }
    return route.fulfill({ json: saved });
  });
  await page.goto('/preferences');
  const theme = page.getByRole('combobox', { name: 'Theme' });
  try {
    await expect(theme).toHaveValue('system');
    await theme.selectOption('light');
    await expect.poll(() => attempted.length).toBe(1);
    saved = snapshot('remote', { theme: 'dark' });
    await page.getByRole('checkbox', { name: 'Show suggestions' }).check();
  } finally {
    release.resolve();
  }
  const conflict = page.getByRole('group', { name: 'Theme conflict' });
  await expect(conflict.getByRole('definition')).toHaveText(['Light', 'Dark']);
  expect(saved.overrides).toEqual({ theme: 'dark', showSuggestions: true });
  expect(attempted[1]).toEqual({ revision: 'remote', changes: { showSuggestions: true } });
  // The saved choice can change again while the user is deciding.
  saved = snapshot('third', { showSuggestions: true });
  await conflict.getByRole('button', { name: 'Keep my choice' }).click();
  await expect(conflict.getByRole('definition')).toHaveText(['Light', 'Use instance default']);
  await conflict.getByRole('button', { name: 'Use saved choice' }).click();
  await expect(theme).toHaveValue('');
  await expect(theme).toBeEnabled();
  expect(attempted).toHaveLength(3);
});

test('a visible tab keeps its painted theme until the refreshed account choice arrives', async ({
  page,
}) => {
  await mockAPI(page, { config: { ...alice, colorScheme: 'light' } });
  const release = Promise.withResolvers<void>();
  let reads = 0;
  await page.route('**/api/preferences', async (route) => {
    reads++;
    if (reads > 1) await release.promise;
    return route.fulfill({
      json: snapshot(String(reads), { theme: reads === 1 ? 'dark' : 'light' }),
    });
  });
  await page.goto('/preferences');
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
  const verify = Promise.withResolvers<void>();
  let checking = false;
  await page.route('**/api/config', async (route) => {
    checking = true;
    await verify.promise;
    await route.fallback();
  });
  try {
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect.poll(() => checking).toBe(true);
    await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
    verify.resolve();
    await expect.poll(() => reads).toBe(2);
    await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
  } finally {
    verify.resolve();
    release.resolve();
  }
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'light');
});
