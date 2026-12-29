'use client';

import Cookies from 'js-cookie';

const ACCESS_TOKEN_KEY = 'access_token';
const REFRESH_TOKEN_KEY = 'refresh_token';

export const getAccessToken = () => Cookies.get(ACCESS_TOKEN_KEY) || null;
export const getRefreshToken = () => Cookies.get(REFRESH_TOKEN_KEY) || null;

// The shop always has https, and there the session goes only through it. Localhost has none, and some browsers drop a
// secure cookie on http: there they go without the mark.
const cookieOptions = () => ({ sameSite: 'lax' as const, secure: window.location.protocol === 'https:' });

export const setTokens = ({ access, refresh }: { access: string; refresh: string }) => {
  Cookies.set(ACCESS_TOKEN_KEY, access, cookieOptions());
  Cookies.set(REFRESH_TOKEN_KEY, refresh, cookieOptions());
};

export const clearTokens = () => {
  Cookies.remove(ACCESS_TOKEN_KEY);
  Cookies.remove(REFRESH_TOKEN_KEY);
};
