// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test, type FileChooser, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { mockAPI, original, preview, previewPath } from './fixtures';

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

async function exportedPreferences(page: Page) {
  const button = page.getByRole('button', { name: 'Export preferences', exact: true });
  await expect(button).toBeEnabled();
  const [file] = await Promise.all([page.waitForEvent('download'), button.click()]);
  expect(file.suggestedFilename()).toBe('nogon-preferences.json');
  return JSON.parse(await readFile(await file.path(), 'utf8'));
}

async function choosePreferenceFile(page: Page, file: Parameters<FileChooser['setFiles']>[0]) {
  const button = page.getByRole('button', { name: 'Import preferences', exact: true });
  await expect(button).toBeEnabled();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button.click()]);
  await chooser.setFiles(file);
}

function importFile(content: string) {
  return {
    name: 'nogon-preferences.json',
    mimeType: 'application/json',
    buffer: Buffer.from(content),
  };
}

function importChoices(overrides: Record<string, unknown>) {
  return importFile(JSON.stringify({ format: 'nogon-preferences', version: 1, overrides }));
}

test('browser preference edits and resets share one save confirmation toast', async ({ page }) => {
  await mockAPI(page);
  await page.goto('/preferences');
  const notifications = page.getByRole('region', { name: /Notifications/ }).getByRole('listitem');
  const theme = page.getByRole('combobox', { name: 'Theme', exact: true });
  await expect(theme).toBeEnabled();
  await expect(notifications).toHaveCount(0);
  await theme.selectOption('dark');
  await expect(notifications).toHaveText(['Saved “Theme” in this browser.']);
  await page.getByRole('checkbox', { name: 'Show line numbers' }).check();
  await expect(notifications).toHaveText(['Saved “Show line numbers” in this browser.']);
  await theme.selectOption('');
  await expect(notifications).toHaveText(['Saved “Theme” in this browser.']);
  await page.reload();
  await expect(page.getByRole('checkbox', { name: 'Show line numbers' })).toBeChecked();
  await expect(theme).toHaveValue('');
  await expect(notifications).toHaveCount(0);
});

async function failFirstSave(page: Page) {
  const release = Promise.withResolvers<void>();
  const patches: unknown[] = [];
  let overrides = {};
  await page.route('**/api/preferences', async (route) => {
    if (route.request().method() === 'PATCH') {
      const { changes } = route.request().postDataJSON();
      patches.push(changes);
      if (patches.length === 1) {
        await release.promise;
        return route.fulfill({ status: 503 });
      }
      overrides = changes;
    }
    return route.fulfill({ json: { user_id: 7, revision: String(patches.length), overrides } });
  });
  return { release, patches };
}

for (const surface of ['code preview', 'My preferences'] as const) {
  test(`${surface} shows a pending or failed save beside the edited code display option`, async ({
    page,
  }) => {
    await mockAPI(page, { config: alice });
    await page.route('**/api/preview?*', (route) =>
      route.fulfill({
        json: {
          template: 'code',
          content: JSON.stringify({ text: 'const value = 7;', syntax: 'javascript' }),
        },
      }),
    );
    const { release, patches } = await failFirstSave(page);
    const direct = surface === 'code preview';
    await page.goto(direct ? previewPath('file:///notes/example.js') : '/preferences');
    const options = direct
      ? page.getByRole('group', { name: 'Code display options' })
      : page.getByRole('region', { name: 'Previews', exact: true });
    const numbers = options.getByRole('checkbox', { name: 'Show line numbers' });
    const wrap = options.getByRole('checkbox', { name: 'Wrap lines' });
    try {
      await numbers.check();
      await expect(options.getByRole('status')).toContainText('Show line numbers');
      await expect(numbers).toHaveAccessibleDescription(/Saving/);
      await expect(wrap).not.toHaveAccessibleDescription(/Saving/);
    } finally {
      release.resolve();
    }
    await expect(options.getByRole('alert')).toContainText('Show line numbers');
    await expect(numbers).toHaveAccessibleDescription(/Could not save/);
    await expect(wrap).not.toHaveAccessibleDescription(/Could not save/);
    await options.getByRole('button', { name: /Retry save/ }).click();
    await expect(options.getByRole('alert')).toHaveCount(0);
    await expect(numbers).toBeEnabled();
    await page.reload();
    await expect(numbers).toBeChecked();
    expect(patches).toEqual([{ showLineNumbers: true }, { showLineNumbers: true }]);
  });
}

test('the inline semantic toggle reports a failed save and retries it in place', async ({
  page,
}) => {
  await mockAPI(page, { config: { ...alice, semanticEnabled: true } });
  const { release, patches } = await failFirstSave(page);
  await page.goto('/?q=article');
  const toggle = page.getByRole('button', { name: 'Toggle semantic search' });
  const confirmation = page.getByText('Saved “Use semantic search” to your account.', {
    exact: true,
  });
  try {
    await toggle.click();
    await expect(toggle).toHaveAccessibleDescription(/Saving.*Use semantic search/);
    await expect(confirmation).toHaveCount(0);
  } finally {
    release.resolve();
  }
  await expect(toggle).toHaveAccessibleDescription(/Could not save.*Use semantic search/);
  await expect(page.getByRole('alert')).toContainText('Use semantic search');
  await expect(confirmation).toHaveCount(0);
  await page.getByRole('button', { name: /Retry save/ }).click();
  await expect(confirmation).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(toggle).toBeEnabled();
  await page.reload();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(confirmation).toHaveCount(0);
  expect(patches).toEqual([{ useSemanticSearch: true }, { useSemanticSearch: true }]);
});

for (const scope of ['account', 'browser'] as const) {
  test(`a failed initial configuration read can recover ${scope} preferences without reloading`, async ({
    page,
  }) => {
    const account = scope === 'account';
    await mockAPI(page, { config: account ? alice : {} });
    await page.addInitScript(() => localStorage.setItem('hister-theme-preference', 'light'));
    let navigations = 0;
    page.on('request', (request) => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++;
    });
    let attempts = 0;
    const retry = Promise.withResolvers<void>();
    await page.route('**/api/config', async (route) => {
      if (++attempts === 1) return route.fulfill({ status: 503 });
      await retry.promise;
      await route.fallback();
    });
    const preferenceRequests: string[] = [];
    await page.route('**/api/preferences', (route) => {
      preferenceRequests.push(route.request().method());
      return route.fulfill({ json: snapshot('saved', { theme: 'dark' }) });
    });
    const theme = page.getByRole('combobox', { name: 'Theme' });
    try {
      await page.goto('/preferences');
      await expect(page.getByRole('alert')).toHaveText('Could not load the server configuration.');
      await expect(theme).toBeDisabled();
      await expect(page.getByText('Saved in this browser', { exact: true })).toHaveCount(0);
      const button = page.getByRole('button', { name: 'Retry connection' });
      await expect(button).toBeVisible();
      if (account) await button.click();
      else await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect.poll(() => attempts).toBe(2);
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await expect(page.getByText('Loading preferences…')).toBeVisible();
      await expect(theme).toBeDisabled();
      expect(preferenceRequests).toEqual([]);
    } finally {
      retry.resolve();
    }
    await expect(
      page.getByText(account ? 'Saved to your account, alice' : 'Saved in this browser', {
        exact: true,
      }),
    ).toBeVisible();
    await expect(theme).toBeEnabled();
    await expect(theme).toHaveValue(account ? 'dark' : 'light');
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(attempts).toBe(2);
    expect(preferenceRequests).toEqual(account ? ['GET'] : []);
    expect(await page.evaluate(() => localStorage.getItem('hister-theme-preference'))).toBe(
      'light',
    );
    expect(navigations).toBe(1);
  });
}

