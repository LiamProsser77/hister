import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

test('changing the popup theme keeps connection edits private until Save', async (t) => {
  const extension = fileURLToPath(new URL('../../dist/', import.meta.url));
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    colorScheme: 'light',
  });
  t.after(() => context.close());

  const connectionChecks = [];
  await context.route(/^https?:\/\//, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/config') connectionChecks.push(url.origin);
    return route.fulfill({ json: {} });
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const page = await context.newPage();
  await page.goto(new URL('/popup.html', worker.url()).href);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const server = page.getByPlaceholder('Server URL...');
  await server.fill('https://draft.example');
  await page.getByPlaceholder('Optional access token...').fill('draft-token');
  const theme = page.getByRole('button', { name: 'Toggle theme' });
  await theme.click();
  await theme.getByText('Dark').waitFor();

  await server.fill('https://saved.example');
  const saved = page.waitForResponse('https://saved.example/api/profile');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await saved;
  assert.deepEqual(connectionChecks, ['https://saved.example']);
  await page.reload();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  assert.equal(await server.inputValue(), 'https://saved.example');
});
