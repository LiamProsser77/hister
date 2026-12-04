// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { mockAPI, original, preview, previewPath } from './fixtures';
import { emptySearchCapabilities } from '../../src/lib/search-schema';
import { isPreferenceChange, preferenceFields } from '../../src/lib/preferences';
import preferenceContract from '../../../../server/testdata/preference_changes.json' with { type: 'json' };

test('the personal preference catalog accepts the shared patch examples', () => {
  expect(Object.keys(preferenceFields).sort()).toEqual(preferenceContract.keys);
  for (const { key, value, valid } of preferenceContract.examples) {
    expect(isPreferenceChange(key, value), JSON.stringify({ key, value })).toBe(valid);
  }
});

async function mockSemanticResults(page: Page) {
  const queries: { text: string; semantic_enabled: boolean; semantic_threshold: number }[] = [];
  await page.routeWebSocket('**/search', (socket) => {
    socket.onMessage((message) => {
      const query = JSON.parse(String(message));
      queries.push(query);
      const keyword = { id: 'one', title: 'Keyword match', url: original, score: 10 };
      const similar = { id: 'two', title: 'Similar match', url: original + '/similar' };
      socket.send(
        JSON.stringify({
          documents: [keyword],
          semantic_hits: query.semantic_enabled
            ? [{ doc_id: 'two', similarity: 1, document: similar }]
            : [],
          total: 1,
        }),
      );
    });
  });
  return queries;
}

test('Search Actions keeps keyboard focus through preferences, resets and exports', async ({
  page,
}) => {
  await mockAPI(page, {
    canWrite: false,
    config: {
      showSuggestions: true,
      semanticEnabled: true,
      disablePreviews: true,
      semanticWeight: 0.4,
    },
  });
  await page.addInitScript(() => {
    localStorage.setItem('hister-show-suggestions', 'false');
    localStorage.setItem('hister-semantic-on', 'true');
  });
  await page.goto('/?q=article');
  await expect(page.locator('[data-result]')).toHaveCount(1);
  const actions = page.getByRole('button', { name: 'Actions', exact: true });
  await actions.press('Enter');
  const suggestions = page.getByRole('checkbox', { name: 'Show suggestions' });
  const reset = page.getByRole('button', { name: 'Use default for Show suggestions' });
  await expect(suggestions).toBeFocused();
  for (const control of [
    reset,
    page.getByRole('checkbox', { name: 'Open results in a new tab' }),
    page.getByRole('checkbox', { name: 'Always expand snippets' }),
    page.getByRole('checkbox', { name: 'Use semantic search' }),
    page.getByRole('button', { name: 'Use default for Use semantic search' }),
    page.getByRole('slider', { name: 'Similarity threshold' }),
    page.getByRole('slider', { name: 'Semantic weight' }),
  ]) {
    await page.keyboard.press('Tab');
    await expect(control).toBeFocused();
  }
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('slider', { name: 'Semantic weight' })).toHaveValue('0.45');
  const link = page.getByRole('link', { name: 'My preferences', exact: true });
  for (const control of [
    page.getByRole('button', { name: 'Use default for Semantic weight' }),
    link,
    page.getByRole('button', { name: 'Pin search', exact: true }),
    page.getByRole('button', { name: 'JSON', exact: true }),
    page.getByRole('button', { name: 'CSV', exact: true }),
    page.getByRole('button', { name: 'RSS', exact: true }),
    suggestions,
  ]) {
    await page.keyboard.press('Tab');
    await expect(control).toBeFocused();
  }
  await page.keyboard.press('Shift+Tab');
  const last = page.getByRole('button', { name: 'RSS', exact: true });
  await expect(last).toBeFocused();
  await page.keyboard.press('/');
  await expect(last).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(reset).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(suggestions).toBeChecked();
  await expect(suggestions).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(link).toHaveCount(0);
  await expect(actions).toBeFocused();
  await expect(page.getByRole('searchbox')).toHaveValue('article');
});

test('semantic search honors legacy browser choices and shares changes with an open search', async ({
  page,
  context,
}) => {
  const config = { semanticEnabled: true, similarityThreshold: 0.341, semanticWeight: 0.8 };
  await mockAPI(page, { config });
  const queries = await mockSemanticResults(page);
  await page.goto('/preferences');
  await page.evaluate(() => {
    localStorage.setItem('hister-semantic-on', 'true');
    localStorage.setItem('hister-semantic-threshold', '0');
    localStorage.setItem('hister-semantic-weight', '0');
  });
  await page.goto('/?q=article');
  const titles = page.locator('[data-result-link]');
  await expect(titles).toHaveText(['Keyword match', 'Similar match']);
  expect(queries.map((q) => q.semantic_threshold)).toEqual([0.341]);

  const personal = await context.newPage();
  await mockAPI(personal, { config });
  await personal.goto('/preferences');
  const enabled = personal.getByRole('checkbox', { name: 'Use semantic search' });
  const threshold = personal.getByRole('slider', { name: 'Similarity threshold', exact: true });
  const weight = personal.getByRole('slider', { name: 'Semantic weight', exact: true });
  await expect(enabled).toBeChecked();
  await expect(threshold).toHaveValue('0.341');
  await expect(threshold).toHaveAccessibleDescription(/Using instance default \(0\.341\)/);
  await expect(threshold).toHaveAccessibleDescription(/Higher values require a closer match/);
  const reset = personal.getByRole('button', { name: 'Use default for Similarity threshold' });
  await expect(reset).toHaveCount(0);
  await expect(weight).toHaveValue('0');
  await weight.press('End');
  await expect(titles).toHaveText(['Similar match', 'Keyword match']);
  await threshold.press('End');
  await expect.poll(() => queries.map((q) => q.semantic_threshold)).toEqual([0.341, 1]);
  await threshold.press('Home');
  await expect(threshold).toHaveValue('0.002');
  await expect.poll(() => queries.at(-1)?.semantic_threshold).toBe(0.002);
  await reset.click();
  await expect(threshold).toHaveValue('0.341');
  await expect.poll(() => queries.at(-1)?.semantic_threshold).toBe(0.341);
  expect(
    await personal.evaluate(() => localStorage.getItem('hister-semantic-threshold')),
  ).toBeNull();

  await page.getByRole('button', { name: 'Toggle semantic search' }).click();
  await expect(enabled).not.toBeChecked();
  await expect(weight).toBeDisabled();
  await expect(titles).toHaveText(['Keyword match']);
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Use semantic search' }).check();
  await expect(enabled).toBeChecked();
  await expect(titles).toHaveText(['Similar match', 'Keyword match']);
});