test('preferences use the configuration recovered by Instance settings', async ({ page }) => {
  await mockAPI(page, { config: alice });
  await page.route('**/api/config', (route) => route.fulfill({ status: 503 }), { times: 1 });
  await page.route('**/api/preferences', (route) =>
    route.fulfill({ json: snapshot('saved', { theme: 'dark' }) }),
  );
  await page.goto('/settings');
  await expect(page.getByRole('button', { name: 'Refresh settings' })).toBeEnabled();
  await page.getByRole('link', { name: 'My preferences', exact: true }).click();
  await expect(page).toHaveURL('/preferences');
  const theme = page.getByRole('combobox', { name: 'Theme' });
  await expect(theme).toBeEnabled();
  await expect(theme).toHaveValue('dark');
  await expect(page.getByRole('button', { name: 'Retry connection' })).toHaveCount(0);
});

test('invalid preference imports are rejected locally before any edit and an empty export is explained', async ({
  page,
}) => {
  await mockAPI(page, { config: alice });
  const patches: unknown[] = [];
  await page.route('**/api/preferences', (route) => {
    if (route.request().method() === 'PATCH') patches.push(route.request().postDataJSON());
    return route.fulfill({ json: snapshot('initial', { theme: 'light' }) });
  });
  await page.goto('/preferences');
  const invalid = [
    [importFile('not json'), /JSON file/],
    [
      importFile('{"format":"another-tool","version":1,"overrides":{}}'),
      /Nogon preferences export/,
    ],
    [
      importFile('{"format":"nogon-preferences","version":2,"overrides":{}}'),
      /Unsupported.*version/,
    ],
    [importFile('{"format":"nogon-preferences","version":1,"overrides":[]}'), /overrides object/],
    [
      importFile(
        '{"format":"nogon-preferences","version":1,"overrides":{"theme":false,"theme":"dark"}}',
      ),
      /“theme” more than once.*Keep one entry/,
    ],
    [
      importFile(
        '{"format":"nogon-preferences","version":1,"version":1,"overrides":{"theme":"dark"}}',
      ),
      /“version” more than once.*Keep one entry/,
    ],
    [
      importFile(
        '{"format":"nogon-preferences","version":1,"overrides":{},"overrides":{"theme":"dark"}}',
      ),
      /“overrides” more than once.*Keep one entry/,
    ],
    [
      importFile(
        '{"format":"nogon-preferences","version":1,"overrides":{"theme":"light","\\u0074heme":"dark"}}',
      ),
      /“theme” more than once.*Keep one entry/,
    ],
    [importChoices({ theme: 'dark', unknownSetting: true }), /Unknown preference/],
    [importChoices({ theme: '{"theme":"light","theme":"dark"}' }), /Invalid value.*Theme/],
    [importChoices({ theme: { theme: 'dark' } }), /Invalid value.*Theme/],
    [importChoices({ theme: 'dark', showSuggestions: null }), /Invalid value.*Show suggestions/],
    [importChoices({ semanticWeight: 1.1 }), /Invalid value.*Semantic weight/],
    [importFile(' '.repeat(65537)), /64 KiB/],
  ] as const;
  for (const [file, message] of invalid) {
    await choosePreferenceFile(page, file);
    await expect(page.getByRole('alert')).toHaveText(message);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
  await choosePreferenceFile(page, importChoices({}));
  await expect(page.getByText('No preferences to import.')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Theme' })).toHaveValue('light');
  await choosePreferenceFile(
    page,
    importFile('{"format":"nogon-preferences","version":1,"overrides":{"\\u0074heme" : "dark"}}'),
  );
  const dialog = page.getByRole('dialog', { name: 'Import preferences' });
  await expect(dialog.getByRole('checkbox', { name: 'Theme' })).toHaveAccessibleDescription(
    /Light.*Dark/,
  );
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(patches).toEqual([]);
});

test('an account import reviews concurrent changes and saves the selected fields in one patch', async ({
  page,
}) => {
  const config = { ...alice };
  await mockAPI(page, { canWrite: false, config });
  const patches: unknown[] = [];
  let saved = snapshot('initial', {});
  await page.route('**/api/preferences', (route) => {
    if (route.request().method() === 'PATCH') {
      const patch = route.request().postDataJSON();
      patches.push(patch);
      saved = snapshot('imported', { ...saved.overrides, ...patch.changes });
    }
    return route.fulfill({ json: saved });
  });
  await page.goto('/preferences');
  await choosePreferenceFile(
    page,
    importChoices({ theme: 'dark', showSuggestions: false, semanticWeight: 0 }),
  );
  const dialog = page.getByRole('dialog', { name: 'Import preferences' });
  await expect(dialog).toContainText('alice');
  const theme = dialog.getByRole('checkbox', { name: 'Theme' });
  await expect(theme).toBeChecked();
  saved = snapshot('updated', { theme: 'light' });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(theme).toHaveAccessibleDescription(/Light.*Dark/);
  await expect(theme).not.toBeChecked();
  await dialog.getByRole('button', { name: 'Apply selected preferences' }).click();
  await expect(page.getByRole('combobox', { name: 'Theme' })).toHaveValue('light');
  await expect
    .poll(() => patches)
    .toEqual([{ revision: 'updated', changes: { showSuggestions: false, semanticWeight: 0 } }]);
  await expect(
    page.getByText('Saved 2 preferences to your account.', { exact: true }),
  ).toBeVisible();
  await choosePreferenceFile(page, importChoices({ theme: 'system' }));
  await theme.check();
  Object.assign(config, { userId: 8, username: 'bob' });
  saved = snapshot('bob', {}, 8);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText('Saved to your account, bob')).toBeVisible();
  await expect(dialog).toHaveCount(0);
  expect(patches).toHaveLength(1);
});

test('a rejected account preference can be discarded while independent edits save', async ({
  page,
}) => {
  await mockAPI(page, { config: alice });
  let saved = snapshot('initial', {});
  const writes: unknown[] = [];
  await page.route('**/api/preferences', (route) => {
    if (route.request().method() === 'PATCH') {
      const { changes } = route.request().postDataJSON();
      writes.push(changes);
      if ('showLineNumbers' in changes) {
        return route.fulfill({
          status: 400,
          json: {
            field: 'showLineNumbers',
            code: 'invalid_field',
            error: 'Unknown or duplicate field.',
          },
        });
      }
      saved = snapshot(String(writes.length), { ...saved.overrides, ...changes });
    }
    return route.fulfill({ json: saved });
  });
  await page.goto('/preferences');
  await choosePreferenceFile(page, importChoices({ showLineNumbers: true, theme: 'dark' }));
  await page.getByRole('button', { name: 'Apply selected preferences' }).click();
  const numbers = page.getByRole('checkbox', { name: 'Show line numbers' });
  await expect(numbers).toHaveAccessibleDescription(
    /Show line numbers.*Unknown or duplicate field/,
  );
  await expect(numbers).toBeChecked();
  await expect(page.getByRole('button', { name: 'Retry save' })).toHaveCount(0);
  await expect.poll(() => saved.overrides).toEqual({ theme: 'dark' });
  await expect(
    page.getByRole('button', { name: 'Export preferences', exact: true }),
  ).toBeDisabled();
  await page.getByRole('checkbox', { name: 'Show suggestions' }).check();
  await expect.poll(() => saved.overrides).toEqual({ theme: 'dark', showSuggestions: true });

  await page.getByRole('button', { name: 'Discard change' }).click();
  await expect(numbers).not.toBeChecked();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect((await exportedPreferences(page)).overrides).toEqual(saved.overrides);
  expect(writes).toEqual([
    { showLineNumbers: true, theme: 'dark' },
    { theme: 'dark' },
    { showSuggestions: true },
  ]);
});

test('a late field rejection leaves a newer choice eligible to save', async ({ page }) => {
  await mockAPI(page, { config: alice });
  const release = Promise.withResolvers<void>();
  const writes: unknown[] = [];
  let saved = snapshot('initial', { theme: 'system' });
  await page.route('**/api/preferences', async (route) => {
    if (route.request().method() === 'PATCH') {
      const { changes } = route.request().postDataJSON();
      writes.push(changes);
      if (changes.theme === 'dark') {
        await release.promise;
        return route.fulfill({
          status: 400,
          json: {
            field: 'theme',
            code: 'invalid_value',
            error: 'Theme unavailable.',
          },
        });
      }
      saved = snapshot('saved', changes);
    }
    return route.fulfill({ json: saved });
  });
  await page.goto('/preferences');
  const theme = page.getByRole('combobox', { name: 'Theme' });
  try {
    await theme.selectOption('dark');
    await expect.poll(() => writes.length).toBe(1);
    await theme.selectOption('light');
  } finally {
    release.resolve();
  }
  await expect.poll(() => saved.overrides.theme).toBe('light');
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(writes).toEqual([{ theme: 'dark' }, { theme: 'light' }]);
});

test('discarding a rejected reset restores the most recently confirmed account choice', async ({
  page,
}) => {
  await mockAPI(page, { config: alice });
  let saved = snapshot('initial', { theme: 'light' });
  const writes: unknown[] = [];
  await page.route('**/api/preferences', (route) => {
    if (route.request().method() === 'PATCH') {
      writes.push(route.request().postDataJSON().changes);
      return route.fulfill({
        status: 400,
        json: {
          field: 'theme',
          code: 'invalid_value',
          error: 'Choose a theme.',
        },
      });
    }
    return route.fulfill({ json: saved });
  });
  await page.goto('/preferences');
  const theme = page.getByRole('combobox', { name: 'Theme' });
  await expect(theme).toHaveValue('light');
  await theme.selectOption('');
  await expect(theme).toHaveAccessibleDescription(/Choose a theme/);
  await expect(theme).toHaveAttribute('aria-invalid', 'true');
  saved = snapshot('updated', { theme: 'dark', showSuggestions: true });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('checkbox', { name: 'Show suggestions' })).toBeChecked();
  await page.getByRole('button', { name: 'Discard change to Theme' }).click();
  await expect(theme).toHaveValue('dark');
  await expect(theme).not.toHaveAttribute('aria-invalid', 'true');
  expect(writes).toEqual([{ theme: null }]);
});

