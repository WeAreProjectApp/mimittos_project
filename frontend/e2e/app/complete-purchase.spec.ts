import { test, expect } from '../test-with-coverage';
import type { Page } from '@playwright/test';
import type { PeluchDetail } from '../../lib/types';
import { addToCart } from '../fixtures';
import { PURCHASE_COMPLETE_FLOW, PURCHASE_MULTIPLE_ITEMS, PURCHASE_DISABLED_EMPTY_CART, PURCHASE_LOADING_STATE, HOME_PRODUCT_CAROUSEL } from '../helpers/flow-tags';

// The only product of the store in the journeys that start at the home page.
const PRODUCT: PeluchDetail = {
  id: 11, title: 'Oso para compra completa', slug: 'oso-compra-completa', category_name: 'Osos', category_slug: 'osos',
  lead_description: '', badge: 'none', is_active: true, is_featured: true, discount_pct: 0, display_order: 1,
  min_price: 80000, discounted_min_price: 80000, gallery_urls: [], average_rating: 0, review_count: 0,
  has_huella: false, has_corazon: false, has_audio: false, description: [], specifications: {}, care_instructions: [],
  category: { id: 1, name: 'Osos', slug: 'osos', description: '', display_order: 1, is_active: true, is_featured: true, image_url: null },
  available_colors: [{ id: 31, name: 'Coral', slug: 'coral', hex_code: '#d4848a', sort_order: 1, preview_url: null, image_count: 0, images: [] }],
  size_prices: [{ id: 1, size: { id: 21, label: 'Mediano', slug: 'mediano', cm: '30 cm', sort_order: 1 }, price: 80000,
    is_available: true, deposit_percentage: 50, full_payment_discount_pct: 0, free_shipping: true, shipping_cost: 0 }],
  view_count: 0, huella_extra_cost: 0, corazon_extra_cost: 0, audio_extra_cost: 0, created_at: '', updated_at: '',
};

const API_RESPONSES: Record<string, unknown> = {
  '/api/categories/featured/': [PRODUCT.category], '/api/categories/': [PRODUCT.category],
  '/api/peluches/featured/': [PRODUCT], '/api/peluches/': [PRODUCT],
  '/api/sizes/': [PRODUCT.size_prices[0].size], '/api/reviews/home/': [],
  '/api/peluches/oso-compra-completa/': PRODUCT, '/api/peluches/oso-compra-completa/reviews/': [],
};

async function mockStore(page: Page) {
  await page.route('**/api/**', (route) => route.fulfill({ json: API_RESPONSES[new URL(route.request().url()).pathname] ?? {} }));
}

