import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { expect } from 'playwright/test';

async function openExtension(t) {
  const extension = fileURLToPath(new URL('../../dist/', import.meta.url));
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    colorScheme: 'light',
  });
  t.after(() => context.close());
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  await expect
    .poll(() =>
      worker.evaluate(async () => (await chrome.storage.local.get('histerURL')).histerURL),
    )
    .toBeTruthy();
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  return { context, worker, page };
}

test('changing the popup theme keeps connection edits private until Save', async (t) => {
  const { context, worker, page } = await openExtension(t);
  const connectionChecks = [];
  await context.route(/^https?:\/\//, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/config') connectionChecks.push(url.origin);
    return route.fulfill({ json: {} });
  });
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

for (const view of ['popup', 'options']) {
  test(`${view} preserves public submissions during an outage and retries the profile check`, async (t) => {
    const { context, worker, page } = await openExtension(t);
    await context.route(/^https?:\/\//, (route) => route.fulfill({ json: {} }));
    await worker.evaluate(() =>
      chrome.storage.local.set({
        histerURL: 'https://saved.example/nogon/',
        histerProfileUserID: 7,
        submitPublicDocuments: true,
      }),
    );
    let online = false;
    await context.route('https://saved.example/nogon/api/profile', (route) =>
      online ? route.fulfill({ json: { user_id: 7 } }) : route.abort('connectionrefused'),
    );
    await page.goto(new URL('/' + view + '.html', worker.url()).href);
    await page.getByText('Server unreachable', { exact: true }).waitFor();
    assert.equal(
      await page.getByRole('button', { name: 'Authenticate with Browser Session' }).isVisible(),
      false,
    );
    const readSettings = () =>
      worker.evaluate(() =>
        chrome.storage.local.get(['histerProfileUserID', 'submitPublicDocuments']),
      );
    assert.deepEqual(await readSettings(), { histerProfileUserID: 7, submitPublicDocuments: true });
    online = true;
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await page.getByText('Server unreachable', { exact: true }).waitFor({ state: 'hidden' });
    if (view === 'popup') await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('switch', { name: 'Submit as public documents' }).waitFor();
    assert.equal(
      await page.getByRole('switch', { name: 'Submit as public documents' }).isChecked(),
      true,
    );
    assert.deepEqual(await readSettings(), { histerProfileUserID: 7, submitPublicDocuments: true });
  });
}

test('the popup visibly distinguishes applying a page label from saving the profile default', async (t) => {
  const { context, worker, page } = await openExtension(t);
  const articleURL = 'https://article.example/notes';
  const applied = [];
  await worker.evaluate(() => chrome.storage.local.set({ indexingEnabled: false }));
  await context.route(/^https?:\/\//, (route) => {
    const request = route.request();
    if (request.url() === articleURL)
      return route.fulfill({ contentType: 'text/html', body: '<title>Notes</title>' });
    if (new URL(request.url()).pathname === '/api/label') applied.push(request.postDataJSON());
    return route.fulfill({ json: { user_id: 7 } });
  });
  const article = await context.newPage();
  await article.goto(articleURL);
  await article.bringToFront();
  await page.setViewportSize({ width: 320, height: 480 });
  await page.goto(new URL('/popup.html', worker.url()).href);
  await expect(page.getByPlaceholder('Add label...')).toBeEditable();
  const apply = page.getByRole('button', { name: 'Apply to this page', exact: true });
  const save = page.getByRole('button', { name: 'Save as default', exact: true });
  for (const [action, name] of [
    [apply, 'Apply to this page'],
    [save, 'Save as default'],
  ]) {
    await expect(action).toHaveText(name, { useInnerText: true });
    await expect(action).toBeInViewport({ ratio: 1 });
  }
  const label = page.getByRole('textbox', { name: 'Label', exact: true });
  await label.fill('research');
  await save.click();
  await expect(page.getByText('Default label saved', { exact: true })).toBeVisible();
  await page.reload();
  await expect(label).toHaveValue('research');
  assert.deepEqual(applied, []);

  await label.fill('reading');
  await apply.click();
  await expect(page.getByText('Label applied to this page', { exact: true })).toBeVisible();
  assert.deepEqual(applied, [{ url: articleURL, label: 'reading' }]);
  await page.reload();
  await expect(label).toHaveValue('research');
});

test('a short popup shows recovery controls first and restores page actions after reconnecting', async (t) => {
  const { context, worker, page } = await openExtension(t);
  await page.setViewportSize({ width: 320, height: 220 });
  let online = false;
  const retryResponse = Promise.withResolvers();
  await context.route(/^https?:\/\//, async (route) => {
    if (new URL(route.request().url()).pathname !== '/api/profile')
      return route.fulfill({ json: {} });
    if (!online) return route.abort('connectionrefused');
    await retryResponse.promise;
    return route.fulfill({ json: { user_id: 7 } });
  });
  await page.goto(new URL('/popup.html', worker.url()).href);
  const error = page.getByText('Server unreachable', { exact: true });
  const retry = page.getByRole('button', { name: 'Retry' });
  const settings = page.getByRole('button', { name: 'Settings', exact: true });
  const localSwitch = page.getByRole('switch', { name: 'Automatic indexing' });
  const actions = [
    page.getByRole('button', { name: 'Index this page now' }),
    page.getByPlaceholder('Add label...'),
    page.getByRole('button', { name: 'This Domain' }),
  ];
  await expect(error).toBeInViewport({ ratio: 1 });
  await expect(retry).toBeInViewport({ ratio: 1 });
  await expect(localSwitch).toBeInViewport({ ratio: 1 });
  assert.ok((await error.boundingBox()).y < (await localSwitch.boundingBox()).y);
  for (const action of actions) await expect(action).toBeHidden();
  await settings.click();
  await expect(error).toBeInViewport({ ratio: 1 });
  await expect(page.getByPlaceholder('Server URL...')).toBeEditable();
  await settings.click();
  online = true;
  await retry.click();
  await expect(page.getByRole('status')).toHaveText('Checking connection…');
  for (const action of actions) await expect(action).toBeHidden();
  retryResponse.resolve();
  for (const action of actions) await expect(action).toBeVisible();
  await expect(error).toBeHidden();
});