test('a partial browser import reports persisted choices and retries only the remainder', async ({
  page,
}) => {
  await mockAPI(page);
  await page.goto('/preferences');
  const attempts: string[] = [];
  await page.exposeFunction('recordPreferenceWrite', (key: string) => attempts.push(key));
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (
        this === localStorage &&
        ['hister-show-suggestions', 'hister-theme-preference'].includes(key)
      ) {
        void (
          window as unknown as { recordPreferenceWrite(key: string): void }
        ).recordPreferenceWrite(key);
        if (key === 'hister-theme-preference' && !sessionStorage.getItem('quota-available'))
          throw new DOMException('Storage full', 'QuotaExceededError');
      }
      setItem.call(this, key, value);
    };
  });
  await choosePreferenceFile(page, importChoices({ showSuggestions: false, theme: 'dark' }));
  const dialog = page.getByRole('dialog', { name: 'Import preferences' });
  await dialog.getByRole('button', { name: 'Apply selected preferences' }).click();
  await expect(dialog).toContainText(/Saved in this browser.*Show suggestions/);
  await expect(dialog).toContainText(/Only in this tab.*Theme/);
  expect(await page.evaluate(() => localStorage.getItem('hister-theme-preference'))).toBeNull();
  await page.evaluate(() => sessionStorage.setItem('quota-available', 'true'));
  await dialog.getByRole('button', { name: 'Retry saving' }).click();
  await expect(dialog).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('combobox', { name: 'Theme' })).toHaveValue('dark');
  expect(attempts.filter((key) => key === 'hister-show-suggestions')).toHaveLength(1);
  expect(attempts.filter((key) => key === 'hister-theme-preference')).toHaveLength(2);
});

test('retrying an import requires a new selection after another tab saves the same preference', async ({
  page,
  context,
}) => {
  const other = await context.newPage();
  await mockAPI(page);
  await mockAPI(other);
  await Promise.all([page.goto('/preferences'), other.goto('/preferences')]);
  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'hister-theme-preference')
        throw new DOMException('Storage full', 'QuotaExceededError');
      set.call(this, key, value);
    };
  });
  await choosePreferenceFile(page, importChoices({ theme: 'dark' }));
  const dialog = page.getByRole('dialog', { name: 'Import preferences' });
  await dialog.getByRole('button', { name: 'Apply selected preferences' }).click();
  await expect(dialog).toContainText(/Only in this tab.*Theme/);
  await other.getByRole('combobox', { name: 'Theme' }).selectOption('light');
  const theme = dialog.getByRole('checkbox', { name: 'Theme' });
  await expect(theme).toHaveAccessibleDescription(/Light.*Dark/);
  await expect(theme).not.toBeChecked();
  await expect(dialog.getByRole('button', { name: 'Retry saving' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('combobox', { name: 'Theme' })).toHaveValue('light');
});

