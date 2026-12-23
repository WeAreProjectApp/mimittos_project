import { test, expect } from '../test-with-coverage';
import { waitForPageLoad } from '../fixtures';
import { AUTH_SIGN_IN_FORM, AUTH_SIGN_UP_FORM, AUTH_LOGIN_INVALID, AUTH_PROTECTED_REDIRECT, AUTH_FORGOT_PASSWORD_FORM } from '../helpers/flow-tags';

test.describe('Authentication', () => {
  test('should show validation on empty form submission', { tag: [...AUTH_SIGN_IN_FORM, '@outcome:display'] }, async ({ page }) => {
    await page.goto('/sign-in');
    await waitForPageLoad(page);

    // Try to submit empty form
    const submitBtn = page.locator('button[type="submit"]');
    await submitBtn.click();

    // Should still be on sign-in page
    await expect(page).toHaveURL(/.*sign-in/);
  });

  test('should accept input in form fields', { tag: [...AUTH_SIGN_IN_FORM, '@outcome:display'] }, async ({ page }) => {
    await page.goto('/sign-in');
    await waitForPageLoad(page);

    const emailInput = page.locator('input[type="email"]');
    await emailInput.fill('test@example.com');
    await expect(emailInput).toHaveValue('test@example.com');

    const passwordInput = page.locator('input[type="password"]');
    await passwordInput.fill('password123');
    await expect(passwordInput).toHaveValue('password123');
  });

  test('should handle invalid credentials gracefully', { tag: [...AUTH_LOGIN_INVALID, '@outcome:error'] }, async ({ page }) => {
    // Force a deterministic 401 from the auth endpoint, independent of CI seed data.
    // This isolates the test to the FRONTEND error-handling path: signIn rejects,
    // catch block runs, setError fires, page does NOT navigate.
    await page.route('**/sign_in/', async (route) => {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Correo o contraseña incorrectos' }),
      });
    });

    await page.goto('/sign-in');
    await waitForPageLoad(page);

    await page.locator('input[type="email"]').fill('invalid@example.com');
    await page.locator('input[type="password"]').fill('wrongpassword');
    await page.locator('button[type="submit"]').click();

    await expect(
      page.getByText(/Correo o contraseña incorrectos|completa el captcha/i)
    ).toBeVisible({ timeout: 10_000 });
    await expect(page).toHaveURL(/.*sign-in/);
  });

  // Bug caught: someone who typed the right password is told that it is wrong, when what failed is the captcha.
  test('should blame the captcha when the server rejects it on sign-in', { tag: [...AUTH_LOGIN_INVALID, '@outcome:failure'] }, async ({ page }) => {
    // The captcha key does not load, so the form is sent without a captcha.
    await page.route('**/api/google-captcha/site-key/', (route) =>
      route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({}) })
    );
    await page.route('**/sign_in/', (route) =>
      route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ captcha_token: ['La verificación reCAPTCHA falló.'] }),
      })
    );

    await page.goto('/sign-in');
    await waitForPageLoad(page);

    await page.locator('input[type="email"]').fill('ana@test.com');
    await page.locator('input[type="password"]').fill('password123');
    await page.locator('button[type="submit"]').click();

    await expect(
      page.getByText('No pudimos comprobar el captcha. Complétalo otra vez e intenta de nuevo. Si no aparece, recarga la página.')
    ).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Correo o contraseña incorrectos')).toHaveCount(0);
  });

  // Estos dos tests verifican el guard `useRequireAuth` de punta a punta: que la
  // ruta protegida NO se sirva a un visitante sin sesión. La lógica del hook ya
  // tiene su unit test (lib/hooks/__tests__/useRequireAuth.test.ts, que asserta
  // replace('/sign-in')); acá se verifica el hecho observable en el browser.
  //
  // Antes apuntaban a /dashboard —una ruta que nunca existió en este proyecto—
  // y aseveraban toHaveURL(/dashboard|sign-in/): como la alternación incluía el
  // propio path navegado, pasaban redirigiera o no. La aserción de abajo es
  // deterministica a propósito.
  test('unauthenticated visit to /orders lands on sign-in', { tag: [...AUTH_PROTECTED_REDIRECT, '@outcome:display'] }, async ({ page }) => {
    // quality: allow-no-interaction (guard de ruta protegida: entrar sin sesión ES el disparador, no hay acción de usuario que ejecutar)
    // quality: allow-deep-link (el deep link es el comportamiento bajo prueba: se verifica que la URL protegida no se sirva directo)
    await page.goto('/orders');
    await waitForPageLoad(page);

    await expect(page).toHaveURL(/\/sign-in/);
  });

  test('unauthenticated visit to /backoffice lands on sign-in', { tag: [...AUTH_PROTECTED_REDIRECT, '@outcome:display'] }, async ({ page }) => {
    // quality: allow-no-interaction (guard de ruta protegida: entrar sin sesión ES el disparador, no hay acción de usuario que ejecutar)
    // quality: allow-deep-link (el deep link es el comportamiento bajo prueba: se verifica que la URL protegida no se sirva directo)
    await page.goto('/backoffice');
    await waitForPageLoad(page);

    await expect(page).toHaveURL(/\/sign-in/);
  });

  test('should validate password mismatch on sign-up', { tag: [...AUTH_SIGN_UP_FORM, '@outcome:error'] }, async ({ page }) => {
    await page.goto('/sign-up');
    await waitForPageLoad(page);

    await page.getByPlaceholder('Sofía').fill('Test');
    await page.getByPlaceholder('Martínez').fill('User');
    await page.locator('input[type="email"]').fill('test@example.com');
    await page.getByPlaceholder('Mínimo 8 caracteres').fill('password123');
    await page.getByPlaceholder('Repite la contraseña').fill('different456');

    await page.getByRole('button', { name: /Crear mi cuenta/i }).click();

    await expect(page.getByText('Las contraseñas no coinciden')).toBeVisible();
    await expect(page).toHaveURL(/.*sign-up/);
  });

  // Bug caught: a sign-up that fails without saying that the captcha is the reason.
  test('should blame the captcha when the server rejects it on sign-up', { tag: [...AUTH_SIGN_UP_FORM, '@outcome:failure'] }, async ({ page }) => {
    // The captcha key does not load, so the form is sent without a captcha.
    await page.route('**/api/google-captcha/site-key/', (route) =>
      route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({}) })
    );
    await page.route('**/api/sign_up/', (route) =>
      route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ captcha_token: ['La verificación reCAPTCHA falló.'] }),
      })
    );

    await page.goto('/sign-up');
    await waitForPageLoad(page);

    await page.getByPlaceholder('Sofía').fill('Ana');
    await page.getByPlaceholder('Martínez').fill('García');
    await page.locator('input[type="email"]').fill('ana@test.com');
    await page.getByPlaceholder('Mínimo 8 caracteres').fill('password123');
    await page.getByPlaceholder('Repite la contraseña').fill('password123');
    await page.getByTestId('signup-terms-toggle').click();
    await page.getByRole('button', { name: /Crear mi cuenta/i }).click();

    await expect(
      page.getByText('No pudimos comprobar el captcha. Complétalo otra vez e intenta de nuevo. Si no aparece, recarga la página.')
    ).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Error al crear la cuenta')).toHaveCount(0);
  });

  test('should navigate from sign-in to forgot password', { tag: [...AUTH_FORGOT_PASSWORD_FORM, '@outcome:display'] }, async ({ page }) => {
    await page.goto('/sign-in');
    await waitForPageLoad(page);

    const forgotLink = page.getByRole('link', { name: /Olvidaste tu contraseña/i });
    await expect(forgotLink).toBeVisible();
    await forgotLink.click();
    await page.waitForURL(/.*forgot-password/, { timeout: 10_000 });

    await expect(page).toHaveURL(/.*forgot-password/);
    await expect(page.getByRole('heading', { name: /Olvidaste tu contraseña/i })).toBeVisible();
  });

  test('should show verification step after successful registration', { tag: [...AUTH_SIGN_UP_FORM, '@outcome:display'] }, async ({ page }) => {
    await page.route('**/api/sign_up/', (route) =>
      route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ email: 'ana@test.com' }),
      })
    );

    await page.goto('/sign-up');
    await waitForPageLoad(page);

    await page.getByPlaceholder('Sofía').fill('Ana');
    await page.getByPlaceholder('Martínez').fill('García');
    await page.locator('input[type="email"]').fill('ana@test.com');
    await page.getByPlaceholder('Mínimo 8 caracteres').fill('password123');
    await page.getByPlaceholder('Repite la contraseña').fill('password123');

    // quality: allow-fragile-selector (terms checkbox sibling div, uniquely scoped by adjacent text span)
    await page.locator('span', { hasText: 'Acepto los' }).locator('..').locator('div').first().click();

    await page.getByRole('button', { name: /Crear mi cuenta/i }).click();

    // After successful submission the app transitions to the email verification step
    await expect(page.getByPlaceholder('000000')).toBeVisible({ timeout: 10_000 });
  });
});