// quality: disable too_many_assertions (multi-step purchase flow requires asserting each navigation step)
// quality: disable test_too_long (complete purchase E2E covers full user journey and cannot be split without losing flow context)
test.describe('Complete Purchase Flow', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/cart');
    await page.evaluate(() => localStorage.clear());
  });

  test('should complete full purchase flow from home to checkout', { tag: [...PURCHASE_COMPLETE_FLOW, '@outcome:success'] }, async ({ page }) => {
    // Fails if navigation, add-to-cart or checkout loses the selected product.
    await mockStore(page);

    await page.goto('/');
    await page.getByRole('navigation').getByRole('link', { name: 'Catálogo', exact: true }).click();
    await page.getByRole('link', { name: new RegExp(PRODUCT.title) }).click();
    await page.getByRole('button', { name: 'Agregar · $80.000', exact: true }).click();
    await expect(page.getByText('¡Agregado al carrito!')).toBeVisible();
    await page.getByRole('link', { name: 'Carrito', exact: true }).click();
    await expect(page.getByTestId('cart-item-11-21-31')).toContainText(PRODUCT.title);
    await page.getByRole('link', { name: 'Continuar al checkout', exact: true }).click();
    await page.getByLabel('Nombre completo', { exact: true }).fill('Ana López');
    await page.getByLabel('Correo electrónico', { exact: true }).fill('ana@example.com');
    await page.getByLabel('Celular', { exact: true }).fill('3001234567');
    await page.getByLabel('Dirección completa', { exact: true }).fill('Calle 50 # 40-20');
    await page.getByRole('checkbox').check();

    await expect(page).toHaveURL(/\/checkout$/);
    await expect(page.getByRole('heading', { name: 'Tu pedido', exact: true }).locator('..')).toContainText(PRODUCT.title);
    await expect(page.getByRole('button', { name: 'Ir a pagar · $40.000', exact: true })).toBeEnabled();
  });

  test('should navigate through product carousel on home page', { tag: [...HOME_PRODUCT_CAROUSEL, '@outcome:success'] }, async ({ page }) => {
    // Fails if a product offered on the home page does not open its own page.
    await mockStore(page);
    await page.goto('/');

    // quality: allow-fragile-selector (the home page may offer the same product in more than one section)
    await page.getByRole('link', { name: new RegExp(PRODUCT.title) }).first().click();

    await expect(page).toHaveURL('/peluches/oso-compra-completa');
    await expect(page.getByRole('heading', { level: 1, name: PRODUCT.title, exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Agregar · $80.000', exact: true })).toBeVisible();
  });

  test('should handle multiple peluches in cart during checkout', { tag: [...PURCHASE_MULTIPLE_ITEMS, '@outcome:success'] }, async ({ page }) => {
    const firstTitle = await addToCart(page, 0);
    const secondTitle = await addToCart(page, 1);

    await page.goto('/checkout');

    // The order appears once the page has read the saved cart: from then on it answers to clicks.
    await expect(page.getByText(firstTitle, { exact: true })).toBeVisible();
    await expect(page.getByText(secondTitle, { exact: true })).toBeVisible();
    await expect(page.locator('text=Subtotal')).toBeVisible();

    await page.getByRole('checkbox').check();

    await expect(page.locator('button[type="submit"]')).toBeEnabled();
  });

  test('should disable checkout button when cart is empty', { tag: [...PURCHASE_DISABLED_EMPTY_CART, '@outcome:display'] }, async ({ page }) => {
    // Fails if an empty cart can be sent as an order once the terms are accepted.
    await page.goto('/checkout');

    // The message appears once the page has read the saved cart: from then on it answers to clicks.
    await expect(page.getByText('Tu carrito está vacío.')).toBeVisible();
    await page.getByRole('checkbox').check();

    await expect(page.getByRole('button', { name: 'Ir a pagar · $0', exact: true })).toBeDisabled();
  });

  test('recovers checkout after a rejected pending submission', { tag: [...PURCHASE_LOADING_STATE, '@outcome:display', '@outcome:failure'] }, async ({ page }) => {
    // Fails if a pending HTTP request does not lock submit or a rejection leaves checkout unusable.
    const product: PeluchDetail = {
      id: 11, title: 'Oso para checkout', slug: 'oso-checkout', category_name: 'Osos', category_slug: 'osos',
      lead_description: '', badge: 'none', is_active: true, is_featured: false, discount_pct: 0, display_order: 1,
      min_price: 80000, discounted_min_price: 80000, gallery_urls: [], average_rating: 0, review_count: 0,
      has_huella: false, has_corazon: false, has_audio: false, description: [], specifications: {}, care_instructions: [],
      category: { id: 1, name: 'Osos', slug: 'osos', description: '', display_order: 1, is_active: true, is_featured: false, image_url: null },
      available_colors: [{ id: 31, name: 'Coral', slug: 'coral', hex_code: '#d4848a', sort_order: 1, preview_url: null, image_count: 0, images: [] }],
      size_prices: [{ id: 1, size: { id: 21, label: 'Mediano', slug: 'mediano', cm: '30 cm', sort_order: 1 }, price: 80000,
        is_available: true, deposit_percentage: 50, full_payment_discount_pct: 0, free_shipping: true, shipping_cost: 0 }],
      view_count: 0, huella_extra_cost: 0, corazon_extra_cost: 0, audio_extra_cost: 0, created_at: '', updated_at: '',
    };
    await page.route('**/api/categories/', (route) => route.fulfill({ json: [product.category] }));
    await page.route('**/api/sizes/', (route) => route.fulfill({ json: [product.size_prices[0].size] }));
    await page.route(/\/api\/peluches\/(?:\?.*)?$/, (route) => route.fulfill({ json: [product] }));
    await page.route('**/api/peluches/oso-checkout/', (route) => route.fulfill({ json: product }));
    await page.route('**/api/peluches/oso-checkout/reviews/', (route) => route.fulfill({ json: [] }));
    await page.goto('/catalog');
    await page.getByRole('link', { name: new RegExp(product.title) }).click();
    await page.getByRole('button', { name: /^Agregar/ }).click();
    await expect(page.getByText('¡Agregado al carrito!')).toBeVisible();
    await page.goto('/checkout');
    await page.getByLabel('Nombre completo', { exact: true }).fill('Ana López');
    await page.getByLabel('Correo electrónico', { exact: true }).fill('ana@example.com');
    await page.getByLabel('Celular', { exact: true }).fill('3001234567');
    await page.getByLabel('Dirección completa', { exact: true }).fill('Calle 50 # 40-20');
    await page.getByRole('checkbox').check();

    let releaseResponse!: () => void;
    const heldResponse = new Promise<void>((resolve) => { releaseResponse = resolve; });
    let requests = 0;
    await page.route('**/api/orders/', async (route) => {
      requests += 1;
      await heldResponse;
      await route.fulfill({ status: 502, json: { detail: 'No pudimos procesar el pedido. Intenta de nuevo.' } });
    });
    const submitted = page.waitForRequest((request) => request.url().endsWith('/api/orders/') && request.method() === 'POST');
    await page.getByRole('button', { name: /^Ir a pagar/ }).click();
    await submitted;

    try {
      await expect(page.getByRole('button', { name: 'Procesando...', exact: true })).toBeDisabled();
      expect(requests).toBe(1);
    } finally {
      releaseResponse();
    }
    await expect(page.getByText('No pudimos procesar el pedido. Intenta de nuevo.', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Ir a pagar/ })).toBeEnabled();
    await expect(page.getByRole('heading', { name: 'Tu pedido', exact: true }).locator('..')).toContainText(product.title);
    const retried = page.waitForRequest((request) => request.url().endsWith('/api/orders/') && request.method() === 'POST');
    await page.getByRole('button', { name: /^Ir a pagar/ }).click();
    await retried;
    await expect(page.getByText('No pudimos procesar el pedido. Intenta de nuevo.', { exact: true })).toBeVisible();
    expect(requests).toBe(2);
  });
});