test('an import file being read for one account cannot open a preview in another', async ({
  page,
}) => {
  const config = { ...alice };
  await mockAPI(page, { config });
  await page.route('**/api/preferences', (route) =>
    route.fulfill({ json: snapshot('current', {}, config.userId) }),
  );
  await page.goto('/preferences');
  await page.evaluate(() => {
    const read = File.prototype.text;
    File.prototype.text = async function () {
      File.prototype.text = read;
      await new Promise<void>((done) =>
        window.addEventListener('finish-file-read', () => done(), { once: true }),
      );
      return read.call(this);
    };
  });
  await choosePreferenceFile(page, importChoices({ theme: 'dark' }));
  Object.assign(config, { userId: 8, username: 'bob' });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText('Saved to your account, bob')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('finish-file-read')));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await choosePreferenceFile(page, importChoices({ showSuggestions: false }));
  const dialog = page.getByRole('dialog', { name: 'Import preferences' });
  await expect(dialog).toContainText('bob');
  await expect(dialog.getByRole('checkbox', { name: 'Show suggestions' })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: 'Theme' })).toHaveCount(0);
});

test('a preferences download imports into a fresh browser and preserves its inherited defaults', async ({
  page,
  browser,
}) => {
  await mockAPI(page, { config: { showSuggestions: false, semanticEnabled: true } });
  await page.goto('/preferences');
  await page.getByRole('combobox', { name: 'Theme' }).selectOption('dark');
  await page.getByRole('checkbox', { name: 'Use semantic search' }).check();
  await page.getByRole('slider', { name: 'Semantic weight' }).press('Home');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export preferences' }).click(),
  ]);
  const destination = await browser.newContext({
    baseURL: page.url(),
    viewport: page.viewportSize(),
  });
  try {
    const guest = await destination.newPage();
    await mockAPI(guest, {
      canWrite: false,
      config: { canConfigure: false, showSuggestions: true, semanticEnabled: false },
    });
    await guest.goto('/preferences');
    const theme = guest.getByRole('combobox', { name: 'Theme' });
    await theme.selectOption('light');
    const path = await download.path();
    await choosePreferenceFile(guest, path);
    const dialog = guest.getByRole('dialog', { name: 'Import preferences' });
    await expect(dialog).toContainText('this browser');
    const replacement = dialog.getByRole('checkbox', { name: 'Theme' });
    await expect(replacement).toHaveAccessibleDescription(/Light.*Dark/);
    await expect(replacement).not.toBeChecked();
    await expect(dialog.getByRole('checkbox', { name: 'Semantic weight' })).toBeChecked();
    await expect(
      dialog.getByRole('checkbox', { name: 'Use semantic search' }),
    ).toHaveAccessibleDescription(/unavailable/i);
    await replacement.check();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(theme).toHaveValue('light');
    expect((await exportedPreferences(guest)).overrides).toEqual({ theme: 'light' });
    await choosePreferenceFile(guest, path);
    await expect(replacement).not.toBeChecked();
    await replacement.check();
    await dialog.getByRole('button', { name: 'Apply selected preferences' }).click();
    await expect(dialog).toHaveCount(0);
    await guest.reload();
    await expect(theme).toHaveValue('dark');
    await expect(guest.getByRole('checkbox', { name: 'Show suggestions' })).toBeChecked();
    expect(await exportedPreferences(guest)).toEqual({
      format: 'nogon-preferences',
      version: 1,
      overrides: { theme: 'dark', useSemanticSearch: true, semanticWeight: 0 },
    });
  } finally {
    await destination.close();
  }
});

test('guests can export just their explicit personal preferences, including false and zero', async ({
  page,
}) => {
  await mockAPI(page, {
    canWrite: false,
    config: {
      authMode: 'user',
      authenticated: false,
      canConfigure: false,
      semanticEnabled: true,
      semanticWeight: 0.4,
    },
  });
  await page.addInitScript(() => {
    localStorage.setItem('hister-panel-width', '640');
    localStorage.setItem('hister-code-language:doc', 'css');
    localStorage.setItem('hister-access-token', 'example-token');
    localStorage.setItem('last-query', 'private query');
    localStorage.setItem('hister-code-numbers', 'invalid');
  });
  await page.goto('/preferences');
  expect(await exportedPreferences(page)).toEqual({
    format: 'nogon-preferences',
    version: 1,
    overrides: {},
  });
  const suggestions = page.getByRole('checkbox', { name: 'Show suggestions' });
  await suggestions.check();
  await suggestions.uncheck();
  await page.getByRole('checkbox', { name: 'Use semantic search' }).check();
  await page.getByRole('slider', { name: 'Semantic weight' }).press('Home');
  await page.getByRole('combobox', { name: 'Theme' }).selectOption('dark');
  await page.reload();
  expect(await exportedPreferences(page)).toEqual({
    format: 'nogon-preferences',
    version: 1,
    overrides: {
      theme: 'dark',
      showSuggestions: false,
      useSemanticSearch: true,
      semanticWeight: 0,
    },
  });
});

test('guests can include individual older semantic choices in an export without changing them', async ({
  page,
}) => {
  await mockAPI(page);
  await page.addInitScript(() => {
    localStorage.setItem('hister-semantic-on', 'false');
    localStorage.setItem('hister-semantic-weight', '0');
    localStorage.setItem('hister-semantic-threshold', '0');
    localStorage.setItem('hister-skip-delete-confirm', 'true');
  });
  await page.goto('/preferences');
  const file = {
    format: 'nogon-preferences',
    version: 1,
    overrides: { confirmDeleteResult: false },
  };
  expect(await exportedPreferences(page)).toEqual(file);
  await page
    .getByText('Older browser choices for export', { exact: true })
    .click({ timeout: 5000 });
  const options = page.getByRole('group', { name: 'Older browser choices for export' });
  await expect(options.getByRole('checkbox')).toHaveCount(2);
  const weight = options.getByRole('checkbox', { name: /Semantic weight/ });
  await expect(weight).not.toBeChecked();
  await expect(options.getByRole('checkbox', { name: /Use semantic search/ })).not.toBeChecked();
  await weight.check();
  expect(await exportedPreferences(page)).toEqual({
    ...file,
    overrides: { ...file.overrides, semanticWeight: 0 },
  });
  await page.reload();
  expect(await exportedPreferences(page)).toEqual(file);
});

