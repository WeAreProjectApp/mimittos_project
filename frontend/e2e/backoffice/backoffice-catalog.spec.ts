import { test, expect } from '../test-with-coverage';
import type { Page, Route } from '@playwright/test';
import { waitForPageLoad } from '../fixtures';
import {
  BACKOFFICE_PELUCH_LIST,
  BACKOFFICE_PELUCH_CREATE,
  BACKOFFICE_PELUCH_EDIT,
} from '../helpers/flow-tags';

const mockCategories = [
  { id: 1, name: 'Clásicos', slug: 'clasicos', description: '', display_order: 1, is_active: true },
  { id: 2, name: 'Especiales', slug: 'especiales', description: '', display_order: 2, is_active: true },
];

const mockPeluches = [
  { id: 1, slug: 'osito-clasico', title: 'Osito Clásico', min_price: 120000, discounted_min_price: 120000, discount_pct: 0, category_name: 'Clásicos', category_slug: 'clasicos', is_active: true, is_featured: false, badge: 'none' },
  { id: 2, slug: 'conejita-suave', title: 'Conejita Suave', min_price: 150000, discounted_min_price: 150000, discount_pct: 0, category_name: 'Especiales', category_slug: 'especiales', is_active: true, is_featured: false, badge: 'bestseller' },
];

const mockPeluchDetail = {
  id: 1,
  slug: 'osito-clasico',
  title: 'Osito Clásico',
  title_en: 'Classic Bear',
  category: mockCategories[0],
  category_name: 'Clásicos',
  lead_description: 'Un clásico hecho a mano',
  description: [],
  is_active: true,
  is_featured: false,
  badge: 'none',
  discount_pct: 0,
  display_order: 100,
  has_huella: false,
  has_corazon: false,
  has_audio: false,
  huella_extra_cost: 0,
  corazon_extra_cost: 0,
  audio_extra_cost: 0,
  size_prices: [],
  available_colors: [],
  specifications: {},
  care_instructions: [],
};

const mockAdmin = {
  id: 1, email: 'admin@mimittos.co', first_name: 'Admin', last_name: 'User',
  role: 'admin', is_staff: true, is_active: true,
};

async function setupStaffAuth(page: Page) {
  await page.route('**/api/validate_token/**', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ valid: true, user: mockAdmin }) })
  );
  await page.route('**/api/token/refresh/**', (route: Route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ access: 'fake-admin-access' }) })
  );
  await page.context().addCookies([
    { name: 'access_token', value: 'fake-admin-access', domain: 'localhost', path: '/' },
    { name: 'refresh_token', value: 'fake-admin-refresh', domain: 'localhost', path: '/' },
  ]);
}

/** Open the form of a new peluch as staff, with two categories and no colours or sizes yet. */
async function openCreateForm(page: Page) {
  await setupStaffAuth(page);
  const presets: [string, unknown[]][] = [['categories', mockCategories], ['colors', []], ['sizes', []]];
  for (const [name, items] of presets) {
    await page.route(`**/api/${name}/**`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(items) })
    );
  }
  await page.goto('/backoffice/peluches/nuevo');
  await waitForPageLoad(page);
}

test.describe('Backoffice — Catalog Management', () => {
  test('should display peluches list in backoffice',
    { tag: [...BACKOFFICE_PELUCH_LIST, '@outcome:display'] },
    async ({ page }) => {
      await setupStaffAuth(page);

      await page.route('**/api/peluches/**', (route) => {
        if (route.request().method() === 'GET') {
          route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockPeluches) });
        } else {
          route.continue();
        }
      });
      await page.route('**/api/categories/**', (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockCategories) })
      );

      await page.goto('/backoffice/peluches');
      await waitForPageLoad(page);

      // quality: allow-no-interaction (admin table display-class flow: an authenticated admin reaches the peluches list, not the sign-in redirect)
      await expect(page.getByText('Osito Clásico')).toBeVisible();
    }
  );

  // Bug caught: the shop fills the form, and the new peluch never reaches the catalog.
  test('should create a peluch and show it in the list',
    { tag: [...BACKOFFICE_PELUCH_CREATE, '@outcome:success'] },
    async ({ page }) => {
      const peluches = [...mockPeluches];
      await page.route('**/api/peluches/**', (route) => {
        if (route.request().method() !== 'POST') {
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(peluches) });
        }
        const { title, slug, category } = route.request().postDataJSON() as { title: string; slug: string; category: number };
        const { name, slug: categorySlug } = mockCategories.find(({ id }) => id === category)!;
        peluches.push({ ...mockPeluches[0], id: 3, title, slug, category_name: name, category_slug: categorySlug });
        return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ ...mockPeluchDetail, title, slug }) });
      });
      await openCreateForm(page);

      await page.getByPlaceholder('Osito Suave Premium').fill('Luna la Jirafa');
      await page.getByRole('combobox').filter({ hasText: 'Especiales' }).selectOption({ label: 'Especiales' });
      await page.getByRole('button', { name: 'Crear peluche' }).click();

      await expect(page).toHaveURL(/\/backoffice\/peluches$/);
      const row = page.getByRole('row').filter({ hasText: 'Luna la Jirafa' });
      await expect(row).toContainText('Especiales');
    }
  );

  // Bug caught: a peluch with a name that is taken is refused with a line of code in English.
  test('should ask for another slug when a peluch already has it',
    { tag: [...BACKOFFICE_PELUCH_CREATE, '@outcome:error'] },
    async ({ page }) => {
      await page.route('**/api/peluches/**', (route) =>
        route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({ slug: ['peluch with this slug already exists.'] }),
        })
      );
      await openCreateForm(page);

      await page.getByPlaceholder('Osito Suave Premium').fill('Osito Clásico');
      await page.getByRole('combobox').filter({ hasText: 'Clásicos' }).selectOption({ label: 'Clásicos' });
      await page.getByRole('button', { name: 'Crear peluche' }).click();

      await expect(page.getByText('Ya hay otro peluche con ese slug.')).toBeVisible();
      await expect(page.getByPlaceholder('Osito Suave Premium')).toHaveValue('Osito Clásico');
    }
  );

  test('should render peluch edit form with existing data in backoffice',
    { tag: [...BACKOFFICE_PELUCH_EDIT] },
    async ({ page }) => {
      await setupStaffAuth(page);

      await page.route('**/api/peluches/osito-clasico/**', (route) => {
        if (route.request().method() === 'GET') {
          route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockPeluchDetail) });
        } else if (route.request().method() === 'PATCH') {
          route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockPeluchDetail) });
        } else {
          route.continue();
        }
      });
      await page.route('**/api/categories/**', (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockCategories) })
      );
      await page.route('**/api/colors/**', (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) })
      );
      await page.route('**/api/sizes/**', (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) })
      );
      await page.route('**/api/peluches/osito-clasico/color-image/**', (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) })
      );

      await page.goto('/backoffice/peluches/osito-clasico');
      await waitForPageLoad(page);

      // quality: allow-no-interaction (edit-form display-class flow: an authenticated admin reaches the edit form, not the sign-in redirect)
      await expect(page.getByPlaceholder('Osito Suave Premium')).toHaveValue('Osito Clásico');
    }
  );
});
