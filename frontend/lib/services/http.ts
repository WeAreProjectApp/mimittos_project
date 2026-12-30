'use client';

import axios, { type InternalAxiosRequestConfig } from 'axios';

import { endsSession } from '@/lib/services/sessionErrors';
import { clearTokens, getAccessToken, getRefreshToken, setTokens } from '@/lib/services/tokens';

const API_BASE_URL = (process.env.NEXT_PUBLIC_API_BASE_URL || process.env.NEXT_PUBLIC_API_URL || '/api').replace(/\/$/, '');

export const api = axios.create({
  baseURL: API_BASE_URL,
});

type SessionRequestConfig = InternalAxiosRequestConfig & { _retry?: boolean; _authRefreshToken?: string | null };

type RefreshResult =
  | { kind: 'success'; access: string }
  | { kind: 'failed' }
  | { kind: 'superseded' }
  | { kind: 'unavailable'; error: unknown };
let pendingRefresh: { refresh: string; promise: Promise<RefreshResult> } | null = null;

const refreshAccessToken = async (refresh: string): Promise<RefreshResult> => {
  try {
    const response = await axios.post(`${API_BASE_URL}/token/refresh/`, { refresh });
    if (getRefreshToken() !== refresh) return { kind: 'superseded' };
    const access = response.data?.access;
    if (!access) return { kind: 'failed' };
    setTokens({ access, refresh });
    return { kind: 'success', access };
  } catch (error) {
    if (getRefreshToken() !== refresh) return { kind: 'superseded' };
    if (!endsSession(error)) return { kind: 'unavailable', error };
    clearTokens();
    return { kind: 'failed' };
  }
};

// Requests of one session share a single renewal.
const renewSession = async (refresh: string): Promise<RefreshResult> => {
  if (pendingRefresh?.refresh !== refresh) {
    pendingRefresh = { refresh, promise: refreshAccessToken(refresh) };
  }
  const record = pendingRefresh;
  const result = await record.promise;
  if (pendingRefresh === record) pendingRefresh = null;
  return result;
};

// Renew slightly early so a token does not expire on its way to the server.
const EXPIRY_MARGIN_SECONDS = 30;

const hasExpired = (token: string): boolean => {
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return typeof payload.exp === 'number' && payload.exp - EXPIRY_MARGIN_SECONDS <= Date.now() / 1000;
  } catch {
    // Leave a token this code cannot read for the server to judge.
    return false;
  }
};

const authorize = (config: SessionRequestConfig, refresh: string | null, access: string | null) => {
  config._authRefreshToken = refresh;
  if (access) {
    config.headers = config.headers ?? {};
    config.headers.Authorization = `Bearer ${access}`;
  }
  return config;
};

const SESSION_CHECK_PATH = 'validate_token/';

api.interceptors.request.use((config) => {
  const refresh = getRefreshToken();
  const access = getAccessToken();
  // The server reads an expired token as an anonymous visitor: it answers "not valid"
  // or 403 instead of 401, so the session has to be renewed before the request leaves.
  if (!refresh || !access || !hasExpired(access)) return authorize(config, refresh, access);
  return renewSession(refresh).then((result) => {
    if (result.kind === 'superseded') throw new Error('The session changed before the request was sent.');
    if (result.kind === 'success') return authorize(config, refresh, result.access);
    if (result.kind === 'failed') return authorize(config, null, null);
    // The renewal got no answer, so the session is still open and the request leaves as it was.
    // The session check cannot: the server would answer that the session is over.
    if (config.url === SESSION_CHECK_PATH) throw result.error;
    return authorize(config, refresh, access);
  });
});

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error?.config as SessionRequestConfig | undefined;
    const status = error?.response?.status;
    const hadAuthHeader = Boolean(originalRequest?.headers?.Authorization);

    if (status !== 401 || !originalRequest || originalRequest._retry || !hadAuthHeader) {
      return Promise.reject(error);
    }

    const refresh = originalRequest._authRefreshToken;
    // A delayed 401 must never refresh or replay a request under a different user.
    if (!refresh || getRefreshToken() !== refresh) return Promise.reject(error);
    originalRequest._retry = true;

    const result = await renewSession(refresh);

    if (result.kind === 'superseded' || result.kind === 'unavailable') return Promise.reject(error);
    if (result.kind === 'failed') {
      const currentRefresh = getRefreshToken();
      if ((!currentRefresh || currentRefresh === refresh) && typeof window !== 'undefined') {
        window.location.replace('/');
      }
      return Promise.reject(error);
    }
    if (getRefreshToken() !== refresh) return Promise.reject(error);
    const newAccess = result.access;

    originalRequest.headers = originalRequest.headers ?? {};
    originalRequest.headers.Authorization = `Bearer ${newAccess}`;
    return api(originalRequest);
  }
);