test('browser export makes incidental History and panel values optional after an upgrade', async ({
  page,
}) => {
  const config = { ...alice, authenticated: false };
  await mockAPI(page, { config });
  await page.route('**/api/preferences', (route) =>
    route.fulfill({ json: snapshot('initial', {}) }),
  );
  await page.goto('/preferences');
  await page.evaluate(() => {
    localStorage.setItem('historyOpenedOnly', 'false');
    localStorage.setItem('hister-panel-open', 'true');
    localStorage.setItem('hister-history-panel-open', 'false');
  });
  await page.reload();
  const history = page.getByRole('checkbox', { name: 'Show only opened results', exact: true });
  const panel = page.getByRole('checkbox', { name: 'Open side panel in History', exact: true });
  await expect(history).not.toBeChecked();
  await expect(panel).not.toBeChecked();
  await expect(
    page.getByRole('checkbox', { name: 'Open side panel in Search', exact: true }),
  ).toBeChecked();
  expect((await exportedPreferences(page)).overrides).toEqual({});
  await page.getByText('Older browser choices for export', { exact: true }).click();
  const older = page.getByRole('group', { name: 'Older browser choices for export' });
  await expect(older.getByRole('checkbox')).toHaveCount(3);
  await older.getByRole('checkbox', { name: /Open side panel in Search/ }).check();
  expect((await exportedPreferences(page)).overrides).toEqual({ openSearchPanel: true });

  await history.check();
  await history.uncheck();
  await panel.check();
  await page.reload();
  expect((await exportedPreferences(page)).overrides).toEqual({
    historyOpenedOnly: false,
    openHistoryPanel: true,
  });

  config.authenticated = true;
  await page.reload();
  await page.getByRole('button', { name: 'Copy preferences from this browser' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('checkbox', { name: 'Show only opened results' })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: 'Open side panel in History' })).toBeChecked();
  await expect(
    dialog.getByRole('checkbox', { name: 'Open side panel in Search' }),
  ).not.toBeChecked();
});

test('account copy leaves incidental panel states unselected and keeps an older enabled History filter', async ({
  page,
}) => {
  await mockAPI(page, { config: alice });
  const writes: unknown[] = [];
  let saved = snapshot('initial', {});
  await page.route('**/api/preferences', (route) => {
    if (route.request().method() === 'PATCH') {
      const { changes } = route.request().postDataJSON();
      writes.push(changes);
      saved = snapshot('copied', changes);
    }
    return route.fulfill({ json: saved });
  });
  await page.goto('/preferences');
  await page.evaluate(() => {
    localStorage.setItem('historyOpenedOnly', 'false');
    localStorage.setItem('hister-panel-open', 'false');
    localStorage.setItem('hister-history-panel-open', 'true');
  });
  await page.reload();
  const copy = page.getByRole('button', { name: 'Copy preferences from this browser' });
  await copy.click();
  const dialog = page.getByRole('dialog');
  const opened = dialog.getByRole('checkbox', { name: 'Show only opened results' });
  await expect(opened).not.toBeChecked();
  await expect(
    dialog.getByRole('checkbox', { name: 'Open side panel in Search' }),
  ).not.toBeChecked();
  await expect(
    dialog.getByRole('checkbox', { name: 'Open side panel in History' }),
  ).not.toBeChecked();
  await expect(dialog.getByRole('button', { name: 'Apply selected preferences' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await page.evaluate(() => localStorage.setItem('historyOpenedOnly', 'true'));
  await page.reload();
  await copy.click();
  await expect(opened).toBeChecked();
  await dialog.getByRole('checkbox', { name: 'Open side panel in Search' }).check();
  await dialog.getByRole('button', { name: 'Apply selected preferences' }).click();
  await expect.poll(() => writes).toEqual([{ historyOpenedOnly: true, openSearchPanel: false }]);
});

test('account exports use confirmed account overrides and wait for failed saves to recover', async ({
  page,
}) => {
  const config = { ...alice };
  await mockAPI(page, { config });
  await page.addInitScript(() => localStorage.setItem('hister-expanded-snippets', 'true'));
  const initialRead = Promise.withResolvers<void>();
  const firstSave = Promise.withResolvers<void>();
  let attempts = 0;
  let saved = {
    showSuggestions: false,
    semanticWeight: 0,
    theme: 'light',
    unknownSetting: 'private',
  };
  await page.route('**/api/preferences', async (route) => {
    if (route.request().method() === 'PATCH') {
      if (++attempts === 1) {
        await firstSave.promise;
        return route.fulfill({ status: 503 });
      }
      saved = { ...saved, ...route.request().postDataJSON().changes };
    } else await initialRead.promise;
    return route.fulfill({ json: { user_id: 7, revision: String(attempts), overrides: saved } });
  });
  const button = page.getByRole('button', { name: 'Export preferences', exact: true });
  await page.goto('/preferences');
  try {
    await expect(page.getByText('Loading preferences…')).toBeVisible();
    await expect(button).toBeDisabled();
  } finally {
    initialRead.resolve();
  }
  const file = {
    format: 'nogon-preferences',
    version: 1,
    overrides: { showSuggestions: false, semanticWeight: 0, theme: 'light' },
  };
  expect(await exportedPreferences(page)).toEqual(file);
  try {
    await page.getByRole('combobox', { name: 'Theme' }).selectOption('dark');
    await expect(page.getByRole('combobox', { name: 'Theme' })).toHaveAccessibleDescription(
      /Saving/,
    );
    await expect(button).toBeDisabled();
  } finally {
    firstSave.resolve();
  }
  const retry = page.getByRole('button', { name: 'Retry save' });
  await expect(retry).toBeVisible();
  await expect(button).toBeDisabled();
  await retry.click();
  expect(await exportedPreferences(page)).toEqual({
    ...file,
    overrides: { ...file.overrides, theme: 'dark' },
  });
  config.authenticated = false;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText('Saved in this browser', { exact: true })).toBeVisible();
  expect(await exportedPreferences(page)).toEqual({ ...file, overrides: { expandSnippets: true } });
  expect(attempts).toBe(2);
});

test('copying browser preferences previews selected changes and saves one account patch', async ({
  page,
}) => {
  await mockAPI(page, {
    canWrite: false,
    config: { ...alice, canConfigure: false, showSuggestions: true, semanticEnabled: false },
  });
  const patches: unknown[] = [];
  let saved = snapshot('initial', { theme: 'light' });
  await page.route('**/api/preferences', (route) => {
    if (route.request().method() === 'PATCH') {
      const patch = route.request().postDataJSON();
      patches.push(patch);
      saved = snapshot('copied', { ...saved.overrides, ...patch.changes });
    }
    return route.fulfill({ json: saved });
  });
  const legacy = {
    'hister-show-suggestions': 'false',
    'hister-theme-preference': 'dark',
    'hister-skip-delete-confirm': 'true',
    'hister-semantic-on': 'false',
    'hister-semantic-weight': '0',
    'hister-semantic-threshold': '0',
    'hister-code-numbers': 'invalid',
    'hister-code-language:doc': 'javascript',
  };
  await page.goto('/preferences');
  const copy = page.getByRole('button', { name: 'Copy preferences from this browser' });
  const shortcut = page.getByRole('link', { name: 'Copy preferences from this browser' });
  await expect(page.getByRole('combobox', { name: 'Theme' })).toHaveValue('light');
  await expect(copy).toHaveCount(0);
  await expect(shortcut).toHaveCount(0);
  await page.evaluate((values) => {
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value);
  }, legacy);
  await page.reload();
  await expect(shortcut).toBeInViewport();
  await expect(copy).not.toBeInViewport();
  await shortcut.focus();
  await shortcut.press('Enter');
  await expect(copy).toBeFocused();
  await expect(copy).toBeInViewport();
  await copy.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Copy preferences from this browser' });
  const choice = (name: string) => dialog.getByRole('checkbox', { name, exact: true });
  await expect(dialog).toContainText('alice');
  await expect(dialog.getByRole('checkbox')).toHaveCount(5);
  await expect(choice('Show suggestions')).toBeChecked();
  await expect(choice('Ask before deleting a single result')).toBeChecked();
  await expect(choice('Theme')).not.toBeChecked();
  await expect(choice('Theme')).toHaveAccessibleDescription(/Light.*Dark/);
  await expect(choice('Use semantic search')).not.toBeChecked();
  await expect(choice('Semantic weight')).not.toBeChecked();
  await expect(choice('Semantic weight')).toHaveAccessibleDescription(/unavailable/i);
  await choice('Theme').check();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(copy).toBeFocused();
  expect(patches).toEqual([]);
  await copy.click();
  await expect(choice('Theme')).not.toBeChecked();
  await choice('Theme').check();
  await choice('Semantic weight').check();
  await dialog.getByRole('button', { name: 'Apply selected preferences' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Theme' })).toHaveValue('dark');
  await expect
    .poll(() => patches)
    .toEqual([
      {
        revision: 'initial',
        changes: {
          showSuggestions: false,
          confirmDeleteResult: false,
          theme: 'dark',
          semanticWeight: 0,
        },
      },
    ]);
  await page.reload();
  await expect(page.getByRole('checkbox', { name: 'Show suggestions' })).not.toBeChecked();
  expect(
    await page.evaluate(
      (keys) => Object.fromEntries(keys.map((key) => [key, localStorage.getItem(key)])),
      Object.keys(legacy),
    ),
  ).toEqual(legacy);
});

test('copying browser preferences distinguishes deliberate semantic choices after a reload', async ({
  page,
}) => {
  const config = { ...alice, authenticated: false, semanticEnabled: true };
  await mockAPI(page, { config });
  await page.route('**/api/preferences', (route) =>
    route.fulfill({ json: snapshot('initial', {}) }),
  );
  await page.goto('/preferences');
  await page.getByRole('checkbox', { name: 'Use semantic search' }).check();
  const copy = page.getByRole('button', { name: 'Copy preferences from this browser' });
  await expect(copy).toHaveCount(0);
  await page.evaluate(() => localStorage.setItem('hister-semantic-threshold', '0.45'));
  config.authenticated = true;
  await page.reload();
  await copy.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('checkbox', { name: 'Use semantic search' })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: 'Similarity threshold' })).not.toBeChecked();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  // An older client changed the raw value after this browser recorded the deliberate choice.
  await page.evaluate(() => localStorage.setItem('hister-semantic-on', 'false'));
  await page.reload();
  await copy.click();
  await expect(dialog.getByRole('checkbox', { name: 'Use semantic search' })).not.toBeChecked();
  await expect(dialog.getByRole('button', { name: 'Apply selected preferences' })).toBeDisabled();
});

