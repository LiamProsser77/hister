// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test } from '@playwright/test';

test('visitors can get troubleshooting help or support the project', async ({ page, isMobile }) => {
  await page.goto('/docs/troubleshooting');
  const article = page.getByRole('article');
  await expect
    .soft(article.getByRole('link', { name: 'Ask the community', exact: true }))
    .toHaveAttribute('href', 'https://discord.gg/beEyuHxRSs');
  await expect
    .soft(article.getByRole('link', { name: 'Report a bug', exact: true }))
    .toHaveAttribute('href', 'https://github.com/asciimoo/nogon/issues/new');

  const header = page.getByRole('banner');
  if (isMobile) {
    // The diagnostic command's copy button appears once the page is interactive.
    await expect(article.getByRole('button', { name: 'Copy code block' }).first()).toBeVisible();
    await header.getByRole('button', { name: 'Open menu' }).click();
  }
  const support = header.getByRole('link', { name: /^support us$/i });
  await expect(support).toHaveAttribute('href', '/support');
  await support.click();
  await expect(page.getByRole('heading', { name: 'Sponsor Development' })).toBeVisible();
});

test('Markdown renders imported configuration cards and the quickstart image preview', async ({
  page,
}) => {
  await page.goto('/docs/configuration');
  const address = page.locator('[aria-labelledby="config-option-address"]');
  await expect(address.getByText('server', { exact: true })).toBeVisible();
  await expect(address.getByText('127.0.0.1:4433', { exact: true })).toBeVisible();

  await page.goto('/docs/quickstart');
  const image = page.getByRole('button', { name: /Open image preview: Screenshot of Nogon/ });
  await image.click();
  const preview = page.getByRole('dialog', { name: 'Image preview' });
  await expect(preview.getByRole('img')).toHaveAttribute(
    'src',
    await image.evaluate((element: HTMLImageElement) => element.src),
  );
  await page.keyboard.press('Escape');
  await expect(preview).toBeHidden();
});

test('canonical metadata uses the Nogon domain and preserves existing page paths', async ({
  page,
}) => {
  for (const path of ['/', '/docs/quickstart', '/posts/how-hister-works']) {
    await page.goto(path);
    const canonical = `https://nogon.eu${path}`;
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', canonical);
    await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', canonical);
    await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
      'content',
      'https://nogon.eu/logo.png',
    );
    const feed = page.locator('link[rel="alternate"][type="application/rss+xml"]');
    await expect(feed).toHaveAttribute('title', 'Nogon Posts');
    await expect(feed).toHaveAttribute('href', '/posts/rss.xml');
    const schemas = await page.locator('script[type="application/ld+json"]').allTextContents();
    expect(schemas.length).toBeGreaterThan(0);
    for (const schema of schemas) {
      const data = JSON.parse(schema);
      expect(data['@graph'].some((node: { url?: string }) => node.url === canonical)).toBe(true);
      expect(schema).not.toContain('hister.org');
    }
  }
});

test('discovery links use Nogon while existing RSS article identities remain stable', async ({
  page,
  request,
}) => {
  await page.goto('/');
  const robots = await request.get('/robots.txt');
  expect(robots.ok()).toBe(true);
  expect(await robots.text()).toContain('Sitemap: https://nogon.eu/sitemap.xml');

  for (const path of ['/sitemap.xml', '/posts/rss.xml']) {
    const response = await request.get(path);
    expect(response.ok()).toBe(true);
    const parsed = await page.evaluate(
      (xml) => {
        const document = new DOMParser().parseFromString(xml, 'application/xml');
        return {
          errors: document.querySelectorAll('parsererror').length,
          locations: Array.from(document.querySelectorAll('loc'), (node) => node.textContent),
          links: Array.from(
            document.querySelectorAll('link'),
            (node) => node.getAttribute('href') || node.textContent,
          ),
          items: Array.from(document.querySelectorAll('item'), (item) => ({
            link: item.querySelector('link')?.textContent,
            guid: item.querySelector('guid')?.textContent,
          })),
        };
      },
      await response.text(),
    );
    expect(parsed.errors).toBe(0);
    const urls = [...parsed.locations, ...parsed.links];
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) expect(url).toMatch(/^https:\/\/nogon\.eu\//);
    if (path === '/posts/rss.xml') {
      expect(parsed.items.length).toBeGreaterThan(0);
      for (const item of parsed.items) {
        expect(item.guid).toBe(item.link?.replace('https://nogon.eu/', 'https://hister.org/'));
      }
    } else {
      expect(parsed.locations).toContain('https://nogon.eu/docs/quickstart');
      expect(parsed.locations).toContain('https://nogon.eu/posts/how-hister-works');
    }
  }
});

