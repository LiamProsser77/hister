import { expect, test, type Locator, type Page } from '@playwright/test';

import type { PreferenceValue } from '../../src/lib/preferences';
import { mockAPI, original } from './fixtures';

const context = 'Surrounding search result context. '.repeat(25);
const longText = `<mark>needle</mark> ${context} End of the excerpt.`;

async function mockSnippets(page: Page, texts: string[], config?: Record<string, unknown>) {
  await mockAPI(page, { canWrite: false, config });
  await page.routeWebSocket('**/search', (socket) => {
    socket.onMessage(() =>
      socket.send(
        JSON.stringify({
          documents: texts.map((text, index) => ({
            id: `document-${index}`,
            url: `${original}/${index}`,
            title: `Article ${index + 1}`,
            domain: 'example.com',
            text,
            added: 1700000000,
          })),
          total: texts.length,
        }),
      ),
    );
  });
}

async function expectClipped(snippet: Locator, clipped: boolean) {
  await expect
    .poll(() => snippet.evaluate((element) => element.scrollHeight > element.clientHeight + 1))
    .toBe(clipped);
  if (clipped) {
    expect(
      await snippet.evaluate(
        (element) => element.clientHeight / parseFloat(getComputedStyle(element).lineHeight),
      ),
    ).toBeCloseTo(3, 1);
  }
}

test('long snippets expand individually with keyboard access and preserve their highlights', async ({
  page,
}) => {
  await mockSnippets(page, [longText, longText, 'A short excerpt.', '']);
  await page.goto('/?q=needle');
  const rows = page.locator('[data-result]');
  await expect(rows).toHaveCount(4);
  await page.evaluate(() => document.fonts.ready);
  const snippet = rows.first().locator('.result-snippet');
  await expect(snippet).toContainText(context.trim());
  await expect(snippet.locator('mark')).toHaveText('needle');
  await expectClipped(snippet, true);
  await expectClipped(rows.nth(1).locator('.result-snippet'), true);
  await expect(rows.nth(2).getByRole('button', { name: 'Show more', exact: true })).toHaveCount(0);
  await expect(rows.nth(3).locator('.result-snippet')).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('compact-snippets.png') });

  const expand = rows.first().getByRole('button', { name: 'Show more', exact: true });
  await expect(expand).toHaveAttribute('aria-expanded', 'false');
  await expect(expand).toHaveAttribute('aria-controls', (await snippet.getAttribute('id'))!);
  await expand.focus();
  await expand.press('Enter');
  await expect(page).toHaveURL(/q=needle/);
  const collapse = rows.first().getByRole('button', { name: 'Show less', exact: true });
  await expect(collapse).toBeFocused();
  await expect(collapse).toHaveAttribute('aria-expanded', 'true');
  await expectClipped(snippet, false);
  await expectClipped(rows.nth(1).locator('.result-snippet'), true);
  await expect(snippet.locator('mark')).toHaveText('needle');
  await collapse.press('Space');
  await expectClipped(snippet, true);
  await expect(expand).toBeFocused();
});

test('documents with the same URL keep separate snippet expansion and overflow after reordering', async ({
  page,
}) => {
  await mockAPI(page, { canWrite: false });
  const shared = { id: original, url: original, title: 'Shared copy', text: longText };
  const personal = { ...shared, id: `7:${original}`, title: 'Personal copy' };
  await page.routeWebSocket('**/search', (socket) => {
    socket.onMessage((message) => {
      const documents =
        JSON.parse(String(message)).text === 'short'
          ? [{ ...personal, text: 'Short personal excerpt.' }, shared]
          : [shared, personal];
      socket.send(JSON.stringify({ documents, total: 2 }));
    });
  });
  await page.goto('/?q=needle');
  const rows = page.getByRole('article');
  const sharedRow = rows.filter({
    has: page.getByRole('link', { name: 'Shared copy', exact: true }),
  });
  const personalRow = rows.filter({
    has: page.getByRole('link', { name: 'Personal copy', exact: true }),
  });
  const showMore = { name: 'Show more', exact: true };
  await sharedRow.getByRole('button', showMore).click();
  await expectClipped(sharedRow.locator('.result-snippet'), false);
  await expectClipped(personalRow.locator('.result-snippet'), true);

  await page.getByRole('searchbox').fill('short');
  await expect(rows.first()).toContainText('Short personal excerpt.');
  const personalToggle = personalRow.getByRole('button', { name: /^Show (more|less)$/ });
  await expect(personalToggle).toHaveCount(0);
  await sharedRow.getByRole('button', { name: 'Show less', exact: true }).click();
  await expectClipped(sharedRow.locator('.result-snippet'), true);
  await expect(sharedRow.getByRole('button', showMore)).toBeVisible();
  await expect(personalToggle).toHaveCount(0);
});