test('a browser at its storage limit keeps an existing semantic choice available to copy', async ({
  page,
}) => {
  const config = { ...alice, authenticated: false, semanticEnabled: true };
  await mockAPI(page, { config });
  await page.route('**/api/preferences', (route) =>
    route.fulfill({ json: snapshot('initial', {}) }),
  );
  await page.addInitScript(() => {
    if (localStorage.getItem('hister-semantic-on') === null)
      localStorage.setItem('hister-semantic-on', 'false');
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this.getItem(key) === null) throw new DOMException('Storage full', 'QuotaExceededError');
      set.call(this, key, value);
    };
  });
  await page.goto('/preferences');
  await page.getByRole('checkbox', { name: 'Use semantic search' }).check();
  expect(await page.evaluate(() => localStorage.getItem('hister-semantic-on'))).toBe('true');
  await expect(page.getByText('Some choices apply only to this tab')).toHaveCount(0);
  config.authenticated = true;
  await page.reload();
  await page.getByRole('button', { name: 'Copy preferences from this browser' }).click();
  const choice = page.getByRole('dialog').getByRole('checkbox', { name: 'Use semantic search' });
  await expect(choice).toBeEnabled();
  await expect(choice).not.toBeChecked();
});

test('a copy preview requires a new selection after an account edit and closes on account switch', async ({
  page,
}) => {
  const config = { ...alice };
  await mockAPI(page, { config });
  const patches: unknown[] = [];
  let saved = snapshot('first', {});
  await page.route('**/api/preferences', (route) => {
    if (route.request().method() === 'PATCH') patches.push(route.request().postDataJSON());
    return route.fulfill({ json: saved });
  });
  await page.goto('/preferences');
  await page.evaluate(() => localStorage.setItem('hister-show-suggestions', 'false'));
  await page.reload();
  const copy = page.getByRole('button', { name: 'Copy preferences from this browser' });
  await copy.click();
  const dialog = page.getByRole('dialog');
  const field = dialog.getByRole('checkbox', { name: 'Show suggestions' });
  const apply = dialog.getByRole('button', { name: 'Apply selected preferences' });
  await expect(field).toBeChecked();
  saved = snapshot('updated', { showSuggestions: true });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(field).toHaveAccessibleDescription(/Current choice.*on/);
  await expect(field).not.toBeChecked();
  await expect(apply).toBeDisabled();
  await field.check();
  await expect(apply).toBeEnabled();
  Object.assign(config, { userId: 8, username: 'bob' });
  saved = snapshot('bob', {}, 8);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('Saved to your account, bob')).toBeVisible();
  expect(patches).toEqual([]);
});