test('new users can follow the setup steps from installation to their first search', async ({
  page,
}) => {
  await page.goto('/docs');
  await expect(page.getByRole('heading', { level: 2 }).first()).toHaveText(
    'Start searching with Nogon',
  );

  for (const [link, destination] of [
    ['Install Nogon', 'Installing Nogon'],
    ['Connect your browser', 'Installing a Browser Extension'],
    ['Find your first page', 'Accessing the Web Interface'],
  ]) {
    const setup = page.getByRole('region', { name: 'Start searching with Nogon' });
    await setup.getByRole('link', { name: new RegExp(link) }).click();
    await expect(page.getByRole('heading', { name: destination, exact: true })).toBeInViewport();
    if (link === 'Connect your browser') {
      const article = await page.getByRole('article').innerText();
      const afterInstallLinks = article.split('Install from Firefox Add-ons')[1];
      expect(afterInstallLinks).toBeDefined();
      const extensionSetup = afterInstallLinks.split('Accessing the Web Interface')[0];
      for (const control of ['Automatic indexing', 'Index this page now', 'This Domain']) {
        expect(extensionSetup).toContain(control);
      }
    }
    if (link === 'Find your first page') {
      await expect(
        page.getByText('Search for a few distinctive words from the page.', { exact: false }),
      ).toBeVisible();
    }
    await page.goto('/docs');
  }

  await page.getByRole('link', { name: /^Configuration Reference/ }).click();
  await expect(
    page.getByRole('heading', { name: 'Configuration Reference', level: 1 }),
  ).toBeVisible();
});

test('the import guide links directly to the failed URL retry instructions', async ({ page }) => {
  await page.goto('/docs/import');
  await page.getByRole('link', { name: 'Retrying Failed URLs', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Inspect Failures', exact: true }),
  ).toBeInViewport();
});

test('the installation guide starts with links to each installation method', async ({ page }) => {
  await page.goto('/docs/installing');
  const article = page.getByRole('article');
  const title = 'Choose an installation method';
  await expect(article.getByRole('heading', { level: 2 }).first()).toHaveText(title);
  const chooser = article.getByRole('navigation', { name: title });

  for (const [method, anchor] of [
    ['Prebuilt binary', 'prebuilt-binary'],
    ['Homebrew', 'homebrew'],
    ['Docker', 'docker'],
    ['Nix', 'nix'],
    ['Proxmox VE', 'proxmox-ve'],
    ['Systemd', 'systemd'],
    ['Build from source', 'building-from-source'],
  ]) {
    await chooser.getByRole('link', { name: method, exact: true }).click();
    await expect(page).toHaveURL(`/docs/installing#${anchor}`);
    await expect(article.locator('h2:target')).toBeInViewport();
  }
});

test('Start Here guides follow setup without a separate task section', async ({ page }) => {
  await page.goto('/docs');
  await expect(page.getByRole('region', { name: 'Common tasks' })).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 2 }).nth(1)).toHaveText('Start Here');
  const guides = page.getByRole('region', { name: 'Start Here', exact: true });
  await expect(guides).toBeVisible();
  await guides.getByRole('link', { name: /^What Nogon Is/ }).focus();
  await page.keyboard.press('Tab');
  await expect(guides.getByRole('link', { name: /^Quickstart/ })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Quickstart', level: 1 })).toBeVisible();
});

test('the quickstart shows its first command without scrolling', async ({ page }) => {
  await page.goto('/docs/quickstart');
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByRole('button', { name: 'Copy code block' }).first()).toBeVisible();
  await expect(page.getByText('./nogon listen', { exact: true })).toBeInViewport({ ratio: 1 });
});

test('the docs entry page fits narrow phone screens', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto('/docs');
  await page.evaluate(() => document.fonts.ready);
  const width = await page.evaluate(() => ({
    content: document.documentElement.scrollWidth,
    viewport: document.documentElement.clientWidth,
  }));
  expect(width.content).toBeLessThanOrEqual(width.viewport);
});

test('documentation search, code copying, and page navigation remain available', async ({
  page,
  context,
  isMobile,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/docs/quickstart');
  await page.getByRole('button', { name: 'Copy code block' }).first().click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe('./nogon listen');

  if (isMobile) await page.getByRole('article').getByText('On this page', { exact: true }).click();
  await page
    .getByRole('navigation', { name: 'On this page', exact: true })
    .getByRole('link', { name: 'Installing a Browser Extension', exact: true })
    .click();
  await expect(
    page.getByRole('heading', { name: 'Installing a Browser Extension', exact: true }),
  ).toBeInViewport();

  const search = page.getByRole('combobox', { name: 'Search all documentation' });
  await search.fill('MCP');
  await expect(page.getByRole('option').first()).toContainText('MCP Integration');
  await search.press('Enter');
  await expect(page.getByRole('heading', { name: 'MCP Integration', level: 1 })).toBeVisible();

  if (isMobile) await page.getByText('Browse', { exact: true }).click();
  await page
    .getByRole('navigation', { name: 'Documentation', exact: true })
    .getByRole('link', { name: 'Quickstart', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: 'Quickstart', level: 1 })).toBeVisible();
});