test('account semantic search waits for its choices and saves once per slider adjustment', async ({
  page,
}) => {
  await mockAPI(page, {
    config: {
      authMode: 'user',
      userId: 7,
      username: 'alice',
      semanticEnabled: true,
      similarityThreshold: 0,
      semanticWeight: 0,
    },
  });
  const queries = await mockSemanticResults(page);
  const release = Promise.withResolvers<void>();
  const patches: unknown[] = [];
  const saved: Record<string, unknown> = { useSemanticSearch: true, similarityThreshold: 0.75 };
  await page.route('**/api/preferences', async (route) => {
    if (route.request().method() === 'GET') await release.promise;
    else {
      const { changes } = route.request().postDataJSON();
      patches.push(changes);
      for (const [k, v] of Object.entries(changes)) {
        if (v === null) delete saved[k];
        else saved[k] = v;
      }
    }
    await route.fulfill({
      json: { user_id: 7, revision: String(patches.length), overrides: saved },
    });
  });
  await page.goto('/?q=article');
  const toggle = page.getByRole('button', { name: 'Toggle semantic search' });
  try {
    await expect(toggle).toBeDisabled();
    await page.getByRole('searchbox').fill('article notes');
    await expect(page.getByRole('searchbox')).toHaveValue('article notes');
    expect(queries).toEqual([]);
  } finally {
    release.resolve();
  }
  const titles = page.locator('[data-result-link]');
  await expect(titles).toHaveText(['Keyword match', 'Similar match']);
  expect(queries).toEqual([
    expect.objectContaining({
      text: 'article notes',
      semantic_enabled: true,
      semantic_threshold: 0.75,
    }),
  ]);

  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  const weight = page.getByRole('slider', { name: 'Semantic weight', exact: true });
  await expect(weight).toHaveAccessibleDescription('Using instance default (0)');
  await weight.scrollIntoViewIfNeeded();
  const box = (await weight.boundingBox())!;
  await page.mouse.move(box.x + 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 6 });
  await expect(weight).toHaveValue('1');
  expect(patches).toEqual([]);
  await page.mouse.up();
  await expect(titles).toHaveText(['Similar match', 'Keyword match']);
  await expect.poll(() => patches).toEqual([{ semanticWeight: 1 }]);

  const threshold = page.getByRole('slider', { name: 'Similarity threshold', exact: true });
  await threshold.focus();
  await page.keyboard.down('ArrowRight');
  await page.keyboard.down('ArrowRight');
  await page.keyboard.down('ArrowRight');
  await expect(threshold).toHaveValue('0.756');
  expect(patches).toEqual([{ semanticWeight: 1 }]);
  await page.keyboard.up('ArrowRight');
  await expect.poll(() => patches).toEqual([{ semanticWeight: 1 }, { similarityThreshold: 0.756 }]);
  await expect.poll(() => queries.map((q) => q.semantic_threshold)).toEqual([0.75, 0.756]);
  await page.getByRole('button', { name: 'Use default for Similarity threshold' }).click();
  await expect.poll(() => queries.map((q) => q.semantic_threshold)).toEqual([0.75, 0.756, 0]);
  await expect(threshold).toHaveValue('0');
  await expect(threshold).toHaveAccessibleDescription(/Using instance default \(0\)/);
  expect(patches.at(-1)).toEqual({ similarityThreshold: null });
  await threshold.press('ArrowRight');
  await expect.poll(() => patches.at(-1)).toEqual({ similarityThreshold: 0.002 });
  expect(
    await page.evaluate(() =>
      Object.keys(localStorage).filter((k) => k.startsWith('hister-semantic-')),
    ),
  ).toEqual([]);
});

test('semantic preferences explain an unavailable instance and retain its saved choices', async ({
  page,
}) => {
  const config = { semanticEnabled: false, semanticWeight: 0.7, similarityThreshold: 0.2 };
  await mockAPI(page, { config });
  const queries = await mockSemanticResults(page);
  await page.goto('/preferences');
  await page.evaluate(() => {
    localStorage.setItem('hister-semantic-on', 'true');
    localStorage.setItem('hister-semantic-weight', '0.35');
  });
  await page.reload();
  const enabled = page.getByRole('checkbox', { name: 'Use semantic search' });
  const weight = page.getByRole('slider', { name: 'Semantic weight', exact: true });
  await expect(page.getByText('Semantic search is unavailable on this instance.')).toBeVisible();
  await expect(enabled).toBeDisabled();
  await expect(enabled).toBeChecked();
  await expect(weight).toBeDisabled();
  await expect(weight).toHaveValue('0.35');
  await page.goto('/?q=example');
  await expect(page.locator('[data-result-link]')).toHaveText(['Keyword match']);
  expect(queries[0].semantic_enabled).toBe(false);
  await expect(page.getByRole('button', { name: 'Toggle semantic search' })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('hister-semantic-threshold'))).toBeNull();
  config.semanticEnabled = true;
  await page.goto('/preferences');
  await expect(enabled).toBeEnabled();
  await expect(enabled).toBeChecked();
  await expect(weight).toBeEnabled();
  await expect(weight).toHaveValue('0.35');
});

test('an unfinished semantic slider edit belongs to the account that started it', async ({
  page,
}) => {
  const config = { authMode: 'user', userId: 7, username: 'alice', semanticEnabled: true };
  await mockAPI(page, { config });
  const patches: unknown[] = [];
  await page.route('**/api/preferences', (route) => {
    if (route.request().method() === 'PATCH') patches.push(route.request().postDataJSON());
    return route.fulfill({
      json: {
        user_id: config.userId,
        revision: config.username,
        overrides: { useSemanticSearch: true, semanticWeight: config.userId === 7 ? 0.2 : 0.8 },
      },
    });
  });
  await page.goto('/preferences');
  const slider = page.getByRole('slider', { name: 'Semantic weight', exact: true });
  await expect(slider).toHaveValue('0.2');
  await slider.focus();
  await page.keyboard.down('ArrowRight');
  await expect(slider).toHaveValue('0.25');
  Object.assign(config, { userId: 8, username: 'bob' });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText('Saved to your account, bob')).toBeVisible();
  await expect(slider).toHaveValue('0.8');
  await page.keyboard.up('ArrowRight');
  expect(patches).toEqual([]);
});