test('a stale bulk copy preserves an unseen account change until the user resolves it', async ({
  page,
}) => {
  await mockAPI(page, { config: alice });
  let saved = snapshot('initial', {});
  const attempts: unknown[] = [];
  await page.route('**/api/preferences', (route) => {
    if (route.request().method() === 'PATCH') {
      const patch = route.request().postDataJSON();
      attempts.push(patch);
      if (patch.revision !== saved.revision) return route.fulfill({ status: 409 });
      saved = snapshot('copied', { ...saved.overrides, ...patch.changes });
    }
    return route.fulfill({ json: saved });
  });
  await page.goto('/preferences');
  await page.evaluate(() => {
    localStorage.setItem('hister-show-suggestions', 'false');
    localStorage.setItem('hister-theme-preference', 'dark');
  });
  await page.reload();
  await page.getByRole('button', { name: 'Copy preferences from this browser' }).click();
  saved = snapshot('newer', { theme: 'light' });
  await page.getByRole('button', { name: 'Apply selected preferences' }).click();
  const conflict = page.getByRole('group', { name: 'Theme conflict' });
  await expect(conflict).toContainText('Light');
  await conflict.getByRole('button', { name: 'Use saved choice' }).click();
  await expect(page.getByRole('combobox', { name: 'Theme' })).toHaveValue('light');
  expect(saved.overrides).toEqual({ theme: 'light', showSuggestions: false });
  expect(attempts).toEqual([
    { revision: 'initial', changes: { showSuggestions: false, theme: 'dark' } },
    { revision: 'newer', changes: { showSuggestions: false } },
  ]);
});

async function mockHistoryReads(page: Page, documents?: { opened?: object[]; indexed?: object[] }) {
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
        documents: documents?.[opened ? 'opened' : 'indexed'] ?? [
          {
            id: opened ? 12 : original,
            query: opened ? 'article' : undefined,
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

test('History can retry a failed initial configuration read before loading account entries', async ({
  page,
}) => {
  await mockAPI(page, { config: alice });
  const reads = await mockHistoryReads(page);
  await page.route('**/api/config', (route) => route.fulfill({ status: 503 }), { times: 1 });
  const preferenceRequests: string[] = [];
  await page.route('**/api/preferences', (route) => {
    preferenceRequests.push(route.request().method());
    return route.fulfill({
      json: { user_id: 7, revision: 'saved', overrides: { historyOpenedOnly: true } },
    });
  });
  await page.goto('/history');
  const retry = page.getByRole('button', { name: 'Retry connection' });
  await expect(retry).toBeVisible();
  expect(reads).toEqual({ entries: [], timeline: [] });
  expect(preferenceRequests).toEqual([]);
  await retry.click();
  await expect(page.locator('[data-result-link]')).toHaveText('Opened article');
  await expect.poll(() => reads).toEqual({ entries: [true], timeline: [true] });
  expect(preferenceRequests).toEqual(['GET']);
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

test('removing an opened History entry preserves the row on failure and other queries on success', async ({
  page,
}) => {
  await mockAPI(page);
  await mockHistoryReads(page, {
    opened: [
      { id: 12, url: original, title: 'Saved article', query: 'first' },
      { id: 11, url: original, title: 'Saved article', query: 'second' },
    ],
  });
  await page.addInitScript(() => localStorage.setItem('historyOpenedOnly', 'true'));
  const requests: unknown[] = [];
  await page.route('**/api/history', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    requests.push(route.request().postDataJSON());
    return route.fulfill({ status: requests.length === 1 ? 500 : 200, body: '' });
  });
  await page.route('**/api/delete', (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: { deleted: 0 } });
  });
  await page.goto('/history');
  const rows = page.locator('[data-result]');
  await expect(rows).toHaveCount(2);
  const remove = rows
    .filter({ hasText: 'Opened from “first”' })
    .getByRole('button', { name: 'Remove from history', exact: true });
  await remove.click();
  await expect(page.getByRole('alert')).toContainText('Could not remove the opened entry');
  await expect(rows).toHaveCount(2);
  await remove.click();
  await expect(rows).toHaveCount(1);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await rows
    .filter({ hasText: 'Opened from “second”' })
    .getByRole('button', { name: 'Remove from history' })
    .click();
  await expect(rows).toHaveCount(0);
  expect(requests).toEqual([
    { query: 'first', url: original, delete: true },
    { query: 'first', url: original, delete: true },
    { query: 'second', url: original, delete: true },
  ]);
});

test('History confirms indexed deletion and keeps both copies until the server confirms the selected ID', async ({
  page,
}) => {
  await mockAPI(page);
  const url = original + '?draft=*';
  await mockHistoryReads(page, {
    indexed: [
      { id: url, url, title: 'Shared article' },
      { id: '7:' + url, url, title: 'Personal article' },
      { url: original + '/legacy', title: 'Missing ID' },
    ],
  });
  const requests: unknown[] = [];
  await page.route('**/api/delete', (route) => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 1) return route.fulfill({ status: 500 });
    return route.fulfill({ json: { deleted: requests.length === 2 ? 0 : 1 } });
  });
  await page.goto('/history');
  const rows = page.locator('[data-result]');
  const action = rows
    .filter({ hasText: 'Personal article' })
    .getByRole('button', { name: 'Delete from index', exact: true });
  const prompt = page.getByRole('dialog', { name: 'Delete result' });
  await action.click();
  await expect(prompt).toContainText('Personal article');
  await expect(prompt).toContainText(url);
  await prompt.getByRole('button', { name: 'No', exact: true }).click();
  await expect(prompt).toHaveCount(0);
  expect(requests).toEqual([]);
  await expect(rows).toHaveCount(3);
  await expect(
    rows.filter({ hasText: 'Missing ID' }).getByRole('button', { name: 'Delete from index' }),
  ).toHaveCount(0);
  for (const message of [
    'Could not confirm deletion',
    'Document not found or unavailable for deletion',
  ]) {
    await action.click();
    await prompt.getByRole('button', { name: 'Yes, delete' }).click();
    await expect(page.getByRole('alert')).toContainText(message);
    await expect(rows).toHaveCount(3);
  }
  await action.click();
  await prompt.getByRole('button', { name: 'Yes, delete' }).click();
  await expect(page.locator('[data-result-link]')).toHaveText(['Shared article', 'Missing ID']);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(requests).toEqual(Array(3).fill({ query: 'id:"7:https://example.com/article?draft=*"' }));
});

test('switching History to opened entries dismisses an indexed deletion confirmation', async ({
  page,
  context,
}) => {
  await mockAPI(page);
  await mockHistoryReads(page);
  const requests: unknown[] = [];
  await page.route('**/api/delete', (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: { deleted: 1 } });
  });
  await page.goto('/history');
  await page.getByRole('button', { name: 'Delete from index' }).click();
  const prompt = page.getByRole('dialog', { name: 'Delete result' });
  await expect(prompt).toBeVisible();
  const other = await context.newPage();
  await mockAPI(other);
  await other.goto('/preferences');
  await other.getByRole('checkbox', { name: 'Show only opened results' }).check();
  await expect(prompt).toHaveCount(0);
  await expect(page.locator('[data-result-link]')).toHaveText('Opened article');
  await expect(page.getByRole('button', { name: 'Remove from history' })).toBeVisible();
  expect(requests).toEqual([]);
});

