// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test, type Page } from '@playwright/test';
import { mockAPI } from './fixtures';

const alice = { authMode: 'user', userId: 7, username: 'alice', authenticated: true, public: true };
const snapshot = (revision: string, overrides: { showSuggestions?: boolean }, user_id = 7) => ({
  user_id,
  revision,
  overrides,
});

async function openPreferences(page: Page) {
  await page.goto('/?q=sve');
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  return page.getByRole('checkbox', { name: 'Show suggestions' });
}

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

test('a conflicting revision can be refreshed before editing again', async ({ page }) => {
  await mockAPI(page, { config: alice });
  let reads = 0;
  const patches: unknown[] = [];
  await page.route('**/api/preferences', (route) => {
    if (route.request().method() === 'GET') {
      reads++;
      return route.fulfill({
        json: reads === 1 ? snapshot('first', {}) : snapshot('remote', { showSuggestions: false }),
      });
    }
    patches.push(route.request().postDataJSON());
    return patches.length === 1
      ? route.fulfill({ status: 409 })
      : route.fulfill({ json: snapshot('saved', { showSuggestions: true }) });
  });
  const control = await openPreferences(page);
  await control.check();
  await expect(
    page.getByText('Account preferences changed. Refresh to use the saved values.'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Refresh preferences' }).click();
  await expect(control).not.toBeChecked();
  await expect(
    page.getByRole('button', { name: 'Use default for Show suggestions' }),
  ).toBeVisible();
  expect(patches).toHaveLength(1);
  await control.check();
  await expect
    .poll(() => patches[1])
    .toEqual({ revision: 'remote', changes: { showSuggestions: true } });
});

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
