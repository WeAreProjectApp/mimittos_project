import { test, expect } from '../test-with-coverage';
import { waitForPageLoad } from '../fixtures';
import {
  ORDER_CONFIRMED_DISPLAY,
  PAYMENT_CARD_SUBMIT,
  PAYMENT_NEQUI_SUBMIT,
  PAYMENT_PSE_SUBMIT,
  PAYMENT_PSE_LEGAL_ENTITY,
  PAYMENT_BANCOLOMBIA_SUBMIT,
  PAYMENT_PAGE_DISPLAY,
} from '../helpers/flow-tags';

const ORDER_NUMBER = 'PELUCH-9001-AAAA';

const paymentInfo = {
  order_number: ORDER_NUMBER,
  reference: 'REF-9001',
  amount_in_cents: 6400000,
  currency: 'COP',
  total_amount: 128000,
  deposit_amount: 64000,
  balance_amount: 64000,
  customer_name: 'Ana Garcia',
  customer_email: 'ana@test.com',
  customer_phone: '3001234567',
  status: 'pending',
};

const wompiAcceptance = {
  acceptance_token: 'acc-tok-123',
  acceptance_permalink: 'https://wompi.co/terms',
  personal_auth_token: 'auth-tok-456',
};
// What every charge has to carry: the two permissions, as the shop's server gave them to the page.
const bothPermissions = { acceptance_token: 'acc-tok-123', acceptance_personal_auth_token: 'auth-tok-456' };

const pseBanks = [
  { financial_institution_code: '1007', financial_institution_name: 'Bancolombia' },
  { financial_institution_code: '1051', financial_institution_name: 'Davivienda' },
];

async function mockBaselinePaymentRoutes(page: import('@playwright/test').Page) {
  await page.route('**/api/payment/info/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(paymentInfo) }),
  );
  await page.route('**/api/payment/acceptance/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(wompiAcceptance) }),
  );
  await page.route('**/api/payment/pse-banks/', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(pseBanks) }),
  );
}

