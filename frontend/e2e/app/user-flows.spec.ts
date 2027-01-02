import type { Page } from '@playwright/test';
import { test, expect } from '../test-with-coverage';
import { waitForPageLoad } from '../fixtures';
import { HOME_TO_CATALOG, CATALOG_BROWSE } from '../helpers/flow-tags';

/** Open the peluch in that place of the catalog, check that it is the one on its card, and return its address */
async function openFromCatalog(page: Page, place: number): Promise<string> {
  // quality: allow-fragile-selector (peluch list links uniquely scoped by href pattern)
  const card = page.locator('a[href^="/peluches/"]').nth(place);
  const address = (await card.getAttribute('href'))!;
  const offer = await card.textContent();
  await card.click();
  await expect(page).toHaveURL(address);
  const title = await page.getByRole('heading', { level: 1 }).textContent();
  expect(offer).toContain(title);
  return address;
}

test.describe('User Flows', () => {
  test('should navigate from home to product detail', { tag: [...HOME_TO_CATALOG, '@outcome:success'] }, async ({ page }) => {
    // Fails if the home page stops leading to the catalog, or if a card opens another peluch.
    await page.goto('/');
    await page.getByRole('link', { name: 'Explorar catálogo', exact: true }).click();
    await expect(page).toHaveURL('/catalog');

    await openFromCatalog(page, 0);

    await expect(page.getByRole('button', { name: /^Agregar/ })).toBeVisible();
  });

  test('should browse multiple peluches in catalog', { tag: [...CATALOG_BROWSE, '@outcome:display'] }, async ({ page }) => {
    // Fails if two cards of the catalog lead to the same peluch, or one of them to a peluch that is not its own.
    await page.goto('/catalog');
    const first = await openFromCatalog(page, 0);
    await page.goto('/catalog');
    const second = await openFromCatalog(page, 1);
    await page.goto('/catalog');
    const third = await openFromCatalog(page, 2);

    expect(new Set([first, second, third]).size).toBe(3);
  });

  test('should use browser back button correctly', { tag: [...HOME_TO_CATALOG, '@outcome:success'] }, async ({ page }) => {
    await page.goto('/');
    await waitForPageLoad(page);

    await page.goto('/catalog');
    await waitForPageLoad(page);

    // quality: allow-fragile-selector (peluch list links uniquely scoped by href pattern)
    const peluchCards = page.locator('a[href^="/peluches/"]');
    await expect(peluchCards.first()).toBeVisible();

    // quality: allow-fragile-selector (peluch list links uniquely scoped by href pattern)
    await peluchCards.first().click();
    await expect(page).toHaveURL(/\/peluches\/[^/?]+/);
    await waitForPageLoad(page);

    await page.goBack();
    await waitForPageLoad(page);
    await expect(page).toHaveURL(/\/catalog(?:\?.*)?$/);

    await page.goBack();
    await waitForPageLoad(page);
    await expect(page).toHaveURL('/');
  });

});