test('history snippets without document IDs stay independent of indexed copies and other history entries', async ({
  page,
}) => {
  await mockAPI(page, { canWrite: false });
  const entry = { url: original, title: 'History entry', text: longText };
  await page.routeWebSocket('**/search', (socket) => {
    socket.onMessage((message) => {
      const results =
        JSON.parse(String(message)).text === 'history'
          ? { history: [entry, { ...entry, url: `${original}/other`, title: 'Other entry' }] }
          : { documents: [{ ...entry, id: original, title: 'Indexed copy' }] };
      socket.send(JSON.stringify(results));
    });
  });
  await page.goto('/?q=history');
  const rows = page.getByRole('article');
  await rows.first().getByRole('button', { name: 'Show more', exact: true }).click();
  await expectClipped(rows.first().locator('.result-snippet'), false);
  await expectClipped(rows.nth(1).locator('.result-snippet'), true);

  const search = page.getByRole('searchbox');
  await search.fill('indexed');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Indexed copy');
  await expectClipped(rows.first().locator('.result-snippet'), true);
  await search.fill('history');
  await expect(rows).toHaveCount(2);
  await expectClipped(rows.first().locator('.result-snippet'), false);
});

test('the expanded snippet preference persists and can return to compact snippets', async ({
  page,
}) => {
  await mockSnippets(page, [longText, longText]);
  await page.goto('/?q=needle');
  const snippets = page.locator('.result-snippet');
  await expect(snippets).toHaveCount(2);
  await expectClipped(snippets.first(), true);

  const actions = page.getByRole('button', { name: 'Actions', exact: true });
  const preference = page.getByRole('checkbox', { name: 'Always expand snippets', exact: true });
  await actions.click();
  await preference.check();
  await page.keyboard.press('Escape');
  for (const snippet of await snippets.all()) await expectClipped(snippet, false);

  await page.locator('[data-result]').first().getByRole('button', { name: 'Show less' }).click();
  await expectClipped(snippets.first(), true);
  await expectClipped(snippets.nth(1), false);
  await page.reload();
  await expect(snippets).toHaveCount(2);
  for (const snippet of await snippets.all()) await expectClipped(snippet, false);
  await actions.click();
  await expect(preference).toBeChecked();
  await preference.uncheck();
  await page.keyboard.press('Escape');
  for (const snippet of await snippets.all()) await expectClipped(snippet, true);
  await page.reload();
  await expect(snippets).toHaveCount(2);
  for (const snippet of await snippets.all()) await expectClipped(snippet, true);
});

test('changing the browser snippet default in My preferences clears individual choices in open search results', async ({
  page,
  context,
}) => {
  await page.addInitScript(() => localStorage.setItem('hister-expanded-snippets', 'true'));
  await mockSnippets(page, [longText, longText]);
  await page.goto('/?q=needle');
  const rows = page.locator('[data-result]');
  const first = rows.first().locator('.result-snippet');
  const second = rows.nth(1).locator('.result-snippet');
  await expectClipped(first, false);
  await rows.first().getByRole('button', { name: 'Show less' }).click();
  await expectClipped(first, true);
  await expectClipped(second, false);

  const settings = await context.newPage();
  await mockAPI(settings, { canWrite: false });
  await settings.goto('/preferences');
  const control = { name: 'Always expand snippets', exact: true };
  const preference = settings.getByRole('checkbox', control);
  await expect(preference).toBeChecked();
  await settings.getByRole('button', { name: 'Use default for Always expand snippets' }).click();
  await expectClipped(second, true);
  await preference.check();
  await expectClipped(first, false);
  await expectClipped(second, false);

  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  await page.getByRole('checkbox', control).uncheck();
  await expect(preference).not.toBeChecked();
  await expect(preference).toHaveAccessibleDescription('Your choice. Instance default (off)');
});

