import { test, expect } from '../test-with-coverage';
import { addToCart, waitForPageLoad, testCheckoutData } from '../fixtures';
import { CHECKOUT_FORM_DISPLAY, CHECKOUT_FORM_VALIDATION, CHECKOUT_FORM_FILL, CHECKOUT_WOMPI_REDIRECT } from '../helpers/flow-tags';

test.describe('Checkout Flow', () => {
  // quality: disable test_too_long (rejection → cart correction → successful retry is the user journey)
  test('recovers from a rejected cart quantity',
    { tag: [...CHECKOUT_FORM_VALIDATION, '@outcome:error'] }, async ({ page }) => {
      // Catches a quantity rejection becoming a generic error with no actionable cart link.
      const common = {
        size_id: 2, size_label: 'Mediano', color_id: 1, color_name: 'Rosa', color_hex: '#D4848A',
        unit_price: 80000, personalization_cost: 0, gallery_urls: [],
        has_huella: false, huella_type: '', huella_text: '', huella_media_id: null,
        has_corazon: false, corazon_phrase: '', has_audio: false, audio_media_id: null,
        deposit_percentage: 50, full_payment_discount_pct: 0, free_shipping: true, shipping_cost: 0,
      }
      const originalItems = [
        { ...common, peluch_id: 1, peluch_slug: 'osito-coral', title: 'Osito Coral', quantity: 2 },
        { ...common, peluch_id: 2, peluch_slug: 'conejo-lila', title: 'Conejo Lila', quantity: 10 },
      ]
      const quantityMessage = 'Puedes pedir hasta 10 unidades de este peluche.'
      const responses = [
        { status: 400, json: { items: { 1: { quantity: [quantityMessage] } } } },
        { status: 201, json: {
          order_number: 'MMT-QUANTITY', total_amount: 960000, deposit_amount: 480000,
          balance_amount: 480000, shipping_amount: 0, discount_amount: 0,
          payment_mode: 'deposit', amount_paid_now: 480000, is_guest: true,
        } },
      ]
      const attempts: Array<{ items: Array<{ peluch_id: number; quantity: number }> }> = []
      await page.route('**/api/orders/', async (route) => {
        attempts.push(route.request().postDataJSON())
        await route.fulfill(responses.shift()!)
      })
      await page.goto('/cart')
      await page.evaluate((items) => {
        localStorage.setItem('cart', JSON.stringify({ state: { items }, version: 0 }))
      }, originalItems)
      await page.reload()
      const hydratedItems = await page.evaluate(() => JSON.parse(localStorage.getItem('cart')!).state.items)
      expect(hydratedItems).toEqual(originalItems.map(item => expect.objectContaining(item)))
      expect(hydratedItems[0].cart_line_id).toMatch(/^cl_[0-9a-f-]{36}$/)
      expect(hydratedItems[1].cart_line_id).not.toBe(hydratedItems[0].cart_line_id)
      const failedLine = page.getByTestId('cart-item-2-2-1')
      await failedLine.getByRole('button', { name: '+', exact: true }).click()
      await page.getByRole('link', { name: 'Continuar al checkout', exact: true }).click()
      await page.getByLabel('Nombre completo').fill('Ana López')
      await page.getByLabel('Correo electrónico').fill('ana@example.com')
      await page.getByLabel('Celular').fill('3001234567')
      await page.getByPlaceholder('Calle 50 # 40-20, Apto 301').fill('Calle 50 # 40-20')
      await page.getByRole('checkbox').check()
      await page.getByRole('button', { name: /Ir a pagar/ }).click()

      const recoveryLink = page.getByRole('link', { name: 'Revisar Conejo Lila en el carrito' })
      await expect(recoveryLink).toHaveAttribute('href', '/cart')
      await expect(recoveryLink.locator('..')).toContainText(quantityMessage)
      await expect(page.getByRole('link', { name: 'Revisar Osito Coral en el carrito' })).toHaveCount(0)
      await expect(page.getByRole('link', { name: /Volver a personalizar/ })).toHaveCount(0)
      await expect(page).toHaveURL(/\/checkout$/)
      expect(attempts[0].items).toEqual([
        expect.objectContaining({ peluch_id: 1, quantity: 2 }),
        expect.objectContaining({ peluch_id: 2, quantity: 11 }),
      ])
      const rejectedCart = await page.evaluate(() => JSON.parse(localStorage.getItem('cart')!).state.items)
      expect(rejectedCart).toEqual([hydratedItems[0], { ...hydratedItems[1], quantity: 11 }])

      await recoveryLink.click()
      await page.getByTestId('cart-item-2-2-1').getByRole('button', { name: '−', exact: true }).click()
      await page.getByRole('link', { name: 'Continuar al checkout', exact: true }).click()
      await page.getByLabel('Nombre completo').fill('Ana López')
      await page.getByLabel('Correo electrónico').fill('ana@example.com')
      await page.getByLabel('Celular').fill('3001234567')
      await page.getByPlaceholder('Calle 50 # 40-20, Apto 301').fill('Calle 50 # 40-20')
      await page.getByRole('checkbox').check()
      await page.getByRole('button', { name: /Ir a pagar/ }).click()

      await expect(page).toHaveURL(/\/payment\?order=MMT-QUANTITY&amount=480000&guest=1$/)
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('cart')!).state.items)).toEqual(hydratedItems)
      expect(attempts[1].items).toEqual([
        expect.objectContaining({ peluch_id: 1, quantity: 2 }),
        expect.objectContaining({ peluch_id: 2, quantity: 10 }),
      ])
    },
  )

  // quality: disable test_too_long (product → checkout → server amount verifies rounding parity)
  // Catches the 100 COP difference caused by Math.round at a nearest-even deposit tie.
  test('shows the same halfway deposit as the order charge',
    { tag: [...CHECKOUT_WOMPI_REDIRECT, '@outcome:success'] }, async ({ page }) => {
      const product = {
        id: 901, title: 'Rounding bear', slug: 'rounding-bear',
        category_name: 'Osos', category_slug: 'osos', category: { name: 'Osos', slug: 'osos' },
        lead_description: 'Test', badge: 'none', is_active: true, is_featured: false,
        discount_pct: 0, display_order: 0, min_price: 50100, discounted_min_price: 50100,
        available_colors: [{ id: 1, name: 'Rosa', slug: 'rosa', hex_code: '#FF69B4', sort_order: 0, preview_url: null, image_count: 0, images: [] }],
        gallery_urls: [], average_rating: 0, review_count: 0,
        has_huella: false, has_corazon: false, has_audio: false,
        description: [], specifications: {}, care_instructions: [],
        size_prices: [{ id: 1, size: { id: 1, label: 'Mini', slug: 'mini', cm: '10cm', sort_order: 0 }, price: 50100, is_available: true, deposit_percentage: 50, full_payment_discount_pct: 0, free_shipping: true, shipping_cost: 0 }],
        view_count: 0, huella_extra_cost: 0, corazon_extra_cost: 0, audio_extra_cost: 0,
      }
      await page.route(/\/api\/peluches\/(?:\?.*)?$/, (route) => route.fulfill({ json: [product] }))
      await page.route('**/api/categories/', (route) => route.fulfill({ json: [] }))
      await page.route('**/api/sizes/', (route) => route.fulfill({ json: [product.size_prices[0].size] }))
      await page.route('**/api/peluches/rounding-bear/', (route) => route.fulfill({ json: product }))
      // Detail loads product and reviews together; both responses must exist.
      await page.route('**/api/peluches/rounding-bear/reviews/', (route) => route.fulfill({ json: [] }))
      await page.route('**/api/orders/', (route) => route.fulfill({ status: 201, json: {
        order_number: 'MMT-ROUNDING', total_amount: 50100, deposit_amount: 25000,
        balance_amount: 25100, shipping_amount: 0, discount_amount: 0,
        payment_mode: 'deposit', amount_paid_now: 25000, is_guest: true,
      } }))

      await page.goto('/catalog')
      await page.getByRole('link', { name: /Rounding bear/ }).click()
      await expect(page.getByText('Pagas $25.000 hoy vía Wompi', { exact: true })).toBeVisible()
      await page.getByRole('button', { name: 'Agregar · $50.100', exact: true }).click()
      await page.getByRole('link', { name: 'Carrito', exact: true }).click()
      await expect(page.getByRole('main').getByText('$25.000', { exact: true })).toBeVisible()
      await page.getByRole('link', { name: 'Continuar al checkout', exact: true }).click()
      await expect(page.getByText('Pagar anticipo', { exact: true }).locator('..')).toContainText('$25.000')
      await page.getByLabel('Nombre completo').fill('Ana López')
      await page.getByLabel('Correo electrónico').fill('ana@example.com')
      await page.getByLabel('Celular').fill('3001234567')
      await page.getByPlaceholder('Calle 50 # 40-20, Apto 301').fill('Calle 50 # 40-20')
      await page.getByRole('checkbox').check()
      await page.getByRole('button', { name: 'Ir a pagar · $25.000', exact: true }).click()

      await expect(page).toHaveURL(/\/payment\?order=MMT-ROUNDING&amount=25000&guest=1$/)
    },
  )

  test('should display the checkout form once the cart has an item', { tag: [...CHECKOUT_FORM_DISPLAY, '@outcome:display'] }, async ({ page }) => {
    // Add a seeded product to the cart so checkout renders its form (not the empty-cart message).
    await page.goto('/catalog');
    await waitForPageLoad(page);
    // quality: allow-fragile-selector (peluch list links uniquely scoped by href pattern)
    await page.locator('a[href^="/peluches/"]').first().click();
    await waitForPageLoad(page);
    await page.getByRole('button', { name: /Agregar/i }).first().click();
    await page.waitForLoadState('domcontentloaded');

    await page.goto('/checkout');
    await waitForPageLoad(page);

    await expect(page).toHaveURL(/.*checkout/);
    // quality: allow-fragile-selector (email input scoped by type attribute)
    await expect(page.locator('input[type="email"]').first()).toBeVisible();
  });

  test('should validate required fields', { tag: [...CHECKOUT_FORM_VALIDATION, '@outcome:display'] }, async ({ page }) => {
    // quality: allow-no-interaction (the empty cart is reached by clearing persisted storage, not by a user action; the empty-cart copy and the disabled submit are what this asserts)
    await page.goto('/checkout');
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await waitForPageLoad(page);

    await expect(page).toHaveURL(/.*checkout/);

    // Wait for hydration — empty cart message confirms zustand persist has settled
    await expect(page.getByText(/Tu carrito está vacío/)).toBeVisible();

    const submitBtn = page.locator('button[type="submit"]');
    await expect(submitBtn).toBeDisabled();
  });

  test('should accept valid checkout data', { tag: [...CHECKOUT_FORM_FILL, '@outcome:success'] }, async ({ page }) => {
    // Fails if a field loses what the customer types, or if complete data do not let the order go on.
    const title = await addToCart(page);
    await page.goto('/checkout');
    // The order appears once the page has read the saved cart: from then on the fields keep what is typed.
    await expect(page.getByText(title, { exact: true })).toBeVisible();

    await page.getByLabel('Nombre completo', { exact: true }).fill('Ana López');
    await page.getByLabel('Correo electrónico', { exact: true }).fill(testCheckoutData.email);
    await page.getByLabel('Celular', { exact: true }).fill('3001234567');
    await page.getByLabel('Departamento', { exact: true }).selectOption('Antioquia');
    await page.getByLabel('Ciudad', { exact: true }).selectOption('Medellín');
    await page.getByLabel('Código postal', { exact: true }).fill(testCheckoutData.postal_code);
    await page.getByLabel('Dirección completa', { exact: true }).fill(testCheckoutData.address);
    await page.getByRole('checkbox').check();

    await expect(page.getByLabel('Ciudad', { exact: true })).toHaveValue('Medellín');
    await expect(page.getByLabel('Dirección completa', { exact: true })).toHaveValue(testCheckoutData.address);
    await expect(page.getByRole('button', { name: /^Ir a pagar/ })).toBeEnabled();
  });

  // quality: disable test_too_long (full checkout journey: cart → form → API mock → payment step)
  test('should navigate to payment after creating an order',
    { tag: [...CHECKOUT_WOMPI_REDIRECT] },
    async ({ page }) => {
      // quality: disable too_many_assertions (multi-step flow: add-to-cart → fill form → submit → verify request and payment navigation)

      // 1. Add a product to cart via UI
      await page.goto('/catalog');
      await waitForPageLoad(page);
      // quality: allow-fragile-selector (peluch list links uniquely scoped by href pattern)
      const peluchCards = page.locator('a[href^="/peluches/"]');
      await expect(peluchCards.first()).toBeVisible();

      // quality: allow-fragile-selector (peluch list links uniquely scoped by href pattern)
      await peluchCards.first().click();
      await waitForPageLoad(page);
      const addBtn = page.getByRole('button', { name: /Agregar/i });
      await expect(addBtn).toBeVisible();
      await addBtn.click();
      await page.waitForLoadState('domcontentloaded');

      // 2. Mock the current order-create contract.
      await page.route('**/api/orders/', async (route) => {
        if (route.request().method() === 'POST') {
          await route.fulfill({
            status: 201,
            contentType: 'application/json',
            body: JSON.stringify({
              order_number: 'MIM-900',
              deposit_amount: 60000,
              balance_amount: 60000,
              shipping_amount: 0,
              discount_amount: 0,
              payment_mode: 'deposit',
              amount_paid_now: 60000,
              total_amount: 120000,
              is_guest: true,
            }),
          });
        } else {
          await route.continue();
        }
      });

      // 3. Fill checkout form
      await page.goto('/checkout');
      await waitForPageLoad(page);

      const customerName = 'Ana López';
      const customerPhone = '3001234567';
      const nameInput = page.getByText('Nombre completo', { exact: true }).locator('..').locator('input');
      const phoneInput = page.getByText('Celular', { exact: true }).locator('..').locator('input');
      await nameInput.fill(customerName);

      // quality: allow-fragile-selector (email input scoped by type attribute)
      const emailInput = page.locator('input[type="email"]').first();
      await emailInput.fill(testCheckoutData.email);
      await phoneInput.fill(customerPhone);

      const addressInput = page.getByPlaceholder('Calle 50 # 40-20, Apto 301');
      await addressInput.fill(testCheckoutData.address);
      const postalInput = page.getByPlaceholder('050001');
      await postalInput.fill(testCheckoutData.postal_code);
      await page.getByRole('checkbox').check();

      // 4. Submit and pin the request plus the real next step.
      const submitBtn = page.locator('button[type="submit"]');
      await expect(submitBtn).toBeEnabled();
      const orderRequestPromise = page.waitForRequest(
        (req) => req.url().includes('/api/orders/') && req.method() === 'POST'
      );
      await submitBtn.click();
      const orderRequest = await orderRequestPromise;
      const payload = orderRequest.postDataJSON();

      expect(payload).toEqual(expect.objectContaining({
        customer_name: customerName,
        customer_email: testCheckoutData.email,
        customer_phone: customerPhone,
        address: testCheckoutData.address,
        city: 'Bogotá',
        department: 'Cundinamarca',
        postal_code: testCheckoutData.postal_code,
        payment_mode: 'deposit',
      }));
      expect(payload.items).toHaveLength(1);
      expect(payload.items[0]).toEqual(expect.objectContaining({ quantity: 1 }));
      await expect(page).toHaveURL(/\/payment\?order=MIM-900&amount=60000&guest=1$/);
    }
  );
});
