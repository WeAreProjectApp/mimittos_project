import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';

const SITE = 'https://mimittos.com';
const NEXT = 'http://localhost:3001';
const STORE = 'http://127.0.0.1:8001';
const DIR = '/tmp/rehearsal';
const BOT = { 'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' };

type Product = { slug: string; title: string };

const plain = (text = '') => text.replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&quot;/g, '"');
const report = (name: string, data: unknown) => console.log(`REHEARSAL ${name}: ${JSON.stringify(data)}`);

async function productsOf(request: APIRequestContext): Promise<Product[]> {
  return (await request.get(`${STORE}/api/peluches/`)).json();
}

/** Opens every product at the same moment, as a crawler in a hurry, and counts what the pages say. */
async function crawl(request: APIRequestContext, products: Product[]) {
  const started = Date.now();
  const pages = await Promise.all(products.map(async ({ slug, title }) => {
    const response = await request.get(`${NEXT}/peluches/${slug}`, { headers: BOT, timeout: 90_000 });
    const html = await response.text();
    return {
      ok: response.status() === 200,
      named: plain(/<title>([^<]*)<\/title>/.exec(html)?.[1]) === `${title} — Peluche artesanal personalizable · MIMITTOS`,
      hidden: /<meta name="robots" content="noindex/.test(html),
      own: html.includes(`<link rel="canonical" href="${SITE}/peluches/${slug}"/>`),
    };
  }));
  const count = (key: 'ok' | 'named' | 'hidden' | 'own') => pages.filter((page) => page[key]).length;
  return { ok: count('ok'), named: count('named'), hidden: count('hidden'), own: count('own'), seconds: (Date.now() - started) / 1000 };
}

/** What the server of the site asked the store for, as the front saw it. */
function asked() {
  const lines = readFileSync(`${DIR}/access.log`, 'utf8').split('\n').filter((line) => line.endsWith(' node'));
  return {
    list: lines.filter((line) => line.startsWith('GET /api/peluches/ ')).length,
    visits: lines.filter((line) => /^GET \/api\/peluches\/[^ ]+ /.test(line)).length,
    refused: lines.filter((line) => line.includes(' 429 ')).length,
  };
}

function linesOfTheSite() {
  const lines = readFileSync(`${DIR}/site.log`, 'utf8').split('\n').filter((line) => line.includes('[catalog]'));
  return { lines: lines.length, kinds: [...new Set(lines)].slice(0, 6) };
}

/** Draws a page in a browser that reads only what those rules let a search engine read: the longest that matches decides. */
async function draw(page: Page, address: string, robots: string) {
  const rules = [...robots.matchAll(/^(Allow|Disallow): (\S+)$/gm)]
    .map(([, kind, path]) => ({ allowed: kind === 'Allow', path }))
    .sort((a, b) => b.path.length - a.path.length);
  await page.unrouteAll();
  await page.route(`${SITE}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    return rules.find(({ path }) => pathname.startsWith(path))?.allowed === false ? route.abort() : route.fallback();
  });
  await page.goto(address);
  const heading = page.locator('main h1, main h2').first();
  await expect(heading).toBeVisible();
  return {
    heading: await heading.textContent(),
    title: await page.title(),
    robots: await page.locator('meta[name="robots"]').getAttribute('content'),
    canonical: await page.locator('link[rel="canonical"]').getAttribute('href'),
    photo: JSON.parse((await page.locator('#product-jsonld').textContent({ timeout: 10_000 }).catch(() => null)) ?? '{}').image,
  };
}

test('a normal day', async ({ request, page }) => {
  const products = await productsOf(request);
  const crawled = await crawl(request, products);
  const store = asked();
  const siteMap = await (await request.get(`${SITE}/sitemap.xml`, { headers: BOT })).text();
  const listed = siteMap.split(`${SITE}/peluches/`).length - 1;
  const address = `${SITE}/peluches/${products[0].slug}`;
  const browser = await draw(page, address, await (await request.get(`${SITE}/robots.txt`, { headers: BOT })).text());
  const withTheOldRules = await draw(page, address, 'Allow: /\nDisallow: /api/\n');
  const unknown = await (await request.get(`${NEXT}/peluches/no-existe`, { headers: BOT })).text();
  report('normal day', {
    products: products.length, crawled, store, listed, browser, withTheOldRules, log: linesOfTheSite(),
    unknownIsHidden: /<meta name="robots" content="noindex/.test(unknown),
  });

  expect(products).toHaveLength(65);
  expect(crawled).toMatchObject({ ok: 65, named: 65, hidden: 0, own: 65 });
  expect(store).toMatchObject({ visits: 0, refused: 0 });
  expect(store.list).toBeLessThanOrEqual(3);
  expect(listed).toBe(65);
  expect(browser).toMatchObject({
    heading: products[0].title,
    title: `${products[0].title} — Peluche artesanal personalizable · MIMITTOS`,
    robots: 'index, follow',
    canonical: `${SITE}/peluches/${products[0].slug}`,
  });
  expect(browser.photo).toMatch(/^https:\/\/mimittos\.com\/media\//);
  expect(unknown).toContain('<meta name="robots" content="noindex');
});

test('a bad day', async ({ request }) => {
  const products = await productsOf(request);
  const day: Record<string, unknown> = {};
  for (const trouble of ['busy', 'down', 'slow']) {
    writeFileSync(`${DIR}/${trouble}`, '');
    day[trouble] = await crawl(request, products);
    rmSync(`${DIR}/${trouble}`);
  }
  day.log = linesOfTheSite();
  // Long enough for the front to forget the requests of the bad moments.
  await new Promise((resolve) => setTimeout(resolve, 5_000));
  day.recovered = await crawl(request, products);
  writeFileSync(`${DIR}/down`, '');
  day.saved = await crawl(request, products);
  day.siteMap = (await (await request.get(`${NEXT}/sitemap.xml`)).text()).split(`${SITE}/peluches/`).length - 1;
  rmSync(`${DIR}/down`);
  report('bad day', day);

  expect(day).toMatchObject({
    busy: { ok: 65, hidden: 0, own: 65 },
    down: { ok: 65, hidden: 0, own: 65 },
    slow: { ok: 65, hidden: 0, own: 65 },
    log: { kinds: [expect.stringContaining('status 429'), expect.stringContaining('status 503'), expect.stringContaining('timeout')] },
    recovered: { ok: 65, named: 65, hidden: 0, own: 65 },
    saved: { ok: 65, named: 65, hidden: 0, own: 65 },
    siteMap: 65,
  });
});
