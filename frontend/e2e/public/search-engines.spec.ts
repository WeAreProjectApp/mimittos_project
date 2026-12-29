import type { Page } from '@playwright/test';
import { test, expect } from '../test-with-coverage';
import { waitForPageLoad } from '../fixtures';
import { CATALOG_BROWSE, CATALOG_PRODUCT_DETAIL } from '../helpers/flow-tags';

const SITE = 'https://mimittos.com';

/**
 * Leaves the page only with what robots.txt lets a search engine read, also while it draws the page: of the rules that
 * match an address, the longest one decides.
 */
async function browseAsSearchEngine(page: Page, baseURL = '') {
  const robots = await (await page.request.get('/robots.txt')).text();
  const rules = [...robots.matchAll(/^(Allow|Disallow): (\S+)$/gm)]
    .map(([, kind, path]) => ({ allowed: kind === 'Allow', path }))
    .sort((a, b) => b.path.length - a.path.length);
  await page.route(`${baseURL}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    const rule = rules.find(({ path }) => pathname.startsWith(path));
    return rule?.allowed === false ? route.abort() : route.fallback();
  });
}

// What a search engine reads: the server writes it from the seeded catalog, so nothing is mocked here.
test.describe('Search engines', () => {
  test('should offer a product under its own name', { tag: [...CATALOG_PRODUCT_DETAIL, '@outcome:display'] }, async ({ page, baseURL }) => {
    await browseAsSearchEngine(page, baseURL);
    await page.goto('/catalog');
    await waitForPageLoad(page);
    // quality: allow-fragile-selector (product list links uniquely scoped by href pattern)
    await page.locator('a[href^="/peluches/"]').first().click();
    await page.waitForURL('**/peluches/*');

    // Opened directly, as a search engine does.
    await page.reload();
    const name = await page.getByRole('heading', { level: 1 }).textContent();

    await expect(page).toHaveTitle(`${name} — Peluche artesanal personalizable · MIMITTOS`);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'index, follow');
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `${SITE}${new URL(page.url()).pathname}`);
  });

  test('should list every product in the site map', { tag: [...CATALOG_BROWSE, '@outcome:display'] }, async ({ request }) => {
    // quality: allow-no-interaction (search engines read the site map directly, no page links to it)
    const products: { slug: string }[] = await (await request.get('/api/peluches/')).json();
    const siteMap = await (await request.get('/sitemap.xml')).text();

    const listed = [...siteMap.matchAll(/<loc>([^<]+\/peluches\/[^<]+)<\/loc>/g)].map(([, url]) => url);

    expect(products.length).toBeGreaterThan(1);
    expect(listed.sort()).toEqual(products.map(({ slug }) => `${SITE}/peluches/${slug}`).sort());
  });
});