test('options treats a temporary server error and rejected credentials differently', async (t) => {
  const { context, worker, page } = await openExtension(t);
  await worker.evaluate(() =>
    chrome.storage.local.set({
      histerURL: 'https://saved.example/',
      histerToken: 'test-token',
      histerProfileUserID: 7,
      submitPublicDocuments: true,
    }),
  );
  let status = 503;
  await context.route('https://saved.example/api/profile', (route) => route.fulfill({ status }));
  await page.goto(new URL('/options.html', worker.url()).href);
  const retry = page.getByRole('button', { name: 'Retry' });
  await retry.waitFor();
  await page.getByRole('button', { name: 'Save Settings' }).click();
  await page.getByText('Settings saved', { exact: true }).waitFor();
  const settings = () =>
    worker.evaluate(() =>
      chrome.storage.local.get(['histerProfileUserID', 'submitPublicDocuments']),
    );
  assert.deepEqual(await settings(), { histerProfileUserID: 7, submitPublicDocuments: true });
  status = 403;
  await retry.click();
  await page.getByText('Authentication required', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Authenticate with Browser Session' }).waitFor();
  assert.deepEqual(await settings(), { histerProfileUserID: 0, submitPublicDocuments: false });
  await page.getByRole('button', { name: 'Save Settings' }).click();
  await page.getByText('Settings saved, but the access token was rejected.').waitFor();
  status = 200;
  await page.reload();
  await page.getByRole('button', { name: 'Authenticate with Browser Session' }).waitFor();
  assert.equal(await retry.count(), 0);
  assert.equal(await page.getByRole('switch', { name: 'Submit as public documents' }).count(), 0);
});

test('an open popup cannot enable public submissions for a different saved server', async (t) => {
  const { context, worker, page } = await openExtension(t);
  await context.route(/^https?:\/\//, (route) => route.fulfill({ json: { user_id: 7 } }));
  await page.goto(new URL('/popup.html', worker.url()).href);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const toggle = page.getByRole('switch', { name: 'Submit as public documents' });
  await toggle.waitFor();
  await worker.evaluate(() =>
    chrome.storage.local.set({
      histerURL: 'https://other.example/',
      histerProfileUserID: 0,
      submitPublicDocuments: false,
    }),
  );
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  assert.equal(
    await worker.evaluate(
      async () => (await chrome.storage.local.get('submitPublicDocuments')).submitPublicDocuments,
    ),
    false,
  );
});

test('the popup explains why a draft connection could not be saved', async (t) => {
  const { context, worker, page } = await openExtension(t);
  await page.setViewportSize({ width: 320, height: 220 });
  await context.route(/^https?:\/\//, (route) => route.fulfill({ json: { user_id: 7 } }));
  let offline = true;
  await context.route('https://draft.example/api/config', (route) =>
    offline ? route.abort('connectionrefused') : route.fulfill({ status: 401 }),
  );
  await page.goto(new URL('/popup.html', worker.url()).href);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByPlaceholder('Server URL...').fill('https://draft.example');
  await page.getByPlaceholder('Optional access token...').fill('draft-token');
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await save.click();
  await expect(
    page.getByText('Server unreachable. Check the server URL and try again.'),
  ).toBeInViewport({ ratio: 1 });
  offline = false;
  await save.click();
  await page.getByText('The access token was rejected.').waitFor();
  assert.equal(
    await worker.evaluate(async () => (await chrome.storage.local.get('histerURL')).histerURL),
    'http://127.0.0.1:4433/',
  );
});