test.describe('Payment method submissions', () => {
  // Bug caught: the buyer chooses how to pay, and nothing explains why the shop cannot charge.
  test(
    'should ask to come back later, without charging, when Wompi does not answer',
    { tag: [...PAYMENT_PAGE_DISPLAY, '@outcome:failure'] },
    async ({ page }) => {
      await mockBaselinePaymentRoutes(page);
      await page.route('**/api/payment/acceptance/**', (route) =>
        route.fulfill({
          status: 502,
          contentType: 'application/json',
          body: JSON.stringify({ detail: 'Wompi no responde en este momento. Intenta de nuevo en unos minutos.' }),
        }),
      );
      await page.route('**/sandbox.wompi.co/v1/merchants/**', (route) => route.abort());
      let charges = 0;
      await page.route('**/api/payment/process/', (route) => {
        charges += 1;
        return route.abort();
      });
      const notice = page.getByText(
        'Wompi no responde en este momento y todavía no se puede pagar. Tu pedido está guardado: espera unos minutos y recarga la página.',
      );

      await page.goto(`/payment?order=${ORDER_NUMBER}&deposit=64000`);
      await expect(notice).toBeVisible();
      await page.getByRole('button', { name: /Nequi/ }).click();
      await page.getByPlaceholder('3001234567').fill('3009876543');
      await page.getByRole('button', { name: /Pagar/ }).click();

      await expect(notice).toBeVisible();
      expect(charges).toBe(0);
    },
  );

  // Bug caught: a problem in the shop's server, such as a wrong key there, stops every sale.
  test(
    'should charge with the permissions of the previous address when the shop cannot get them',
    { tag: [...PAYMENT_NEQUI_SUBMIT, '@outcome:success'] },
    async ({ page }) => {
      await mockBaselinePaymentRoutes(page);
      await page.route('**/api/payment/acceptance/**', (route) =>
        route.fulfill({
          status: 502,
          contentType: 'application/json',
          body: JSON.stringify({ detail: 'Wompi no responde en este momento. Intenta de nuevo en unos minutos.' }),
        }),
      );
      await page.route('**/sandbox.wompi.co/v1/merchants/**', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            data: {
              presigned_acceptance: { acceptance_token: 'acc-tok-123', permalink: 'https://wompi.co/terms' },
              presigned_personal_data_auth: { acceptance_token: 'auth-tok-456' },
            },
          }),
        }),
      );
      await page.route('**/api/payment/process/', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'APPROVED', redirect_url: '', wompi_id: 'wompi-nequi-2' }),
        }),
      );
      const processRequest = page.waitForRequest(
        (req) => req.url().includes('/api/payment/process/') && req.method() === 'POST',
      );

      await page.goto(`/payment?order=${ORDER_NUMBER}&deposit=64000`);
      await waitForPageLoad(page);
      await page.getByRole('button', { name: /Nequi/ }).first().click();
      await page.getByPlaceholder('3001234567').fill('3009876543');
      await page.getByRole('button', { name: /Pagar/ }).click();

      const body = (await processRequest).postDataJSON() as Record<string, unknown>;
      expect(body).toMatchObject({ method: 'NEQUI', ...bothPermissions });
      await page.waitForURL(/\/order-confirmed\?order=/);
    },
  );

  test(
    'should submit card payment and navigate to order-confirmed when approved',
    { tag: [...PAYMENT_CARD_SUBMIT] },
    async ({ page }) => {
      await mockBaselinePaymentRoutes(page);

      await page.route('**/sandbox.wompi.co/v1/tokens/cards', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ data: { id: 'card-token-xyz' } }),
        }),
      );

      const processRequest = page.waitForRequest(
        (req) => req.url().includes('/api/payment/process/') && req.method() === 'POST',
      );

      await page.route('**/api/payment/process/', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'APPROVED', redirect_url: '', wompi_id: 'wompi-card-1' }),
        }),
      );

      await page.goto(`/payment?order=${ORDER_NUMBER}&deposit=64000`);
      await waitForPageLoad(page);

      await page.getByRole('button', { name: /Tarjeta/ }).first().click();
      await page.getByPlaceholder('0000 0000 0000 0000').fill('4242424242424242');
      await page.getByPlaceholder('Como aparece en la tarjeta').fill('Ana Garcia');
      await page.getByPlaceholder('MM/AA').fill('1230');
      await page.getByPlaceholder('···').fill('123');

      await page.getByRole('button', { name: /Pagar/ }).click();

      const processed = await processRequest;
      const body = processed.postDataJSON() as Record<string, unknown>;
      expect(body.method).toBe('CARD');
      expect(body).toMatchObject(bothPermissions);
      expect(body.card_token).toBe('card-token-xyz');

      await page.waitForURL(/\/order-confirmed\?order=/);
      expect(page.url()).toContain(`order=${ORDER_NUMBER}`);
      expect(page.url()).toContain('confirmed=1');
    },
  );

  // Bug caught: someone who mistypes their Nequi number reads a code in English and does not know what to fix.
  test(
    'should pay with Nequi after fixing the number that Wompi refused',
    { tag: [...PAYMENT_NEQUI_SUBMIT, '@outcome:error'] },
    async ({ page }) => {
      await mockBaselinePaymentRoutes(page);
      await page.route('**/api/payment/process/', (route) => {
        const { phone_number: phone } = route.request().postDataJSON() as { phone_number: string };
        return phone === '3009876543'
          ? route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({ status: 'APPROVED', redirect_url: '', wompi_id: 'wompi-nequi-3' }),
            })
          : route.fulfill({
              status: 502,
              contentType: 'application/json',
              body: JSON.stringify({
                detail: 'Error procesando el pago. Por favor intenta de nuevo.',
                wompi_detail: "INPUT_VALIDATION_ERROR | {'payment_method': ['is invalid']}",
              }),
            });
      });

      await page.goto(`/payment?order=${ORDER_NUMBER}&deposit=64000`);
      await waitForPageLoad(page);
      await page.getByRole('button', { name: /Nequi/ }).click();
      await page.getByPlaceholder('3001234567').fill('300987');
      await page.getByRole('button', { name: /Pagar/ }).click();
      await expect(
        page.getByText('Wompi no aceptó el pago. Revisa tu número de celular Nequi, o intenta con otro método.'),
      ).toBeVisible();

      await page.getByPlaceholder('3001234567').fill('3009876543');
      await page.getByRole('button', { name: /Pagar/ }).click();

      await page.waitForURL(/\/order-confirmed\?order=/);
      await expect(page).toHaveURL(new RegExp(`order=${ORDER_NUMBER}&confirmed=1`));
    },
  );

  test(
    'should submit Nequi payment with phone and reach order-confirmed',
    { tag: [...PAYMENT_NEQUI_SUBMIT] },
    async ({ page }) => {
      await mockBaselinePaymentRoutes(page);

      const processRequest = page.waitForRequest(
        (req) => req.url().includes('/api/payment/process/') && req.method() === 'POST',
      );

      await page.route('**/api/payment/process/', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'APPROVED', redirect_url: '', wompi_id: 'wompi-nequi-1' }),
        }),
      );

      await page.goto(`/payment?order=${ORDER_NUMBER}&deposit=64000`);
      await waitForPageLoad(page);

      await page.getByRole('button', { name: /Nequi/ }).first().click();
      await page.getByPlaceholder('3001234567').fill('3009876543');

      await page.getByRole('button', { name: /Pagar/ }).click();

      const processed = await processRequest;
      const body = processed.postDataJSON() as Record<string, unknown>;
      expect(body.method).toBe('NEQUI');
      expect(body).toMatchObject(bothPermissions);
      expect(body.phone_number).toBe('3009876543');

      await page.waitForURL(/\/order-confirmed\?order=/);
    },
  );

  // Bug caught: someone whose Nequi approval takes longer than the countdown reads that it was rejected, and pays again.
  test(
    'should lead to the order status when Nequi has not answered',
    { tag: [...PAYMENT_NEQUI_SUBMIT, '@outcome:failure'] },
    async ({ page }) => {
      await page.clock.install();
      await mockBaselinePaymentRoutes(page);
      await page.route('**/api/payment/process/', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'PENDING', redirect_url: '', wompi_id: 'wompi-nequi-2' }),
        }),
      );
      await page.route('**/api/payment/check/**', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'pending',
            order_status: 'pending_payment',
            synced: false,
            wompi_status_message: '',
            payment_method_type: 'NEQUI',
            amount_in_cents: 6400000,
          }),
        }),
      );
      await page.route('**/api/orders/track/**', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            order_number: ORDER_NUMBER,
            status: 'pending_payment',
            payment_status: 'pending',
            tracking_number: '',
            shipping_carrier: '',
            checkout_url: '',
            created_at: '2026-04-20T10:00:00Z',
            updated_at: '2026-04-20T10:00:00Z',
            customer_name: 'Ana Garcia',
            address: 'Calle 50 # 40-20',
            city: 'Bogotá',
            department: 'Cundinamarca',
            items: [],
          }),
        }),
      );

      await page.goto(`/payment?order=${ORDER_NUMBER}&deposit=64000`);
      await waitForPageLoad(page);

      await page.getByRole('button', { name: /Nequi/ }).click();
      await page.getByPlaceholder('3001234567').fill('3009876543');
      await page.getByRole('button', { name: /Pagar/ }).click();
      await expect(page.getByText('Esperando aprobación en Nequi')).toBeVisible();

      await page.clock.fastForward('05:00');
      await expect(page.getByText('Todavía no tenemos respuesta de Nequi')).toBeVisible();

      await page.getByRole('link', { name: 'Ver estado del pedido' }).click();
      await page.waitForURL(/\/tracking\?order=/);
      await expect(page.getByRole('heading', { name: ORDER_NUMBER })).toBeVisible();
    },
  );

  test(
    'should submit PSE payment with bank and ID and follow redirect_url',
    { tag: [...PAYMENT_PSE_SUBMIT] },
    async ({ page }) => {
      await mockBaselinePaymentRoutes(page);

      const processRequest = page.waitForRequest(
        (req) => req.url().includes('/api/payment/process/') && req.method() === 'POST',
      );

      await page.route('**/api/payment/process/', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'PENDING',
            redirect_url: 'https://pse-bank.example.com/auth?ref=REF-9001',
            wompi_id: 'wompi-pse-1',
          }),
        }),
      );

      await page.route('https://pse-bank.example.com/**', (route) =>
        route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>Bank portal</body></html>' }),
      );

      await page.goto(`/payment?order=${ORDER_NUMBER}&deposit=64000`);
      await waitForPageLoad(page);

      await page.getByRole('button', { name: /^PSE/ }).first().click();
      await page.getByRole('combobox').first().selectOption('1007');
      await page.locator('input[placeholder="1234567890"]').fill('1023456789');

      await page.getByRole('button', { name: /Pagar/ }).click();

      const processed = await processRequest;
      const body = processed.postDataJSON() as Record<string, unknown>;
      expect(body.method).toBe('PSE');
      expect(body).toMatchObject(bothPermissions);
      expect(body.bank_code).toBe('1007');
      expect(body.user_legal_id).toBe('1023456789');

      await page.waitForURL(/pse-bank\.example\.com/);
    },
  );

  // Bug caught: someone who wants to pay with PSE finds an empty bank list and no way to ask for it again.
  test(
    'should load the PSE banks after trying again',
    { tag: [...PAYMENT_PSE_SUBMIT, '@outcome:failure'] },
    async ({ page }) => {
      await mockBaselinePaymentRoutes(page);
      let banks: typeof pseBanks = [];
      await page.route('**/api/payment/pse-banks/', (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(banks) }),
      );

      await page.goto(`/payment?order=${ORDER_NUMBER}&deposit=64000`);
      await waitForPageLoad(page);

      await page.getByRole('button', { name: /^PSE/ }).click();
      await expect(page.getByText('No pudimos cargar los bancos.')).toBeVisible();

      // Wompi is back.
      banks = pseBanks;
      await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
      await page.getByRole('combobox').first().selectOption('1007');

      await expect(page.getByRole('combobox').first()).toHaveValue('1007');
    },
  );

  test(
    'should restrict PSE document type to NIT for a legal entity',
    { tag: [...PAYMENT_PSE_LEGAL_ENTITY] },
    async ({ page }) => {
      await mockBaselinePaymentRoutes(page);

      const processRequest = page.waitForRequest(
        (req) => req.url().includes('/api/payment/process/') && req.method() === 'POST',
      );

      await page.route('**/api/payment/process/', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'PENDING',
            redirect_url: 'https://pse-bank.example.com/auth?ref=REF-9002',
            wompi_id: 'wompi-pse-2',
          }),
        }),
      );

      await page.route('https://pse-bank.example.com/**', (route) =>
        route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>Bank portal</body></html>' }),
      );

      await page.goto(`/payment?order=${ORDER_NUMBER}&deposit=64000`);
      await waitForPageLoad(page);

      await page.getByRole('button', { name: /^PSE/ }).first().click();
      await page.getByRole('button', { name: 'Jurídica' }).click();

      // The document-type selector must offer only NIT for a legal entity.
      const idTypeSelect = page.getByRole('combobox').nth(1);
      await expect(idTypeSelect.getByRole('option')).toHaveText(['NIT']);

      await page.getByRole('combobox').first().selectOption('1007');
      await page.locator('input[placeholder="1234567890"]').fill('9001234567');
      await page.getByRole('button', { name: /Pagar/ }).click();

      const processed = await processRequest;
      const body = processed.postDataJSON() as Record<string, unknown>;
      expect(body.method).toBe('PSE');
      expect(body.user_type).toBe(1);
      expect(body.user_legal_id_type).toBe('NIT');

      await page.waitForURL(/pse-bank\.example\.com/);
    },
  );

  test(
    'should submit Bancolombia transfer with ID and follow redirect_url',
    { tag: [...PAYMENT_BANCOLOMBIA_SUBMIT] },
    async ({ page }) => {
      await mockBaselinePaymentRoutes(page);

      const processRequest = page.waitForRequest(
        (req) => req.url().includes('/api/payment/process/') && req.method() === 'POST',
      );

      await page.route('**/api/payment/process/', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'PENDING',
            redirect_url: 'https://bancolombia.example.com/auth?ref=REF-9001',
            wompi_id: 'wompi-banco-1',
          }),
        }),
      );

      await page.route('https://bancolombia.example.com/**', (route) =>
        route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>Bancolombia portal</body></html>' }),
      );

      await page.goto(`/payment?order=${ORDER_NUMBER}&deposit=64000`);
      await waitForPageLoad(page);

      await page.getByRole('button', { name: /Bancolombia/ }).first().click();
      // Wompi only allows user_type="PERSON" for BANCOLOMBIA_TRANSFER in single payments
      // and the bank collects the document on auth, so the form asks for no more data.

      await page.getByRole('button', { name: /Pagar/ }).click();

      const processed = await processRequest;
      const body = processed.postDataJSON() as Record<string, unknown>;
      expect(body.method).toBe('BANCOLOMBIA_TRANSFER');
      expect(body).toMatchObject(bothPermissions);
      expect(body.user_legal_id).toBeUndefined();
      expect(body.user_type).toBeUndefined();

      await page.waitForURL(/bancolombia\.example\.com/);
    },
  );

  // Bug caught: someone whose card was rejected has to make another order to pay with another method.
  test(
    'should let a rejected buyer pay the same order with another method',
    { tag: [...ORDER_CONFIRMED_DISPLAY, '@outcome:failure'] },
    async ({ page }) => {
      await mockBaselinePaymentRoutes(page);
      let status = 'declined';
      await page.route('**/api/payment/info/**', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ...paymentInfo, status, order_status: 'pending_payment' }),
        }),
      );
      const charged: string[] = [];
      await page.route('**/api/payment/process/', (route) => {
        charged.push((route.request().postDataJSON() as { order_number: string }).order_number);
        status = 'approved';
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'APPROVED', redirect_url: '', wompi_id: 'wompi-again-1' }),
        });
      });

      await page.goto(`/order-confirmed?order=${ORDER_NUMBER}`);
      await waitForPageLoad(page);
      await expect(page.getByRole('heading', { name: 'Pago rechazado' })).toBeVisible();

      await page.getByRole('link', { name: 'Intentar de nuevo' }).click();
      await page.waitForURL(/\/payment\?order=/);
      await page.getByRole('button', { name: /Bancolombia/ }).click();
      await page.getByRole('button', { name: /^Pagar/ }).click();

      await page.waitForURL(/\/order-confirmed\?order=/);
      await expect(page.getByRole('heading', { name: '¡Pedido confirmado!' })).toBeVisible();
      expect(charged).toEqual([ORDER_NUMBER]);
    },
  );

  // Bug caught: someone who pays everything reads that it is half of the order.
  test(
    'should call it a full payment from the payment page to the confirmation',
    { tag: [...ORDER_CONFIRMED_DISPLAY, '@outcome:success'] },
    async ({ page }) => {
      await mockBaselinePaymentRoutes(page);
      let status = 'pending';
      await page.route('**/api/payment/info/**', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ...paymentInfo, status, payment_mode: 'full', amount_paid_now: 115200, balance_amount: 0 }),
        }),
      );
      await page.route('**/api/payment/process/', (route) => {
        status = 'approved';
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'APPROVED', redirect_url: '', wompi_id: 'wompi-full-1' }),
        });
      });

      await page.goto(`/payment?order=${ORDER_NUMBER}`);
      await waitForPageLoad(page);

      await expect(page.getByText('Pago completo', { exact: true })).toBeVisible();
      await expect(page.getByText('Total del pedido: $115.200')).toBeVisible();

      await page.getByRole('button', { name: /Bancolombia/ }).click();
      await page.getByRole('button', { name: 'Pagar · $115.200' }).click();

      await page.waitForURL(/\/order-confirmed\?order=/);
      await expect(page.getByText('El pago completo fue acreditado.')).toBeVisible();
    },
  );
});
