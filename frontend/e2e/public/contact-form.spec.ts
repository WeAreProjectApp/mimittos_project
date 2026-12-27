import { test, expect } from '../test-with-coverage';
import { waitForPageLoad } from '../fixtures';
import { CONTACT_FORM_WHATSAPP } from '../helpers/flow-tags';

const MESSAGE = 'Se descosió una oreja & quiero arreglarla';

// Bug caught: the form reloads the page and what the visitor wrote never reaches the store.
test('should open the store WhatsApp chat with the message a visitor wrote',
  { tag: [...CONTACT_FORM_WHATSAPP, '@outcome:success'] },
  async ({ page, context }) => {
    await context.route('https://wa.me/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>WhatsApp</h1>' }),
    );
    await page.goto('/');
    await waitForPageLoad(page);
    await page.getByRole('contentinfo').getByRole('link', { name: 'Contacto', exact: true }).click();

    await page.getByLabel('Nombre completo', { exact: true }).fill('Ana García');
    await page.getByLabel('Correo electrónico', { exact: true }).fill('ana@example.com');
    await page.getByLabel('Asunto', { exact: true }).selectOption('Garantía o reparación');
    await page.getByLabel('Mensaje', { exact: true }).fill(MESSAGE);
    const chatOpens = context.waitForEvent('page');
    await page.getByRole('button', { name: 'Enviar por WhatsApp' }).click();

    const chat = new URL((await chatOpens).url());
    expect(`${chat.origin}${chat.pathname}`).toBe('https://wa.me/573244790777');
    expect(chat.searchParams.get('text')).toBe(
      `Hola, soy Ana García (ana@example.com).\nAsunto: Garantía o reparación\n\n${MESSAGE}`,
    );
    // The form keeps the text, in case WhatsApp does not open on that device.
    await expect(page.getByLabel('Mensaje', { exact: true })).toHaveValue(MESSAGE);
  }
);