test('account snippet defaults persist while individual choices survive a refresh without saving', async ({
  page,
}) => {
  await mockSnippets(page, [longText, longText], {
    authMode: 'user',
    authenticated: true,
    userId: 7,
    username: 'alice',
  });
  const patches: unknown[] = [];
  let overrides: { expandSnippets?: PreferenceValue<'expandSnippets'> } = { expandSnippets: true };
  await page.route('**/api/preferences', (route) => {
    if (route.request().method() === 'PATCH') {
      const patch = route.request().postDataJSON();
      patches.push(patch);
      overrides = patch.changes.expandSnippets === null ? {} : patch.changes;
    }
    return route.fulfill({ json: { user_id: 7, revision: String(patches.length), overrides } });
  });
  await page.goto('/?q=needle');
  const rows = page.locator('[data-result]');
  const first = rows.first().locator('.result-snippet');
  const second = rows.nth(1).locator('.result-snippet');
  await rows.first().getByRole('button', { name: 'Show less' }).click();
  await expectClipped(first, true);
  await expectClipped(second, false);

  const resume = Promise.withResolvers<void>();
  await page.route(
    '**/api/config',
    async (route) => {
      await resume.promise;
      await route.fallback();
    },
    { times: 1 },
  );
  const configRequest = page.waitForRequest('**/api/config');
  const refreshed = page.waitForResponse('**/api/preferences');
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await configRequest;
    await expectClipped(second, false);
  } finally {
    resume.resolve();
  }
  await refreshed;
  await expectClipped(second, false);
  await expectClipped(first, true);
  expect(patches).toEqual([]);

  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  const preference = page.getByRole('checkbox', { name: 'Always expand snippets' });
  await preference.uncheck();
  await expect.poll(() => patches).toEqual([{ revision: '0', changes: { expandSnippets: false } }]);
  await page.getByRole('link', { name: 'My preferences', exact: true }).click();
  await expect(preference).toHaveAccessibleDescription('Your choice. Instance default (off)');
  await page.getByRole('button', { name: 'Use default for Always expand snippets' }).click();
  await expect
    .poll(() => patches)
    .toEqual([
      { revision: '0', changes: { expandSnippets: false } },
      { revision: '1', changes: { expandSnippets: null } },
    ]);
  await page.reload();
  await expect(preference).toBeEnabled();
  await expect(preference).toHaveAccessibleDescription('Using instance default (off)');
  expect(await page.evaluate(() => localStorage.getItem('hister-expanded-snippets'))).toBeNull();
});

test('snippet controls follow available width and updated search text', async ({ page }) => {
  const mediumText = 'Useful context for this search result. '.repeat(4);
  await mockSnippets(page, [mediumText]);
  await page.setViewportSize({ width: 1100, height: 812 });
  await page.goto('/?q=needle');
  const row = page.locator('[data-result]');
  const snippet = row.locator('.result-snippet');
  const expand = row.getByRole('button', { name: 'Show more', exact: true });
  await expect(snippet).toHaveText(mediumText.trim());
  await page.evaluate(() => document.fonts.ready);
  await expectClipped(snippet, false);
  await expect(expand).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 812 });
  await expectClipped(snippet, true);
  await expect(expand).toBeVisible();
  await page.setViewportSize({ width: 1100, height: 812 });
  await expectClipped(snippet, false);
  await expect(expand).toHaveCount(0);

  await page.routeWebSocket('**/search', (socket) => {
    socket.onMessage((message) => {
      const request = JSON.parse(String(message));
      socket.send(
        JSON.stringify({
          documents: [
            {
              id: 'document-0',
              url: `${original}/0`,
              title: 'Article 1',
              text: request.text === 'short' ? 'Short replacement.' : longText,
            },
          ],
          total: 1,
        }),
      );
    });
  });
  await page.reload();
  await expectClipped(snippet, true);
  await expect(expand).toBeVisible();
  const search = page.getByRole('searchbox');
  await search.fill('short');
  await expect(snippet).toHaveText('Short replacement.');
  await expectClipped(snippet, false);
  await expect(expand).toHaveCount(0);
  await search.fill('needle');
  await expect(snippet).toContainText('End of the excerpt.');
  await expectClipped(snippet, true);
  await expect(expand).toBeVisible();
});
