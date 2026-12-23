/**
 * E2E Test Fixtures and Helpers
 * 
 * Este archivo contiene fixtures y funciones auxiliares para las pruebas E2E
 */
import { expect, type Page } from '@playwright/test';

export const testUser = {
  email: 'test@example.com',
  password: 'password123',
};

export const testAdminUser = {
  email: 'admin@example.com',
  password: 'admin123',
};

export const testCheckoutData = {
  email: 'customer@example.com',
  address: '123 Main Street',
  city: 'New York',
  state: 'NY',
  postal_code: '10001',
};

/**
 * Wait for the page to finish loading
 * Using 'load' which waits for DOM and all resources (images, scripts)
 * but doesn't wait for network to be idle
 */
export async function waitForPageLoad(page: any) {
  await page.waitForLoadState('load');
  await page.waitForLoadState('domcontentloaded');
}

/**
 * Put the peluch in that place of the catalog in the cart, as a customer does, and return its title
 * Both pages open before their data arrives, so every step waits for what it needs
 */
export async function addToCart(page: Page, place = 0): Promise<string> {
  await page.goto('/catalog');
  await page.locator('a[href^="/peluches/"]').nth(place).click();
  await page.getByRole('button', { name: /^Agregar/ }).click();
  await expect(page.getByText('¡Agregado al carrito!')).toBeVisible();
  return page.getByRole('heading', { level: 1 }).innerText();
}

/**
 * Wait for API response
 */
export async function waitForApiResponse(page: any, url: string) {
  return page.waitForResponse((response: any) => 
    response.url().includes(url) && response.status() === 200
  );
}
