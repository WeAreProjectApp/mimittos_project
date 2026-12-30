import { describe, it, expect, beforeEach } from '@jest/globals';

import Cookies from 'js-cookie';

import { clearTokens, getAccessToken, getRefreshToken, setTokens } from '../tokens';

jest.mock('js-cookie', () => ({
  __esModule: true,
  default: {
    get: jest.fn(),
    set: jest.fn(),
    remove: jest.fn(),
  },
}));

describe('tokens service', () => {
  const mockCookies = Cookies as unknown as {
    get: jest.Mock;
    set: jest.Mock;
    remove: jest.Mock;
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('reads access and refresh tokens', () => {
    mockCookies.get.mockImplementation((key: string) => {
      if (key === 'access_token') return 'access';
      if (key === 'refresh_token') return 'refresh';
      return undefined;
    });

    expect(getAccessToken()).toBe('access');
    expect(getRefreshToken()).toBe('refresh');
  });

  it('returns null when tokens are missing', () => {
    // quality: allow-negation-only (null is the exact token API result when the cookie is absent)
    mockCookies.get.mockReturnValue(undefined);

    expect(getAccessToken()).toBeNull();
    expect(getRefreshToken()).toBeNull();
  });

  // Fails if localhost, that has no https, asks for a secure cookie: some browsers drop it, and nobody could sign in there.
  it('sets and clears tokens', () => {
    setTokens({ access: 'token-a', refresh: 'token-r' });

    expect(mockCookies.set).toHaveBeenCalledWith('access_token', 'token-a', { sameSite: 'lax', secure: false });
    expect(mockCookies.set).toHaveBeenCalledWith('refresh_token', 'token-r', { sameSite: 'lax', secure: false });

    clearTokens();

    expect(mockCookies.remove).toHaveBeenCalledWith('access_token');
    expect(mockCookies.remove).toHaveBeenCalledWith('refresh_token');
  });
});
