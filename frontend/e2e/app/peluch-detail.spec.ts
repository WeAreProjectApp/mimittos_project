import { test, expect } from '../test-with-coverage';
import type { Page } from '@playwright/test';
import type { PeluchDetail } from '../../lib/types';
import {
  PELUCH_DETAIL_SIZE_COLOR,
  PELUCH_DETAIL_HUELLA,
  PELUCH_DETAIL_CORAZON,
  PELUCH_DETAIL_AUDIO,
} from '../helpers/flow-tags';

// Offers a priced huella and a priced corazón, so both inputs render on the detail page.
const PERSONALIZED_PELUCH: PeluchDetail = {
  id: 41, title: 'Osito personalizable', slug: 'osito-personalizable', category_name: 'Osos', category_slug: 'osos',
  lead_description: '', badge: 'none', is_active: true, is_featured: false, discount_pct: 0, display_order: 1,
  min_price: 80000, discounted_min_price: 80000, gallery_urls: [], average_rating: 0, review_count: 0,
  has_huella: true, has_corazon: true, has_audio: false, description: [], specifications: {}, care_instructions: [],
  category: { id: 1, name: 'Osos', slug: 'osos', description: '', display_order: 1, is_active: true, is_featured: false, image_url: null },
  available_colors: [{ id: 31, name: 'Coral', slug: 'coral', hex_code: '#d4848a', sort_order: 1, preview_url: null, image_count: 0, images: [] }],
  size_prices: [{ id: 1, size: { id: 21, label: 'Mediano', slug: 'mediano', cm: '30 cm', sort_order: 1 }, price: 80000,
    is_available: true, deposit_percentage: 50, full_payment_discount_pct: 0, free_shipping: true, shipping_cost: 0 }],
  view_count: 0, huella_extra_cost: 15000, corazon_extra_cost: 12000, audio_extra_cost: 0, created_at: '', updated_at: '',
};

const WITH_AUDIO: Partial<PeluchDetail> = { has_audio: true, audio_extra_cost: 18000 };
const AUDIO_FILE = { name: 'mensaje.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('audio') };

type OrderPayload = { items: Array<Record<string, unknown>> };

async function openPersonalizedPeluch(page: Page, changes: Partial<PeluchDetail> = {}) {
  const peluch = { ...PERSONALIZED_PELUCH, ...changes };
  await page.route('**/api/categories/', (route) => route.fulfill({ json: [peluch.category] }));
  await page.route('**/api/sizes/', (route) => route.fulfill({ json: peluch.size_prices.map((option) => option.size) }));
  await page.route(/\/api\/peluches\/(?:\?.*)?$/, (route) => route.fulfill({ json: [peluch] }));
  await page.route('**/api/peluches/osito-personalizable/', (route) => route.fulfill({ json: peluch }));
  await page.route('**/api/peluches/osito-personalizable/reviews/', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/orders/', (route) => route.fulfill({ status: 201, json: {
    order_number: 'MMT-PERSONALIZADO', total_amount: 95000, deposit_amount: 47500, balance_amount: 47500,
    shipping_amount: 0, discount_amount: 0, payment_mode: 'deposit', amount_paid_now: 47500, is_guest: true,
  } }));
  await page.goto('/catalog');
  await page.getByRole('link', { name: new RegExp(PERSONALIZED_PELUCH.title) }).click();
}

// Adds the configured peluch, completes checkout and returns the order request body.
async function submitOrderFromDetail(page: Page): Promise<OrderPayload> {
  await page.getByRole('button', { name: /^Agregar/ }).click();
  await page.getByRole('link', { name: 'Carrito', exact: true }).click();
  return submitOrderFromCart(page);
}

async function submitOrderFromCart(page: Page): Promise<OrderPayload> {
  await page.getByRole('link', { name: 'Continuar al checkout', exact: true }).click();
  await page.getByLabel('Nombre completo', { exact: true }).fill('Ana López');
  await page.getByLabel('Correo electrónico', { exact: true }).fill('ana@example.com');
  await page.getByLabel('Celular', { exact: true }).fill('3001234567');
  await page.getByLabel('Dirección completa', { exact: true }).fill('Calle 50 # 40-20');
  await page.getByRole('checkbox').check();
  const orderRequest = page.waitForRequest(
    (request) => request.url().endsWith('/api/orders/') && request.method() === 'POST',
  );
  await page.getByRole('button', { name: /^Ir a pagar/ }).click();
  return (await orderRequest).postDataJSON() as OrderPayload;
}

