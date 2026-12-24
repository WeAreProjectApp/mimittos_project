/**
 * The address of the shop has https; the rest of the suite runs on http://localhost.
 *
 * @jest-environment jsdom
 * @jest-environment-options {"url": "https://shop.example/"}
 */
import { afterEach, describe, expect, it } from '@jest/globals';

import { clearTokens, getAccessToken, getRefreshToken, setTokens } from '../tokens';

describe('the session cookies on the shop', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    clearTokens();
  });

  // Fails if one of the two cookies of the session goes out without the mark that keeps it on secure connections.
  it('are both marked as secure', () => {
    const written = jest.spyOn(document, 'cookie', 'set');

    setTokens({ access: 'token-a', refresh: 'token-r' });

    expect(written.mock.calls.flat()).toEqual([
      expect.stringMatching(/^access_token=token-a;.*; secure$/i),
      expect.stringMatching(/^refresh_token=token-r;.*; secure$/i),
    ]);
  });

  // Fails if a marked cookie cannot be read, or stays there after signing out.
  it('are still read and cleared', () => {
    setTokens({ access: 'token-a', refresh: 'token-r' });
    expect([getAccessToken(), getRefreshToken()]).toEqual(['token-a', 'token-r']);

    clearTokens();

    expect([getAccessToken(), getRefreshToken()]).toEqual([null, null]);
  });
});
