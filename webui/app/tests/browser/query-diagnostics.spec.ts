import { expect, test } from '@playwright/test';
import { mockAPI } from './fixtures';

test('search keeps edits and focus from before the app loads', async ({ page }) => {
  await mockAPI(page);
  const { promise: bundle, resolve: loadBundle } = Promise.withResolvers<void>();
  await page.route('**/*', async (route) => {
    if (route.request().resourceType() === 'script') await bundle;
    await route.fallback();
  });
  // Vite serves the shell directly. Supply the HTML that the Go handler puts in it.
  await page.route('**/?q=bookmark', async (route) => {
    const response = await route.fetch();
    const html = (await response.text()).replace(
      '<!--nogon-basic-search-->',
      '<main id="basic-search"><form action="/basic"><label>Search <input type="search" name="q" value="bookmark"></label></form></main>',
    );
    await route.fulfill({ response, body: html });
  });
  await page.goto('/?q=bookmark', { waitUntil: 'commit' });
  const fallback = page.getByRole('searchbox', { name: 'Search', exact: true });
  try {
    await fallback.fill('edited tide tables');
    await fallback.evaluate((el: HTMLInputElement) => el.setSelectionRange(2, 6));
  } finally {
    loadBundle();
  }
  await expect(page.locator('#basic-search')).toHaveCount(0);
  const input = page.getByRole('searchbox');
  await expect(input).toHaveValue('edited tide tables');
  await expect(input).toBeFocused();
  await expect(input).toHaveJSProperty('selectionStart', 2);
  await expect(input).toHaveJSProperty('selectionEnd', 6);
  await expect(page).toHaveURL((url) => url.searchParams.get('q') === 'edited tide tables');
});

test('query errors are visible and clear after correcting the query', async ({ page }) => {
  await mockAPI(page);
  await page.routeWebSocket('**/search', (socket) => {
    socket.onMessage((message) => {
      const query = JSON.parse(String(message));
      socket.send(
        JSON.stringify({
          query,
          documents: [],
          history: [],
          total: 0,
          ...(query.text.endsWith('OR')
            ? { error: 'invalid query at character 8: expected a term after OR' }
            : {}),
        }),
      );
    });
  });
  await page.goto('/?q=needle%20OR');
  await expect(page.getByRole('alert')).toContainText('at character 8: expected a term after OR');
  await expect(page.getByText('No results found for', { exact: false })).toHaveCount(0);
  const input = page.locator('input').filter({ visible: true }).first();
  await expect(input).toHaveValue('needle OR');
  await input.fill('needle');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByText('No results found for', { exact: false })).toBeVisible();
});
