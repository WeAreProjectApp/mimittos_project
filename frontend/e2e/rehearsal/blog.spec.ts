import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test, expect, type APIRequestContext } from '@playwright/test';

const SITE = 'https://mimittos.com';
const NEXT = 'http://localhost:3001';
const ALONE = 'http://localhost:3002';
const STORE = 'http://127.0.0.1:8000';
const FIXED = ['/', '/catalog', '/about', '/contact', '/terms'];
const WITH_BLOG = ['/', '/catalog', '/about', '/contact', '/blogs', '/terms'];
const FIRST_ENTRY = [
  'from base_feature_app.models import Blog',
  'from django_attachments.models import Library',
  "Blog.objects.create(title='First entry', description='Something to read', category='News', image=Library.objects.create(title='First entry'))",
].join('; ');

const report = (name: string, data: unknown) => console.log(`REHEARSAL ${name}: ${JSON.stringify(data)}`);
const official = (html: string) => /<link rel="canonical" href="([^"]*)"/.exec(html)?.[1];
const titled = (html: string) => /<title>([^<]*)<\/title>/.exec(html)?.[1];

/** How many times the store was asked for the entries of the blog. */
const asked = () => readFileSync('/tmp/rehearsal/store.log', 'utf8').split('\n').filter((line) => line.includes('GET /api/blogs')).length;

/** What a visitor gets at an address, before going anywhere else. */
async function arrive(request: APIRequestContext, address: string) {
  const response = await request.get(address, { maxRedirects: 0 });
  return `${response.status()} ${response.headers().location ?? '-'}`;
}

async function siteMap(request: APIRequestContext, site: string) {
  const text = await (await request.get(`${site}/sitemap.xml`)).text();
  const listed = [...text.matchAll(/<loc>([^<]*)<\/loc>/g)].map(([, address]) => address.replace(SITE, ''));
  const products = listed.filter((path) => path.startsWith('/peluches/'));
  return { pages: listed.filter((path) => !products.includes(path)), products: products.length };
}

test('a blog with no entries', async ({ request, page }) => {
  const products = (await (await request.get(`${STORE}/api/peluches/`)).json()).length;
  const before = asked();
  const visits: Record<string, string[]> = {};
  for (const path of ['/blogs', '/blogs/1', '/blogs/no-existe']) {
    visits[path] = [await arrive(request, NEXT + path), await arrive(request, NEXT + path)];
  }
  const map = await siteMap(request, NEXT);
  const requests = asked() - before;
  await page.goto(`${NEXT}/blogs`);
  const browser = { address: new URL(page.url()).pathname, title: await page.title() };
  const terms = await (await request.get(`${NEXT}/terms`)).text();
  // This other site cannot reach its store.
  const alone = { blogs: await arrive(request, `${ALONE}/blogs`), map: await siteMap(request, ALONE) };
  report('no entries', { products, visits, map, requests, browser, terms: { official: official(terms), titled: titled(terms) }, alone });

  for (const answers of Object.values(visits)) expect(answers).toEqual(['307 /catalog', '307 /catalog']);
  expect(map).toEqual({ pages: FIXED, products });
  expect(requests).toBe(1);
  expect(browser.address).toBe('/catalog');
  expect(official(terms)).toBe(`${SITE}/terms`);
  expect(alone).toEqual({ blogs: '200 -', map: { pages: WITH_BLOG, products: 0 } });
});

test('the first entry opens it', async ({ request, page }) => {
  test.setTimeout(1_000_000);
  const hidden = { blogs: await arrive(request, `${NEXT}/blogs`), map: await siteMap(request, NEXT) };
  const saved = Date.now();
  execFileSync('venv/bin/python', ['manage.py', 'shell', '-c', FIRST_ENTRY], { cwd: '../backend' });
  let seconds = 0;
  while (!seconds && Date.now() - saved < 840_000) {
    await new Promise((resolve) => setTimeout(resolve, 15_000));
    if ((await arrive(request, `${NEXT}/blogs`)).startsWith('200')) seconds = Math.round((Date.now() - saved) / 1000);
  }
  const [entry] = await (await request.get(`${STORE}/api/blogs/`)).json();
  const map = await siteMap(request, NEXT);
  const list = await (await request.get(`${NEXT}/blogs`)).text();
  const own = await (await request.get(`${NEXT}/blogs/${entry.id}`)).text();
  await page.goto(`${NEXT}/blogs`);
  const card = await page.locator(`a[href="/blogs/${entry.id}"]`).first()
    .waitFor({ state: 'visible', timeout: 15_000 }).then(() => true, () => false);
  report('first entry', { hidden, seconds, map, list: { official: official(list), titled: titled(list) }, own: official(own), card });

  expect(hidden.blogs).toBe('307 /catalog');
  expect(hidden.map.pages).toEqual(FIXED);
  expect(seconds).toBeGreaterThan(540);
  expect(map.pages).toEqual(WITH_BLOG);
  expect(official(list)).toBe(`${SITE}/blogs`);
  expect(official(own)).toBe(`${SITE}/blogs/${entry.id}`);
  expect(card).toBe(true);
});