test('opening semantic controls leaves missing and malformed browser choices untouched', async ({
  page,
}) => {
  await mockAPI(page, {
    config: { semanticEnabled: true, similarityThreshold: 0, semanticWeight: 0.45 },
  });
  await page.goto('/preferences');
  await page.evaluate(() => localStorage.setItem('hister-semantic-weight', 'invalid'));
  await page.goto('/?q=article');
  await expect(page.locator('[data-result]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  await expect(
    page.getByRole('slider', { name: 'Semantic weight', exact: true }),
  ).toHaveAccessibleDescription('Using instance default (0.45)');
  await expect(
    page.getByRole('slider', { name: 'Similarity threshold', exact: true }),
  ).toHaveAccessibleDescription(/Using instance default \(0\)/);
  await expect(page.getByRole('checkbox', { name: 'Use semantic search' })).not.toBeChecked();
  expect(
    await page.evaluate(() =>
      ['hister-semantic-on', 'hister-semantic-threshold', 'hister-semantic-weight'].map((key) =>
        localStorage.getItem(key),
      ),
    ),
  ).toEqual([null, null, 'invalid']);
});

async function mockResultLinks(page: Page, config: Record<string, unknown>) {
  await mockAPI(page, {
    config: { hotkeys: { enter: 'open_result', 'alt+enter': 'open_result_in_new_tab' }, ...config },
  });
  await page.route('**/api/history', (route) =>
    route.fulfill({
      json: { documents: [{ url: original, title: preview.title, added: preview.added }] },
    }),
  );
  await page.route('**/api/history/timeline?*', (route) =>
    route.fulfill({ json: { days: [], older: { key: 'older', to: 0, count: 0 }, months: [] } }),
  );
  await page
    .context()
    .route(original, (route) =>
      route.fulfill({ contentType: 'text/html', body: '<title>Original article</title>' }),
    );
}

async function expectResultInNewTab(page: Page, open: () => Promise<void>) {
  const source = page.url();
  const [tab] = await Promise.all([page.context().waitForEvent('page'), open()]);
  await expect(tab).toHaveURL(original);
  expect(await tab.evaluate(() => window.opener === null)).toBe(true);
  await expect(page).toHaveURL(source);
  await tab.close();
}

for (const path of ['/?q=article', '/history']) {
  test(`result links and shortcuts on ${path} follow the browser choice and explicit new tab gestures`, async ({
    page,
  }) => {
    await mockResultLinks(page, { openResultsOnNewTab: true });
    await page.goto('/preferences');
    const control = page.getByRole('checkbox', { name: 'Open results in a new tab' });
    await expect(control).toBeChecked();
    await control.uncheck();

    await page.goto(path);
    const result = page.locator('[data-result]').getByRole('link', { name: preview.title });
    await result.click();
    await expect(page).toHaveURL(original);
    await page.goBack();
    await expect(result).toBeVisible();
    await expectResultInNewTab(page, () => result.click({ modifiers: ['ControlOrMeta'] }));
    await expectResultInNewTab(page, () => page.keyboard.press('Alt+Enter'));
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(original);

    await page.goto('/?q=article');
    await page.getByRole('button', { name: 'Actions', exact: true }).click();
    await page.getByRole('button', { name: 'Use default for Open results in a new tab' }).click();
    await expect(control).toHaveAccessibleDescription('Using instance default (on)');
    await page.goto(path);
    await expectResultInNewTab(page, () => result.click());
    await expectResultInNewTab(page, () => page.keyboard.press('Enter'));
  });

  test(`the first result link on ${path} uses the saved account choice`, async ({ page }) => {
    await mockResultLinks(page, {
      authMode: 'user',
      userId: 7,
      username: 'alice',
      openResultsOnNewTab: false,
    });
    const patches: unknown[] = [];
    let saved = {};
    const resume = Promise.withResolvers<void>();
    let delayRead = false;
    await page.route('**/api/preferences', async (route) => {
      if (route.request().method() === 'PATCH') {
        const patch = route.request().postDataJSON();
        patches.push(patch);
        saved = patch.changes;
      } else if (delayRead) {
        await resume.promise;
      }
      await route.fulfill({
        json: { user_id: 7, revision: String(patches.length), overrides: saved },
      });
    });
    await page.goto('/?q=article');
    await page.getByRole('button', { name: 'Actions', exact: true }).click();
    await page.getByRole('checkbox', { name: 'Open results in a new tab' }).check();
    const expected = [{ revision: '0', changes: { openResultsOnNewTab: true } }];
    await expect.poll(() => patches).toEqual(expected);
    await page.getByRole('link', { name: 'My preferences', exact: true }).click();
    await expect(page.getByRole('checkbox', { name: 'Open results in a new tab' })).toBeChecked();
    delayRead = true;
    const result = page.locator('[data-result]').getByRole('link', { name: preview.title });
    try {
      await page.goto(path);
      if (path === '/history') {
        await expect(page.getByText('Loading preferences…')).toBeVisible();
        await expect(result).toHaveCount(0);
      } else {
        await expect(page.locator('[data-result]')).toContainText(preview.title);
        await expect(result).toHaveAttribute('aria-busy', 'true');
        await result.click();
        await page.keyboard.press('Enter');
        await expect(page).toHaveURL(path);
        await expectResultInNewTab(page, () => result.click({ modifiers: ['ControlOrMeta'] }));
      }
    } finally {
      resume.resolve();
    }
    await expect(result).toHaveAttribute('aria-busy', 'false');
    await expectResultInNewTab(page, () => result.click());

    // Another device changes the choice before this tab returns to Nogon.
    saved = { openResultsOnNewTab: false };
    const verified = Promise.withResolvers<void>();
    await page.route(
      '**/api/config',
      async (route) => {
        await verified.promise;
        await route.fallback();
      },
      { times: 1 },
    );
    const checking = page.waitForRequest('**/api/config');
    try {
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await checking;
      await expectResultInNewTab(page, () => page.keyboard.press('Enter'));
    } finally {
      verified.resolve();
    }
    await expect(result).toHaveAttribute('target', '_self');
    await result.click();
    await expect(page).toHaveURL(original);
    expect(patches).toEqual(expected);
  });
}

for (const configured of [undefined, true, false]) {
  test(`suggestions follow the ${configured ?? 'omitted'} default and remember a browser override`, async ({
    page,
  }) => {
    const config = configured === undefined ? {} : { showSuggestions: configured };
    await mockAPI(page, { canWrite: false, config });
    await page.goto('/?q=sve');
    const search = page.getByRole('searchbox');
    const suggestions = page.getByRole('listbox', { name: 'Search suggestions' });
    const actions = page.getByRole('button', { name: 'Actions', exact: true });
    const preference = page.getByRole('checkbox', { name: 'Show suggestions', exact: true });
    const defaultEnabled = configured ?? false;
    await expect(page.locator('[data-result]')).toHaveCount(1);
    await search.focus();
    await expect(suggestions).toBeVisible({ visible: defaultEnabled });
    await expect(search).toHaveAttribute('aria-expanded', String(defaultEnabled));
    expect(await page.evaluate(() => localStorage.getItem('hister-show-suggestions'))).toBeNull();
    await actions.click();
    await expect(preference).toBeChecked({ checked: defaultEnabled });
    await preference.setChecked(!defaultEnabled);
    expect(await page.evaluate(() => localStorage.getItem('hister-show-suggestions'))).toBe(
      String(!defaultEnabled),
    );
    await page.keyboard.press('Escape');
    await search.focus();
    await expect(suggestions).toBeVisible({ visible: !defaultEnabled });
    await page.reload();
    await expect(page.locator('[data-result]')).toHaveCount(1);
    await search.focus();
    await expect(suggestions).toBeVisible({ visible: !defaultEnabled });
    await actions.click();
    await expect(preference).toBeChecked({ checked: !defaultEnabled });
    await preference.setChecked(defaultEnabled);
    await page.keyboard.press('Escape');
    await page.reload();
    await expect(page.locator('[data-result]')).toHaveCount(1);
    await search.focus();
    await expect(suggestions).toBeVisible({ visible: defaultEnabled });

    if (defaultEnabled) {
      await search.press('ArrowDown');
      await search.press('Enter');
      await expect(search).toHaveValue('svelte');
    } else {
      await expect(search).not.toHaveAttribute('aria-activedescendant');
      await search.press('Tab');
      await expect(search).toHaveValue('sve');
    }
  });
}

test('changing or resetting suggestions updates other open search tabs', async ({
  page,
  context,
}) => {
  const otherTab = await context.newPage();
  for (const tab of [page, otherTab]) {
    await mockAPI(tab, { config: { showSuggestions: true } });
    await tab.goto('/?q=sve');
    await expect(tab.getByRole('searchbox')).toHaveAttribute('aria-autocomplete', 'list');
  }

  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Show suggestions' }).uncheck();
  await expect(otherTab.getByRole('searchbox')).toHaveAttribute('aria-autocomplete', 'none');

  await otherTab.getByRole('button', { name: 'Actions', exact: true }).click();
  const reset = otherTab.getByRole('button', { name: 'Use default for Show suggestions' });
  await expect(reset).toBeVisible();
  await reset.click();
  await expect(page.getByRole('checkbox', { name: 'Show suggestions' })).toBeChecked();
  expect(await page.evaluate(() => localStorage.getItem('hister-show-suggestions'))).toBeNull();
});

test('suggestions can be enabled from Actions when a search has no results', async ({ page }) => {
  await mockAPI(page, { canWrite: false, config: { showSuggestions: false } });
  await page.routeWebSocket('**/search', (socket) => {
    socket.onMessage(() => socket.send(JSON.stringify({ documents: [], total: 0 })));
  });
  await page.goto('/?q=sve');
  await expect(page.getByText('0 results', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Show suggestions', exact: true }).check();
  await page.keyboard.press('Escape');
  await page.getByRole('searchbox').focus();
  await expect(page.getByRole('listbox', { name: 'Search suggestions' })).toBeVisible();
});

test('suggestions work for the current tab when browser storage is blocked', async ({ page }) => {
  await page.addInitScript(() => {
    for (const name of ['localStorage', 'sessionStorage']) {
      Object.defineProperty(window, name, {
        configurable: true,
        get() {
          throw new DOMException('Storage is blocked', 'SecurityError');
        },
      });
    }
  });
  await mockAPI(page, { config: { showSuggestions: true } });
  await page.goto('/?q=sve');
  const actions = page.getByRole('button', { name: 'Actions', exact: true });
  await expect(actions).toBeVisible();
  await actions.click();
  const preference = page.getByRole('checkbox', { name: 'Show suggestions' });
  await expect(preference).toBeChecked();
  await preference.uncheck();
  await expect(
    page.getByText('Browser storage is unavailable. Changes apply to this tab.'),
  ).toBeVisible();
  await page.getByRole('link', { name: 'My preferences' }).click();
  await expect(page.getByText('Changes apply to this tab', { exact: true })).toBeVisible();
  await expect(preference).not.toBeChecked();
  await page.goBack();
  await expect(page.getByRole('searchbox')).toHaveAttribute('aria-autocomplete', 'none');
  await page.reload();
  await expect(page.getByRole('searchbox')).toHaveAttribute('aria-autocomplete', 'list');
});

test('suggestions still change when the browser rejects a storage write', async ({ page }) => {
  await mockAPI(page, { config: { showSuggestions: true } });
  await page.goto('/?q=sve');
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException('Storage is full', 'QuotaExceededError');
    };
  });
  await page.getByRole('checkbox', { name: 'Show suggestions' }).uncheck();
  await expect(page.getByRole('searchbox')).toHaveAttribute('aria-autocomplete', 'none');
  await expect(
    page.getByText('Browser storage is unavailable. Changes apply to this tab.'),
  ).toBeVisible();
  await page.getByRole('link', { name: 'My preferences' }).click();
  await expect(page.getByRole('heading', { name: 'My preferences', exact: true })).toBeVisible();
  await expect(
    page.getByText('Some choices apply only to this tab', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Show suggestions' })).not.toBeChecked();
});

test('hidden suggestions skip facet lookups and preserve Tab result navigation', async ({
  page,
}) => {
  const searchConfig = emptySearchCapabilities();
  searchConfig.fields = [
    { name: 'domain', label: 'Domain', description: '', kind: 'keyword', facet: 'domains' },
  ];
  searchConfig.facets = [
    { name: 'domains', label: 'Domains', queryField: 'domain', kind: 'terms', defaultSize: 10 },
  ];
  await mockAPI(page, {
    config: { showSuggestions: false, search: searchConfig, hotkeys: { tab: 'autocomplete' } },
  });
  await page.routeWebSocket('**/search', (socket) => {
    socket.onMessage(() =>
      socket.send(
        JSON.stringify({
          documents: [
            { id: 'document-1', url: original, title: 'First article' },
            { id: 'document-2', url: `${original}/2`, title: 'Second article' },
          ],
          total: 2,
          query_suggestion: 'domain:example.com',
        }),
      ),
    );
  });
  let facetRequests = 0;
  await page.route('**/api/facets?**', async (route) => {
    facetRequests++;
    await route.fulfill({ json: { domains: [{ term: 'example.com', count: 1 }] } });
  });
  await page.goto('/?q=domain:exa');
  await expect(page.locator('[data-result]')).toHaveCount(2);
  const search = page.getByRole('searchbox');
  await search.focus();
  await search.press('Tab');
  await expect(search).toHaveValue('domain:exa');
  await expect(page.locator('[data-result]').nth(1)).toHaveClass(/result-card-active/);
  await page.waitForTimeout(250);
  expect(facetRequests).toBe(0);

  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Show suggestions', exact: true }).check();
  await page.keyboard.press('Escape');
  await search.focus();
  await expect.poll(() => facetRequests).toBeGreaterThan(0);
  await expect(page.getByRole('listbox', { name: 'Search suggestions' })).toBeVisible();
});

async function openActions(page: Page) {
  const trigger = page.getByRole('button', { name: `Actions for ${preview.title}`, exact: true });
  await expect(trigger).toBeVisible({ timeout: 3000 });
  await trigger.click();
  return trigger;
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`selecting results keeps their text in place in the ${colorScheme} theme`, async ({
    page,
    isMobile,
  }) => {
    await mockAPI(page, { config: { colorScheme } });
    const results = [
      { title: 'Pinned article', pinned: true, label: 'reading' },
      { title: 'Previously opened article', pinned: false, label: '' },
      { title: 'Another article', pinned: false, label: 'reference' },
    ].map((result, index) => ({
      ...result,
      id: `document-${index}`,
      url: `${original}/${index}`,
      domain: 'example.com',
      text: 'A saved article with useful context.',
    }));
    await page.routeWebSocket('**/search', (socket) => {
      socket.onMessage(() =>
        socket.send(
          JSON.stringify({
            history: results.slice(0, 2),
            documents: results.slice(2),
            total: results.length,
          }),
        ),
      );
    });
    await page.goto('/?q=article');
    const rows = page.locator('[data-result]');
    await expect(rows).toHaveCount(3);
    await page.evaluate(() => document.fonts.ready);
    if (colorScheme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
    else await expect(page.locator('html')).not.toHaveClass(/dark/);
    await rows.first().locator('[data-result-link]').focus();

    async function textPositions() {
      return rows.evaluateAll((elements) =>
        elements.map((element) =>
          ['[data-result-link]', '.result-meta', '.result-snippet'].map((selector) => {
            const part = element.querySelector(selector)!;
            const bounds = part.getBoundingClientRect();
            const row = element.getBoundingClientRect();
            return {
              x: bounds.x - row.x,
              y: bounds.y - row.y,
              width: bounds.width,
              height: bounds.height,
            };
          }),
        ),
      );
    }
    const before = await textPositions();
    for (const selected of [1, 2, 0]) {
      await page.keyboard.press('ArrowDown');
      await expect(rows.nth(selected)).toHaveClass(/result-card-active/);
      await expect.poll(textPositions).toEqual(before);
    }
    await expect(
      rows.first().getByRole('img', { name: 'Pinned result', exact: true }),
    ).toBeVisible();
    await expect(
      rows.nth(1).getByRole('img', { name: 'Prioritized for this query', exact: true }),
    ).toBeVisible();
    await page.screenshot({ path: test.info().outputPath(`result-hierarchy-${colorScheme}.png`) });

    const trigger = rows.first().getByRole('button', { name: 'Actions for Pinned article' });
    await trigger.click();
    const actions = isMobile ? page.getByRole('dialog') : page.getByRole('menu');
    await expect(actions.getByRole('button', { name: 'Unpin', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await rows
      .nth(1)
      .getByRole('button', { name: 'Actions for Previously opened article' })
      .click();
    await expect(
      actions.getByRole('button', { name: 'Forget for this query', exact: true }),
    ).toBeVisible();
  });
}

test('result titles wrap below favicons and sit close to their bodies with space between results', async ({
  page,
  isMobile,
}) => {
  await mockAPI(page);
  const titles = [
    preview.title,
    'A longer article title that wraps across multiple lines while keeping its source and excerpt close together',
    'Another long article title with no favicon that wraps while keeping the fallback icon beside the first line',
  ];
  await page.routeWebSocket('**/search', (socket) => {
    socket.onMessage(() =>
      socket.send(
        JSON.stringify({
          documents: titles.map((title, index) => ({
            id: `document-${index}`,
            url: `${original}/${index}`,
            title,
            domain: 'example.com',
            favicon:
              index < 2
                ? 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"%3E%3Crect width="20" height="20" rx="3" fill="%230891b2"/%3E%3Cpath d="M5 4v12m10-12v12M5 10h10" stroke="white" stroke-width="2"/%3E%3C/svg%3E'
                : '',
            text: index === 2 ? '' : 'A short excerpt from the saved article.',
          })),
          total: titles.length,
        }),
      ),
    );
  });
  await page.goto('/?q=article');
  const rows = page.locator('[data-result]');
  await expect(rows).toHaveCount(titles.length);
  await page.evaluate(() => document.fonts.ready);

  async function checkSpacing() {
    for (let index = 0; index < titles.length; index++) {
      const row = rows.nth(index);
      const title = (await row.locator('[data-result-link]').boundingBox())!;
      const body = (await row.locator('.result-meta').boundingBox())!;
      const actions = (await row.getByRole('button', { name: /^Actions for / }).boundingBox())!;
      const titleGap = body.y - (title.y + title.height);
      expect(titleGap).toBeGreaterThanOrEqual(0);
      expect(titleGap).toBeLessThanOrEqual(4);
      expect(actions.height).toBeGreaterThanOrEqual(isMobile ? 44 : 32);
      expect(actions.width).toBeGreaterThanOrEqual(isMobile ? 44 : 32);
      expect(title.x + title.width).toBeLessThanOrEqual(actions.x);
      expect(body.x + body.width).toBeLessThanOrEqual(actions.x);
      if (index > 0) {
        const lines = await row.locator('[data-result-link]').evaluate((link) => {
          const walker = document.createTreeWalker(link, NodeFilter.SHOW_TEXT);
          const lines: { x: number; y: number }[] = [];
          while (walker.nextNode()) {
            if (!walker.currentNode.textContent?.trim()) continue;
            const range = document.createRange();
            range.selectNodeContents(walker.currentNode);
            for (const rect of range.getClientRects()) {
              if (rect.width > 0 && !lines.some((line) => Math.abs(line.y - rect.y) < 1)) {
                lines.push({ x: rect.x, y: rect.y });
              }
            }
          }
          return lines;
        });
        expect(lines.length).toBeGreaterThan(1);
        expect(lines[0].x - body.x).toBeGreaterThanOrEqual(20);
        expect(Math.abs(lines[1].x - body.x)).toBeLessThanOrEqual(1);
      }
      if (index > 0) {
        const previous = (await rows.nth(index - 1).boundingBox())!;
        const current = (await row.boundingBox())!;
        expect(current.y - (previous.y + previous.height)).toBeGreaterThanOrEqual(20);
      }
    }
  }

  await expect(checkSpacing).toPass({ timeout: 5000 });
  await page.screenshot({ path: test.info().outputPath('result-spacing.png') });
  if (!isMobile) {
    await page.getByRole('button', { name: 'Close preview', exact: true }).click();
    await expect(checkSpacing).toPass({ timeout: 5000 });
  }
  const trigger = rows.nth(1).getByRole('button', { name: /^Actions for / });
  await trigger.click();
  await expect(isMobile ? page.getByRole('dialog') : page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
});

test('result actions use a bottom sheet on phones and a dropdown on desktop', async ({
  page,
  isMobile,
}) => {
  await mockAPI(page);
  await page.goto('/?q=article');
  const trigger = await openActions(page);
  if (isMobile) {
    const sheet = page.getByRole('dialog', { name: 'Result actions', exact: true });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('textbox')).toHaveCount(0);
    for (const name of ['Pin result', 'Edit label', 'Disable indexing', 'Delete result']) {
      const action = sheet.getByRole('button', { name, exact: true });
      await expect(action).toBeVisible();
      expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await expect(async () => {
      const box = (await sheet.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
      expect(Math.abs(box.y + box.height - page.viewportSize()!.height)).toBeLessThan(2);
    }).toPass();
    await page.screenshot({ path: test.info().outputPath('result-actions.png') });
    for (let tab = 0; tab < 6; tab++) {
      await page.keyboard.press('Tab');
      await expect(sheet.locator(':focus')).toHaveCount(1);
    }
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(page).toHaveURL(/q=article/);
    await trigger.click();
    await sheet.getByRole('button', { name: 'Close result actions' }).click();
    await expect(trigger).toBeFocused();
  } else {
    await expect(page.getByRole('menu')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Pin', exact: true })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
});

test('the mobile label editor preserves input after failure and updates the result after saving', async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, 'Mobile editor');
  await mockAPI(page);
  const bodies: unknown[] = [];
  await page.route('**/api/label', async (route) => {
    bodies.push(route.request().postDataJSON());
    if (bodies.length === 1) await route.abort();
    else if (bodies.length === 2) await route.fulfill({ status: 500 });
    else await route.fulfill({ json: {} });
  });
  await page.goto('/?q=article');
  await openActions(page);
  await page.getByRole('button', { name: 'Edit label', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Edit label', exact: true });
  await expect(editor.getByRole('textbox', { name: 'Label', exact: true })).toHaveValue('reading');
  await editor.getByRole('textbox', { name: 'Label', exact: true }).fill('research');
  await page.screenshot({ path: test.info().outputPath('label-editor.png') });
  for (let attempt = 0; attempt < 2; attempt++) {
    await editor.getByRole('button', { name: 'Save label' }).click();
    await expect(editor.getByRole('alert')).toContainText('Failed to save label.');
    await expect(editor.getByRole('textbox', { name: 'Label', exact: true })).toHaveValue(
      'research',
    );
  }
  await editor.getByRole('button', { name: 'Save label' }).click();
  await expect(editor.getByRole('status')).toHaveText('Label saved.');
  await editor.getByRole('button', { name: 'Back to actions' }).click();
  await page.getByRole('button', { name: 'Close result actions' }).click();
  await expect(page.locator('[data-result]').getByText('research', { exact: true })).toBeVisible();
  expect(bodies).toEqual(Array(3).fill({ url: original, label: 'research' }));
});

test('the mobile pin editor submits its query with Enter and reports server failures', async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, 'Mobile editor');
  await mockAPI(page);
  const bodies: unknown[] = [];
  await page.route('**/api/history', async (route) => {
    bodies.push(route.request().postDataJSON());
    await route.fulfill({ status: bodies.length === 1 ? 500 : 200, json: {} });
  });
  await page.goto('/?q=article');
  await openActions(page);
  await page.getByRole('button', { name: 'Pin result', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Pin result', exact: true });
  const query = editor.getByRole('textbox', { name: 'Search query' });
  await expect(query).toHaveValue('article');
  await query.fill('research');
  await query.press('Enter');
  await expect(editor.getByRole('alert')).toHaveText('Failed to update priority.');
  await query.press('Enter');
  await expect(editor.getByRole('status')).toHaveText('Priority result added.');
  await expect(page).toHaveURL(/q=article/);
  expect(bodies).toEqual(
    Array(2).fill({ url: original, title: preview.title, query: 'research', pin: true }),
  );
});

for (const confirm of [false, true]) {
  test(`skip rules ${confirm ? 'delete matches only after confirmation' : 'keep documents when deletion is canceled'}`, async ({
    page,
    isMobile,
  }) => {
    await mockAPI(page);
    const deletions: { dry_run?: boolean }[] = [];
    await page.addInitScript(() => localStorage.setItem('hister-skip-delete-confirm', 'true'));
    let savedRules = '';
    await page.route('**/api/rules', async (route) => {
      if (route.request().method() === 'POST') savedRules = route.request().postData() ?? '';
      await route.fulfill({ json: { allow: [], skip: [], priority: [], versioning: [] } });
    });
    await page.route('**/api/delete', async (route) => {
      const body = route.request().postDataJSON();
      deletions.push(body);
      await route.fulfill({ json: body.dry_run ? { matched: 2 } : { deleted: 2 } });
    });
    await page.goto('/?q=article');
    await openActions(page);
    if (isMobile) await page.getByRole('button', { name: 'Disable indexing', exact: true }).click();
    const editor = isMobile
      ? page.getByRole('dialog', { name: 'Disable indexing', exact: true })
      : page.getByRole('menu');
    await editor.getByRole('checkbox', { name: 'Delete matching documents' }).check();
    await editor.getByRole('button', { name: 'This URL', exact: true }).click();
    const confirmation = page.getByRole('dialog', { name: 'Delete matching documents?' });
    await expect(confirmation).toBeVisible();
    expect(deletions).toHaveLength(1);
    expect(deletions[0].dry_run).toBe(true);
    expect(original).toMatch(new RegExp(new URLSearchParams(savedRules).get('skip')!));
    await confirmation
      .getByRole('button', { name: confirm ? 'Delete 2 documents' : 'Cancel', exact: true })
      .click();
    await expect(confirmation).toHaveCount(0);
    if (confirm) {
      await expect(page.locator('[data-result]')).toHaveCount(0);
      expect(deletions).toHaveLength(2);
      expect(deletions[1].dry_run).toBeUndefined();
    } else {
      await expect(page.locator('[data-result]')).toHaveCount(1);
      expect(deletions).toHaveLength(1);
    }
  });
}

test('pinned and history results retain their mobile actions', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Mobile actions');
  await mockAPI(page, { historyResult: true, pinned: true });
  const bodies: unknown[] = [];
  await page.route('**/api/history', async (route) => {
    bodies.push(route.request().postDataJSON());
    await route.fulfill({ json: {} });
  });
  await page.goto('/?q=article');
  await openActions(page);
  const sheet = page.getByRole('dialog', { name: 'Result actions', exact: true });
  await expect(sheet.getByRole('button', { name: 'Pin result', exact: true })).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: 'Delete result', exact: true })).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Unpin', exact: true }).click();
  await expect(sheet.getByRole('status')).toHaveText('Priority result removed.');
  await sheet.getByRole('button', { name: 'Forget for this query', exact: true }).click();
  await expect(sheet).toHaveCount(0);
  expect(bodies).toEqual([
    { url: original, title: preview.title, query: 'article', pin: false },
    { url: original, query: 'article', delete: true },
  ]);
});

test('read only result actions offer copying without editing controls', async ({
  page,
  isMobile,
}) => {
  await mockAPI(page, { canWrite: false });
  await page.goto('/?q=article');
  await openActions(page);
  const actions = isMobile
    ? page.getByRole('dialog', { name: 'Result actions', exact: true })
    : page.getByRole('menu');
  await expect(actions.getByRole('button', { name: 'Copy URL', exact: true })).toBeVisible();
  await expect(actions.getByRole('textbox')).toHaveCount(0);
  for (const name of [
    'Pin',
    'Pin result',
    'Edit label',
    'Save',
    'Disable indexing',
    'Delete result',
  ]) {
    await expect(actions.getByRole('button', { name, exact: true })).toHaveCount(0);
  }
});

for (const canWrite of [false, true]) {
  test(`result actions copy the original URL for ${canWrite ? 'editing' : 'read only'} users`, async ({
    page,
    context,
    isMobile,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await mockAPI(page, { canWrite });
    await page.goto('/?q=article');
    const row = page.locator('[data-result]');
    await expect(row.getByRole('button', { name: 'Copy URL' })).toHaveCount(0);
    const trigger = await openActions(page);
    const actions = isMobile
      ? page.getByRole('dialog', { name: 'Result actions', exact: true })
      : page.getByRole('menu');
    const copy = actions.getByRole('button', { name: 'Copy URL', exact: true });
    await copy.focus();
    await page.keyboard.press('Enter');
    await expect(actions.getByRole('status')).toHaveText('URL copied.');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(original);
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await expect(page).toHaveURL(/q=article/);
  });
}

test('copy failure is reported and can be retried', async ({ page, context, isMobile }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await mockAPI(page);
  await page.goto('/?q=article');
  await page.evaluate(() => {
    const writeText = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = async (text) => {
      navigator.clipboard.writeText = writeText;
      throw new DOMException('Permission denied', 'NotAllowedError');
    };
  });
  await openActions(page);
  const actions = isMobile
    ? page.getByRole('dialog', { name: 'Result actions', exact: true })
    : page.getByRole('menu');
  const copy = actions.getByRole('button', { name: 'Copy URL', exact: true });
  await copy.click();
  await expect(actions.getByRole('alert')).toHaveText('Could not copy URL. Please try again.');
  await copy.click();
  await expect(actions.getByRole('status')).toHaveText('URL copied.');
  await expect(actions.getByRole('alert')).toHaveCount(0);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(original);
});

for (const [query, deletionQuery] of [
  ['article', 'article'],
  ['article sort:date', 'article'],
  ['title: sort:date sort:date', 'title: sort:date'],
  ['sort:date', '*'],
]) {
  test(`delete all matching results confirms and removes six matches for ${query}`, async ({
    page,
  }) => {
    const search = emptySearchCapabilities();
    search.fields = [{ name: 'title', label: 'Title', description: '', kind: 'text' }];
    search.sort = {
      field: 'sort',
      label: 'Sort',
      description: '',
      options: [{ value: 'date', label: 'Date', visible: true }],
    };
    await mockAPI(page, { config: { search } });
    await page.addInitScript(() => localStorage.setItem('hister-skip-delete-confirm', 'true'));
    let documents = Array.from({ length: 6 }, (_, index) => ({
      id: `document-${index}`,
      url: `${original}/${index}`,
      title: `Article ${index + 1}`,
      text: 'An indexed article',
    }));
    await page.routeWebSocket('**/search', (socket) => {
      socket.onMessage(() => socket.send(JSON.stringify({ documents, total: documents.length })));
    });
    const requests: unknown[] = [];
    await page.route('**/api/delete', async (route) => {
      requests.push(route.request().postDataJSON());
      documents = [];
      await route.fulfill({ json: { deleted: 6 } });
    });
    await page.goto(`/?${new URLSearchParams({ q: query })}`);
    await expect(page.locator('[data-result]')).toHaveCount(6);
    await page.getByRole('button', { name: 'Actions', exact: true }).click();
    await page.getByRole('button', { name: 'Delete all matching results', exact: true }).click();
    const confirmation = page.getByRole('dialog', { name: 'Delete all matching results' });
    const actions = page.getByRole('dialog', { name: 'Search actions' });
    await expect(confirmation).toBeVisible();
    await expect(actions).toHaveCount(0);
    await expect(confirmation).toContainText('all 6 result(s)');
    expect(requests).toHaveLength(0);
    await confirmation.getByRole('button', { name: 'No', exact: true }).click();
    await expect(confirmation).toHaveCount(0);
    await expect(actions).toBeVisible();
    await expect(page.locator('[data-result]')).toHaveCount(6);
    expect(requests).toHaveLength(0);
    await page.getByRole('button', { name: 'Delete all matching results', exact: true }).click();
    await confirmation.getByRole('button', { name: 'Yes, delete all', exact: true }).click();
    await expect(confirmation).toHaveCount(0);
    await expect(page.locator('[data-result]')).toHaveCount(0);
    await expect(page.getByText('0 results', { exact: true })).toBeVisible();
    expect(requests).toEqual([{ query: deletionQuery }]);
  });
}

test('JSON export includes all loaded pages and drops the cursor after the last page', async ({
  page,
}) => {
  await mockAPI(page);
  const first = { url: original, title: 'First article', domain: 'example.com' };
  const second = { ...first, url: original + '/two', title: 'Second article' };
  await page.routeWebSocket('**/search', (socket) => {
    socket.onMessage((message) => {
      const { page_key } = JSON.parse(String(message));
      const response =
        page_key === 'next'
          ? { documents: [second] }
          : { documents: [first], total: 2, page_key: 'next' };
      socket.send(JSON.stringify(response));
    });
  });
  await page.goto('/?q=article');
  await expect(page.locator('[data-result]')).toHaveCount(2);
  await expect(page.getByText('Loading more…')).toHaveCount(0);
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'JSON', exact: true }).click();
  const download = await downloaded;
  const exported = JSON.parse(await readFile(await download.path(), 'utf8'));
  expect(exported.documents).toEqual([first, second]);
  expect(exported.total).toBe(2);
  expect(exported.page_key).toBeUndefined();
});

async function mockExportSearch(page: Page, count: number) {
  await mockAPI(page, { config: { disablePreviews: true } });
  const documents = Array.from({ length: count }, (_, i) => ({
    url: `${original}/${i + 1}`,
    title: `Article ${i + 1}`,
    domain: 'example.com',
  }));
  await page.routeWebSocket('**/search', (socket) => {
    socket.onMessage(() =>
      socket.send(
        JSON.stringify({ documents: documents.slice(0, 20), total: count, page_key: 'next' }),
      ),
    );
  });
  return documents;
}

test('search exports distinguish loaded results from all matches without changing the list', async ({
  page,
}) => {
  const documents = await mockExportSearch(page, 23);
  const query = 'article domain:example.com sort:date';
  await page.route('**/search?*', async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const { text, page_key } = JSON.parse(params.get('query')!);
    if (text !== query || !['next', 'last'].includes(page_key)) {
      await route.fulfill({ status: 400 });
      return;
    }
    const response =
      page_key === 'next'
        ? { documents: documents.slice(20, 22), page_key: 'last' }
        : { documents: documents.slice(22) };
    await route.fulfill({ json: response });
  });
  await page.goto('/?' + new URLSearchParams({ q: query }));
  const rows = page.locator('[data-result]');
  await expect(rows).toHaveCount(20);
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  const scope = page.getByRole('combobox', { name: 'Export scope' });
  await expect(scope.locator('option:checked')).toHaveText('20 loaded results');
  await expect(scope.getByRole('option', { name: 'All 23 matches' })).toBeAttached();
  for (const [choice, count] of [
    ['20 loaded results', 20],
    ['All 23 matches', 23],
  ] as const) {
    await scope.selectOption({ label: choice });
    const downloaded = page.waitForEvent('download');
    await page.getByRole('button', { name: 'CSV', exact: true }).click();
    const csv = await readFile(await (await downloaded).path(), 'utf8');
    expect(csv.split('\n').slice(1)).toEqual(
      documents.slice(0, count).map((doc) => `"${doc.url}","${doc.title}","example.com",""`),
    );
    await expect(rows).toHaveCount(20);
  }
});

test('CSV and RSS include the pinned and semantic results counted in the export', async ({
  page,
}) => {
  await mockAPI(page, { config: { disablePreviews: true, semanticEnabled: true } });
  await page.addInitScript(() => localStorage.setItem('hister-semantic-on', 'true'));
  const [pinned, keyword, semantic] = ['pinned', 'keyword', 'similar'].map((title) => ({
    id: title,
    url: `${original}/${title}`,
    title,
    domain: 'example.com',
  }));
  await page.routeWebSocket('**/search', (socket) => {
    socket.onMessage(() =>
      socket.send(
        JSON.stringify({
          documents: [keyword],
          total: 2,
          history: [{ ...pinned, pinned: true }],
          semantic_hits: [{ doc_id: semantic.id, similarity: 1, document: semantic }],
        }),
      ),
    );
  });
  await page.goto('/?q=article');
  await expect(page.locator('[data-result]')).toHaveCount(3);
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  await expect(page.getByText('Export 3 results', { exact: true })).toBeVisible();
  for (const format of ['CSV', 'RSS']) {
    const downloaded = page.waitForEvent('download');
    await page.getByRole('button', { name: format, exact: true }).click();
    const contents = await readFile(await (await downloaded).path(), 'utf8');
    expect(contents.match(/https:\/\/example\.com\/article\/\w+/g)?.sort()).toEqual([
      keyword.url,
      pinned.url,
      semantic.url,
    ]);
  }
});

test('a failed export downloads nothing and can be retried from the same search', async ({
  page,
}) => {
  const documents = await mockExportSearch(page, 21);
  await page.route('**/search?*', (route) =>
    route.fulfill({ json: { documents: documents.slice(20) } }),
  );
  await page.route('**/search?*', (route) => route.fulfill({ status: 503 }), { times: 1 });
  const downloads: string[] = [];
  page.on('download', (file) => downloads.push(file.suggestedFilename()));
  await page.goto('/?q=article');
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  await page
    .getByRole('combobox', { name: 'Export scope' })
    .selectOption({ label: 'All 21 matches' });
  const json = page.getByRole('button', { name: 'JSON', exact: true });
  await json.click();
  await expect(page.getByRole('alert')).toHaveText('Could not export the results. Try again.');
  expect(downloads).toEqual([]);
  const downloaded = page.waitForEvent('download');
  await json.click();
  const results = JSON.parse(await readFile(await (await downloaded).path(), 'utf8'));
  expect(results.documents).toEqual(documents);
  expect(results.page_key).toBeUndefined();
  await expect(page.locator('[data-result]')).toHaveCount(20);
});

test('a full final page shows one export count', async ({ page }) => {
  await mockExportSearch(page, 20);
  await page.goto('/?q=article');
  await expect(page.locator('[data-result]')).toHaveCount(20);
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  await expect(page.getByText('Export 20 results', { exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Export scope' })).toHaveCount(0);
});

const confirmDeleteLabel = 'Ask before deleting a single result';

test('a guest can restore the single result prompt and remember the choice from the dialog', async ({
  page,
}) => {
  await mockAPI(page, { config: { hotkeys: { delete: 'delete_result' } } });
  const requests: unknown[] = [];
  await page.route('**/api/delete', async (route) => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ json: { deleted: 1 } });
  });
  await page.goto('/preferences');
  await page.evaluate(() => localStorage.setItem('hister-skip-delete-confirm', 'true'));
  await page.reload();
  const ask = page.getByRole('checkbox', { name: confirmDeleteLabel });
  await expect(ask).toBeEnabled();
  await expect(ask).not.toBeChecked();
  await page.goto('/?q=article');
  await openActions(page);
  await page.getByRole('button', { name: 'Delete result', exact: true }).click();
  await expect(page.locator('[data-result]')).toHaveCount(0);
  expect(requests).toEqual([{ query: 'id:"document-1"' }]);

  await page.goto('/preferences');
  await page.getByRole('button', { name: `Use default for ${confirmDeleteLabel}` }).click();
  await expect(ask).toBeChecked();
  expect(await page.evaluate(() => localStorage.getItem('hister-skip-delete-confirm'))).toBeNull();
  await page.goto('/?q=article');
  await expect(page.locator('[data-result]')).toHaveCount(1);
  await page.keyboard.press('Delete');
  const prompt = page.getByRole('dialog', { name: 'Delete result', exact: true });
  const remember = prompt.getByRole('checkbox', { name: "Don't ask again" });
  await remember.check();
  await prompt.getByRole('button', { name: 'No', exact: true }).press('Enter');
  await expect(prompt).toHaveCount(0);
  expect(requests).toHaveLength(1);
  await page.keyboard.press('Delete');
  await expect(remember).not.toBeChecked();
  await remember.check();
  await prompt.getByRole('button', { name: 'Yes, delete' }).click();
  await expect(page.locator('[data-result]')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('[data-result]')).toHaveCount(1);
  await page.keyboard.press('Delete');
  await expect(page.locator('[data-result]')).toHaveCount(0);
  expect(requests).toHaveLength(3);
  await page.goto('/preferences');
  await expect(ask).toBeEnabled();
  await expect(ask).not.toBeChecked();
  await ask.check();
  expect(await page.evaluate(() => localStorage.getItem('hister-skip-delete-confirm'))).toBe(
    'false',
  );
});

test('the single result dialog saves to the account and settings can restore confirmation', async ({
  page,
}) => {
  await mockAPI(page, { config: { authMode: 'user', userId: 7, username: 'alice' } });
  await page.addInitScript(() => {
    if (localStorage.getItem('hister-skip-delete-confirm') === null)
      localStorage.setItem('hister-skip-delete-confirm', 'true');
  });
  const release = Promise.withResolvers<void>();
  const patches: unknown[] = [];
  let saved = {};
  await page.route('**/api/preferences', async (route) => {
    if (route.request().method() === 'PATCH') {
      const { changes } = route.request().postDataJSON();
      patches.push(changes);
      saved = { ...saved, ...changes };
    } else await release.promise;
    await route.fulfill({
      json: { user_id: 7, revision: String(patches.length), overrides: saved },
    });
  });
  let deletions = 0;
  await page.route('**/api/delete', async (route) => {
    deletions++;
    await route.fulfill({ json: { deleted: 1 } });
  });
  const prompt = page.getByRole('dialog', { name: 'Delete result', exact: true });
  const remember = prompt.getByRole('checkbox', { name: "Don't ask again" });
  async function chooseDelete() {
    await openActions(page);
    await page.getByRole('button', { name: 'Delete result', exact: true }).click();
  }
  await page.goto('/?q=article');
  try {
    await chooseDelete();
    await expect(remember).toBeDisabled();
    expect(deletions).toBe(0);
  } finally {
    release.resolve();
  }
  await remember.check();
  await prompt.getByRole('button', { name: 'Yes, delete' }).click();
  await expect(page.locator('[data-result]')).toHaveCount(0);
  await expect.poll(() => patches).toEqual([{ confirmDeleteResult: false }]);
  await page.goto('/preferences');
  const ask = page.getByRole('checkbox', { name: confirmDeleteLabel });
  await expect(ask).toBeEnabled();
  await expect(ask).not.toBeChecked();
  await page.goto('/?q=article');
  await chooseDelete();
  await expect(page.locator('[data-result]')).toHaveCount(0);
  expect(deletions).toBe(2);
  await page.goto('/preferences');
  await ask.check();
  await expect
    .poll(() => patches)
    .toEqual([{ confirmDeleteResult: false }, { confirmDeleteResult: true }]);
  await page.goto('/?q=article');
  await chooseDelete();
  await expect(prompt).toBeVisible();
  expect(deletions).toBe(2);
  expect(await page.evaluate(() => localStorage.getItem('hister-skip-delete-confirm'))).toBe(
    'true',
  );
});

test('an open single result confirmation is dismissed when the account changes', async ({
  page,
}) => {
  const config = { authMode: 'user', userId: 7, username: 'alice' };
  await mockAPI(page, { config });
  const writes: string[] = [];
  await page.route('**/api/preferences', async (route) => {
    if (route.request().method() === 'PATCH') writes.push('preferences');
    await route.fulfill({ json: { user_id: config.userId, revision: '0', overrides: {} } });
  });
  await page.route('**/api/delete', async (route) => {
    writes.push('delete');
    await route.fulfill({ json: { deleted: 1 } });
  });
  await page.goto('/?q=article');
  await openActions(page);
  const resume = Promise.withResolvers<void>();
  await page.route(
    '**/api/config',
    async (route) => {
      await resume.promise;
      await route.fallback();
    },
    { times: 1 },
  );
  const checking = page.waitForRequest('**/api/config');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await checking;
  const prompt = page.getByRole('dialog', { name: 'Delete result', exact: true });
  try {
    await page.getByRole('button', { name: 'Delete result', exact: true }).click();
    await expect(prompt.getByRole('button', { name: 'Yes, delete' })).toBeDisabled();
    await expect(prompt.getByRole('status')).toHaveText('Loading preferences…');
  } finally {
    resume.resolve();
  }
  await prompt.getByRole('checkbox', { name: "Don't ask again" }).check();
  Object.assign(config, { userId: 8, username: 'bob' });
  const nextAccount = page.waitForResponse('**/api/preferences');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await nextAccount;
  await expect(prompt).toHaveCount(0);
  expect(writes).toEqual([]);
});

for (const confirm of [true, false]) {
  test(`deleting one of two results with the same URL preserves the other ${confirm ? 'with' : 'without'} confirmation`, async ({
    page,
  }) => {
    const url = String.raw`${original}/"Draft"\Page*? (OR) | end`;
    const personal = {
      id: `7:${url}`,
      url,
      title: 'My copy',
      domain: 'example.com',
    };
    const shared = { ...personal, id: url, title: 'Shared copy' };
    await mockAPI(page, {
      config: {
        authMode: 'user',
        userId: 7,
        username: 'admin',
        hotkeys: { delete: 'delete_result', arrowdown: 'select_next_result' },
      },
    });
    await page.route('**/api/preferences', (route) =>
      route.fulfill({
        json: { user_id: 7, revision: '1', overrides: { confirmDeleteResult: confirm } },
      }),
    );
    let sendLatePage: (() => void) | undefined;
    await page.routeWebSocket('**/search', (socket) => {
      socket.onMessage((message) => {
        if (JSON.parse(String(message)).page_key === 'next') {
          sendLatePage = () => socket.send(JSON.stringify({ documents: [personal] }));
        } else {
          socket.send(
            JSON.stringify({ documents: [shared, personal], total: 2, page_key: 'next' }),
          );
        }
      });
    });
    const requests: unknown[] = [];
    await page.route('**/api/delete', (route) => {
      requests.push(route.request().postDataJSON());
      return route.fulfill({ json: { deleted: 1 } });
    });
    await page.goto('/?q=article');
    await expect.poll(() => !!sendLatePage).toBe(true);
    const titles = page.locator('[data-result-link]');
    await expect(titles).toHaveText(['Shared copy', 'My copy']);
    const prompt = page.getByRole('dialog', { name: 'Delete result', exact: true });
    if (confirm) {
      const chooseDelete = async () => {
        await page.getByRole('button', { name: 'Actions for My copy', exact: true }).click();
        await page.getByRole('button', { name: 'Delete result', exact: true }).click();
      };
      await chooseDelete();
      await expect(prompt).toContainText(url);
      await expect(prompt).toContainText(personal.title);
      await prompt.getByRole('button', { name: 'No', exact: true }).click();
      await expect(titles).toHaveCount(2);
      expect(requests).toEqual([]);
      await chooseDelete();
      await prompt.getByRole('button', { name: 'Yes, delete', exact: true }).click();
    } else {
      await page.keyboard.press('ArrowDown');
      await expect(page.locator('.result-card-active [data-result-link]')).toHaveText('My copy');
      await page.keyboard.press('Delete');
      await expect(prompt).toHaveCount(0);
    }
    await expect(titles).toHaveText(['Shared copy']);
    sendLatePage!();
    await page.getByRole('button', { name: 'Actions', exact: true }).click();
    await expect(page.getByText('1 result', { exact: true })).toBeVisible();
    await expect(titles).toHaveText(['Shared copy']);
    expect(requests).toEqual([
      { query: String.raw`id:"7:${original}/\"Draft\"\\Page*? (OR) | end"` },
    ]);
  });
}

test('a result stays visible until the server confirms exactly one deletion', async ({ page }) => {
  await mockAPI(page);
  await page.addInitScript(() => localStorage.setItem('hister-skip-delete-confirm', 'true'));
  await page.goto('/?q=article');
  for (const body of [
    'Sign in to continue.',
    '{"deleted":0}',
    '{"deleted":2}',
    '{"deleted":"1"}',
  ]) {
    await page.route('**/api/delete', (route) => route.fulfill({ body }), { times: 1 });
    await openActions(page);
    await page.getByRole('button', { name: 'Delete result', exact: true }).click();
    await expect(
      page.getByText(
        body === '{"deleted":0}'
          ? 'Document not found or unavailable for deletion.'
          : 'Could not confirm deletion. Refresh the results before trying again.',
      ),
    ).toBeVisible();
    await expect(page.locator('[data-result-link]')).toHaveText(preview.title);
    await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
  }
});

test('an older server without the id filter cannot receive a single result deletion', async ({
  page,
}) => {
  await mockAPI(page, {
    config: {
      hotkeys: { delete: 'delete_result' },
      search: {
        version: 3,
        fields: [],
        facets: [],
        sort: { field: '', options: [] },
        valueSets: {},
      },
    },
  });
  await page.addInitScript(() => localStorage.setItem('hister-skip-delete-confirm', 'true'));
  const requests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/delete')) requests.push(request.url());
  });
  await page.goto('/?q=article');
  await openActions(page);
  await expect(page.getByRole('button', { name: 'Delete result', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Delete');
  await expect(page.getByRole('dialog', { name: 'Delete result' })).toHaveCount(0);
  await expect(page.locator('[data-result-link]')).toHaveText(preview.title);
  expect(requests).toEqual([]);
});

test('a history result without a document ID cannot delete an indexed copy', async ({ page }) => {
  await mockAPI(page, { config: { hotkeys: { delete: 'delete_result' } } });
  await page.addInitScript(() => localStorage.setItem('hister-skip-delete-confirm', 'true'));
  await page.routeWebSocket('**/search', (socket) => {
    socket.onMessage(() =>
      socket.send(
        JSON.stringify({
          documents: [],
          history: [{ url: original, title: preview.title }],
          total: 0,
        }),
      ),
    );
  });
  const requests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/delete')) requests.push(request.url());
  });
  await page.goto('/?q=article');
  await openActions(page);
  await expect(page.getByRole('button', { name: 'Forget for this query' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete result' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Delete');
  await expect(page.getByRole('dialog', { name: 'Delete result' })).toHaveCount(0);
  await expect(page.locator('[data-result-link]')).toHaveText(preview.title);
  expect(requests).toEqual([]);
});

test('changing viewport closes the previous menu and fits the new layout', async ({ page }) => {
  await mockAPI(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/?q=article');
  await openActions(page);
  await expect(page.getByRole('dialog', { name: 'Result actions', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await openActions(page);
  await expect(page.getByRole('menu')).toBeVisible();
  await page.setViewportSize({ width: 320, height: 568 });
  await expect(page.getByRole('menu')).toHaveCount(0);
  await openActions(page);
  await page.getByRole('button', { name: 'Disable indexing', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Disable indexing', exact: true });
  await expect(editor.getByRole('button', { name: 'This Domain', exact: true })).toBeInViewport();
  await expect(async () => {
    const box = (await editor.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(568);
  }).toPass();
  await page.screenshot({ path: test.info().outputPath('skip-editor-small.png') });
});

test('preview close buttons are named while loading, after failure, and after recovery', async ({
  page,
}) => {
  await mockAPI(page);
  let finish: () => void = () => {};
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let attempts = 0;
  await page.route('**/api/preview?**', async (route) => {
    if (++attempts === 1) {
      await pending;
      await route.fulfill({ status: 500 });
    } else {
      await route.fulfill({ json: preview });
    }
  });
  await page.goto(previewPath());
  await expect(page.getByRole('status')).toHaveText('Loading…');
  await expect(page.getByRole('button', { name: 'Close preview', exact: true })).toBeVisible();
  finish();
  await expect(page.getByRole('alert')).toContainText('Could not load this preview.');
  await expect(page.getByRole('button', { name: 'Close preview', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByText('Saved article content', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close preview', exact: true }).click();
  await expect(page.getByRole('searchbox', { name: 'Search your history' })).toBeVisible();
});