test.describe('Peluch Detail — Personalization', () => {
  test('shows the price and the names of the chosen size and color',
    { tag: [...PELUCH_DETAIL_SIZE_COLOR, '@outcome:display'] },
    async ({ page }) => {
      // Fails if another size keeps the price of the first one, or if the page names a color that was not chosen.
      const [medium] = PERSONALIZED_PELUCH.size_prices;
      const [coral] = PERSONALIZED_PELUCH.available_colors;
      const large = { ...medium, id: 2, size: { id: 22, label: 'Grande', slug: 'grande', cm: '45 cm', sort_order: 2 }, price: 120000 };
      const lilac = { ...coral, id: 32, name: 'Lila', slug: 'lila', hex_code: '#c8a2c8', sort_order: 2 };
      await openPersonalizedPeluch(page, { size_prices: [medium, large], available_colors: [coral, lilac] });
      await expect(page.getByRole('button', { name: 'Agregar · $80.000', exact: true })).toBeVisible();

      await page.getByText('Grande', { exact: true }).click();
      await page.getByText('Lila', { exact: true }).click();

      await expect(page.getByText('Grande · 45 cm', { exact: true })).toBeVisible();
      await expect(page.getByText('Color del peluche', { exact: true }).locator('..')).toHaveText('Color del pelucheLila');
      await expect(page.getByRole('button', { name: 'Agregar · $120.000', exact: true })).toBeVisible();
    }
  );

  test('shows what the huella name adds to the price',
    { tag: [...PELUCH_DETAIL_HUELLA, '@outcome:display'] },
    async ({ page }) => {
      // Fails if the page hides what the name adds to the price.
      await openPersonalizedPeluch(page);
      await page.getByPlaceholder('Escribe el nombre aquí...').fill('Luna');

      await expect(page.getByTestId('personalization-breakdown')).toContainText('Huella');
      await expect(page.getByTestId('personalization-breakdown')).toContainText('+$15.000');
      await expect(page.getByRole('button', { name: 'Agregar · $95.000', exact: true })).toBeVisible();
    }
  );

  test('shows what the corazón phrase adds to the price and its length',
    { tag: [...PELUCH_DETAIL_CORAZON, '@outcome:display'] },
    async ({ page }) => {
      // Fails if the page hides what the phrase adds to the price or how much of it is used.
      await openPersonalizedPeluch(page);
      await page.getByPlaceholder('Una frase especial (máx. 50 caracteres)').fill('Te quiero mucho');

      await expect(page.getByText('15/50', { exact: true })).toBeVisible();
      await expect(page.getByTestId('personalization-breakdown')).toContainText('Corazón personalizado');
      await expect(page.getByTestId('personalization-breakdown')).toContainText('+$12.000');
      await expect(page.getByRole('button', { name: 'Agregar · $92.000', exact: true })).toBeVisible();
    }
  );

  test('sends the typed huella name with the order',
    { tag: [...PELUCH_DETAIL_HUELLA, '@outcome:success'] },
    async ({ page }) => {
      // Fails if the name typed for the huella never reaches the order the workshop receives.
      await openPersonalizedPeluch(page);
      await page.getByPlaceholder('Escribe el nombre aquí...').fill('Luna');

      const payload = await submitOrderFromDetail(page);

      expect(payload.items[0]).toEqual(expect.objectContaining({ huella_type: 'name', huella_text: 'Luna' }));
    }
  );

  test('sends the typed corazón phrase with the order',
    { tag: [...PELUCH_DETAIL_CORAZON, '@outcome:success'] },
    async ({ page }) => {
      // Fails if the corazón phrase typed by the customer never reaches the order the workshop receives.
      await openPersonalizedPeluch(page);
      await page.getByPlaceholder('Una frase especial (máx. 50 caracteres)').fill('Te quiero mucho');

      const payload = await submitOrderFromDetail(page);

      expect(payload.items[0]).toEqual(expect.objectContaining({ corazon_phrase: 'Te quiero mucho' }));
    }
  );

  test('shows the uploaded audio and sends it with the order',
    { tag: [...PELUCH_DETAIL_AUDIO, '@outcome:display', '@outcome:success'] },
    async ({ page }) => {
      // Fails if the page does not say which audio it took, or if that audio never reaches the order.
      await openPersonalizedPeluch(page, WITH_AUDIO);
      await page.route('**/api/media/upload/', (route) => route.fulfill({ status: 201, json: {
        media_id: 71, media_token: 'audio-token', file_url: '/media/mensaje.mp3', duration_sec: 12, file_size_kb: 190,
      } }));

      await page.getByTestId('audio-upload-input').setInputFiles(AUDIO_FILE);

      await expect(page.getByTestId('audio-uploaded')).toContainText('mensaje.mp3 · 12.0s · 190 KB');
      await expect(page.getByRole('button', { name: 'Agregar · $98.000', exact: true })).toBeVisible();
      const payload = await submitOrderFromDetail(page);

      expect(payload.items[0]).toEqual(expect.objectContaining({ has_audio: true, audio_media_id: 71, audio_media_token: 'audio-token' }));
    }
  );

  test('says why the store rejected the audio',
    { tag: [...PELUCH_DETAIL_AUDIO, '@outcome:error'] },
    async ({ page }) => {
      // Fails if a rejected audio looks uploaded, is charged, or hides its reason.
      await openPersonalizedPeluch(page, WITH_AUDIO);
      await page.route('**/api/media/upload/', (route) => route.fulfill({ status: 400, json: { detail: 'Formato de audio no permitido.' } }));

      await page.getByTestId('audio-upload-input').setInputFiles(AUDIO_FILE);

      await expect(page.getByRole('alert').filter({ hasText: 'Formato de audio no permitido.' })).toBeVisible();
      await expect(page.getByTestId('audio-uploaded')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Agregar · $80.000', exact: true })).toBeVisible();
    }
  );

  test('lets the visitor upload the audio again after a failure',
    { tag: [...PELUCH_DETAIL_AUDIO, '@outcome:failure'] },
    async ({ page }) => {
      // Fails if a failed upload leaves the visitor without a message or without a way to try again.
      await openPersonalizedPeluch(page, WITH_AUDIO);
      let uploads = 0;
      await page.route('**/api/media/upload/', (route) => {
        uploads += 1;
        if (uploads === 1) return route.fulfill({ status: 503, json: {} });
        return route.fulfill({ status: 201, json: {
          media_id: 72, media_token: 'retry-token', file_url: '/media/mensaje.mp3', duration_sec: 12, file_size_kb: 190,
        } });
      });

      await page.getByTestId('audio-upload-input').setInputFiles(AUDIO_FILE);
      await expect(page.getByRole('alert').filter({ hasText: 'No se pudo subir el audio. Intenta de nuevo.' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Subir audio (máx. 30s)', exact: true })).toBeEnabled();
      await page.getByTestId('audio-upload-input').setInputFiles({ ...AUDIO_FILE, name: 'otra-vez.mp3' });

      await expect(page.getByTestId('audio-uploaded')).toContainText('otra-vez.mp3 · 12.0s · 190 KB');
      expect(uploads).toBe(2);
    }
  );
});


// Catches the second same-SKU name or phrase being silently replaced by the first at order submission.
test('sends both named sibling configurations to the order', {
  tag: [...PELUCH_DETAIL_HUELLA, ...PELUCH_DETAIL_CORAZON, '@flow:cart-add', '@outcome:success'],
}, async ({ page }) => {
  await openPersonalizedPeluch(page)
  await page.getByPlaceholder('Escribe el nombre aquí...').fill('Luna')
  await page.getByPlaceholder('Una frase especial (máx. 50 caracteres)').fill('Para Luna')
  await page.getByRole('button', { name: /^Agregar/ }).click()
  await expect(page.getByText('¡Agregado al carrito!')).toHaveText('¡Agregado al carrito!')
  await page.getByPlaceholder('Escribe el nombre aquí...').fill('Sol')
  await page.getByPlaceholder('Una frase especial (máx. 50 caracteres)').fill('Para Sol')
  await page.getByRole('button', { name: /^Agregar/ }).click()
  await page.getByRole('link', { name: 'Carrito', exact: true }).click()
  await expect(page.getByTestId('cart-item-41-21-31')).toHaveCount(2)
  await expect(page.getByRole('group', { name: 'Osito personalizable Nombre: Luna · Corazón: Para Luna', exact: true })).toContainText('Nombre: Luna')
  await expect(page.getByRole('group', { name: 'Osito personalizable Nombre: Sol · Corazón: Para Sol', exact: true })).toContainText('Nombre: Sol')
  const payload = await submitOrderFromCart(page)

  expect(payload.items).toEqual([
    { peluch_id: 41, size_id: 21, color_id: 31, quantity: 1, has_huella: true, huella_type: 'name', huella_text: 'Luna', huella_media_id: null, huella_media_token: null, has_corazon: true, corazon_phrase: 'Para Luna', has_audio: false, audio_media_id: null, audio_media_token: null },
    { peluch_id: 41, size_id: 21, color_id: 31, quantity: 1, has_huella: true, huella_type: 'name', huella_text: 'Sol', huella_media_id: null, huella_media_token: null, has_corazon: true, corazon_phrase: 'Para Sol', has_audio: false, audio_media_id: null, audio_media_token: null },
  ])
  await expect(page).toHaveURL(/\/payment\?order=MMT-PERSONALIZADO&amount=47500&guest=1$/)
})