test('History follows the account choice to skip indexed deletion confirmation', async ({
  page,
}) => {
  await mockAPI(page, { config: alice });
  await mockHistoryReads(page, {
    indexed: [{ id: '7:' + original, url: original, title: 'Personal article' }],
  });
  await page.route('**/api/preferences', (route) =>
    route.fulfill({
      json: { user_id: 7, revision: '1', overrides: { confirmDeleteResult: false } },
    }),
  );
  const requests: unknown[] = [];
  await page.route('**/api/delete', (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: { deleted: 1 } });
  });
  await page.goto('/history');
  await page.getByRole('button', { name: 'Delete from index' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('[data-result]')).toHaveCount(0);
  expect(requests).toEqual([{ query: 'id:"7:https://example.com/article"' }]);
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
    await page.getByRole('button', { name: 'Remove from history' }).click();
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

test('switching accounts clears Search and opens a connection for the new account', async ({
  page,
}) => {
  const config = { ...alice };
  await mockAPI(page, { config });
  await page.route('**/api/preferences', (route) =>
    route.fulfill({ json: snapshot('current', {}, config.userId) }),
  );
  const searches: string[] = [];
  const connections: string[] = [];
  const closed: string[] = [];
  await page.routeWebSocket('**/search', (socket) => {
    const owner = config.username;
    connections.push(owner);
    socket.onClose(() => closed.push(owner));
    socket.onMessage((message) => {
      const { text } = JSON.parse(String(message));
      searches.push(`${owner}: ${text}`);
      socket.send(
        JSON.stringify({
          documents: [{ url: original, title: `${owner}'s article`, domain: 'example.com' }],
          total: 1,
        }),
      );
    });
  });
  await page.goto('/?q=first');
  const result = page.locator('[data-result-link]');
  await expect(result).toHaveText("alice's article");
  const refreshed = page.waitForResponse('**/api/preferences');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await refreshed;
  await expect(result).toHaveText("alice's article");
  expect(connections).toEqual(['alice']);

  Object.assign(config, { userId: 8, username: 'bob' });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('searchbox')).toHaveValue('');
  await expect(result).toHaveCount(0);
  await page.getByRole('searchbox').fill('second');
  await expect(result).toHaveText("bob's article");
  expect(connections).toEqual(['alice', 'bob']);
  await expect.poll(() => closed).toContain('alice');
  expect(searches).toEqual(['alice: first', 'bob: second']);
});

test('signing out clears the open preview and its document address', async ({ page }) => {
  const config = { ...alice };
  await mockAPI(page, { config });
  await page.route('**/api/preferences', (route) =>
    route.fulfill({ json: snapshot('current', {}, config.userId) }),
  );
  const previewReads: number[] = [];
  await page.route('**/api/preview?*', (route) => {
    previewReads.push(config.userId);
    return route.fulfill({ json: preview });
  });
  await page.goto(previewPath());
  await expect(page.getByText('Saved article content')).toBeVisible();
  Object.assign(config, { userId: 0, username: '', authenticated: false });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('searchbox')).toBeVisible();
  await expect(page).toHaveURL('/');
  await expect(page.getByText('Saved article content')).toHaveCount(0);
  expect(previewReads).toEqual([alice.userId]);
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

test('search help takes a visitor to their preference transfers before searching', async ({
  page,
}) => {
  await mockAPI(page, {
    canWrite: false,
    config: { authMode: 'user', authenticated: false, public: true, canConfigure: false },
  });
  await page.goto('/help');
  const contents = page.getByRole('navigation', { name: 'On this page' });
  await contents.getByRole('link', { name: 'Personal preferences' }).click();
  await expect(page).toHaveURL(/\/help#preferences$/);
  const section = page.getByRole('region', { name: 'Personal preferences' });
  await section.getByRole('link', { name: 'Transfer preferences' }).click();
  await expect(page.getByRole('heading', { name: 'Transfer preferences' })).toBeInViewport();
  const transfers = page.getByRole('region', { name: 'Transfer preferences' });
  await expect(transfers.getByRole('button', { name: 'Export preferences' })).toBeEnabled();
  await expect(transfers.getByRole('button', { name: 'Import preferences' })).toBeEnabled();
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
  await expect(page.getByRole('main').getByRole('heading', { level: 2 })).toHaveText([
    'Appearance',
    'Search',
    'Previews',
    'History and actions',
    'Transfer preferences',
  ]);
  await expect(page.getByRole('combobox', { name: 'Theme' })).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Export preferences' })).not.toBeInViewport();
  await expect(page.getByRole('link', { name: 'Copy preferences from this browser' })).toHaveCount(
    0,
  );
  const search = page.getByRole('region', { name: 'Search', exact: true });
  const control = search.getByRole('checkbox', { name: 'Show suggestions', exact: true });
  await expect(control).toBeChecked();
  await expect(search.getByText('Using instance default (on)', { exact: true })).toBeVisible();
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
    await expect(control).toHaveAccessibleDescription('Using instance default (on)');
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

test('an error naming an unsent field can be retried without writing the browser preference', async ({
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
      return route.fulfill({
        status: 400,
        json: { field: 'theme', code: 'invalid_value', error: 'Choose a theme.' },
      });
    }
    return route.fulfill({ json: snapshot('saved', { showSuggestions: true }) });
  });
  const control = await openPreferences(page);
  try {
    await control.check();
    await expect(control).toHaveAccessibleDescription(/Saving/);
    await page.getByRole('link', { name: 'My preferences', exact: true }).click();
    await expect(page).toHaveURL('/preferences');
    await expect(control).toHaveAccessibleDescription(/Saving/);
  } finally {
    release.resolve();
  }
  await expect(control).toHaveAccessibleDescription(/Could not save/);
  await expect(page.getByRole('button', { name: /Discard change/ })).toHaveCount(0);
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
    await expect(page.getByText('Saved “Theme” to your account.', { exact: true })).toBeVisible();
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
  await expect(theme.locator('option:checked')).toHaveText('Use instance default (Dark)');
  await expect(theme).toHaveAccessibleDescription('Using instance default (Dark)');
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
  await menu.click();
  await expect(
    page.getByRole('menuitemradio', { name: 'Use instance default (Dark)' }),
  ).toBeChecked();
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
  await expect(page.getByText('Saved “Theme” in this browser.', { exact: true })).toHaveCount(0);
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'light');
  expect(await exportedPreferences(page)).toEqual({
    format: 'nogon-preferences',
    version: 1,
    overrides: { theme: 'light' },
  });
  await choosePreferenceFile(page, importChoices({ showSuggestions: false }));
  const dialog = page.getByRole('dialog', { name: 'Import preferences' });
  await expect(dialog).toContainText('this tab');
  await dialog.getByRole('button', { name: 'Apply selected preferences' }).click();
  await expect(dialog).toContainText(/Only in this tab.*Show suggestions/);
  await dialog.getByRole('button', { name: 'Done' }).click();
  expect((await exportedPreferences(page)).overrides).toEqual({
    theme: 'light',
    showSuggestions: false,
  });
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
  await expect(guestTab.getByText('Saved “Theme” in this browser.', { exact: true })).toHaveCount(
    0,
  );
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
