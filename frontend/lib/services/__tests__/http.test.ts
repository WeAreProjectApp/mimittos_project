import { describe, it, expect, beforeEach } from '@jest/globals';

jest.mock('axios', () => ({
  __esModule: true,
  default: {
    create: jest.fn(),
    post: jest.fn(),
  },
}));

jest.mock('../tokens', () => ({
  clearTokens: jest.fn(),
  getAccessToken: jest.fn(),
  getRefreshToken: jest.fn(),
  setTokens: jest.fn(),
}));

let requestInterceptor: ((config: any) => any) | null = null;
let responseSuccessInterceptor: ((response: any) => any) | null = null;
let responseErrorInterceptor: ((error: any) => Promise<any>) | null = null;
type MockApiInstance = jest.Mock<Promise<any>, any> & { interceptors: any };
let apiInstance: MockApiInstance;
let mockAxios: any;
let mockGetAccessToken: jest.Mock;
let mockGetRefreshToken: jest.Mock;
let mockSetTokens: jest.Mock;
let mockClearTokens: jest.Mock;

describe('http service', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    jest.resetModules();

    const axiosModule = await import('axios');
    mockAxios = axiosModule.default;

    const tokensModule = await import('../tokens');
    mockGetAccessToken = tokensModule.getAccessToken as unknown as jest.Mock;
    mockGetRefreshToken = tokensModule.getRefreshToken as unknown as jest.Mock;
    mockSetTokens = tokensModule.setTokens as unknown as jest.Mock;
    mockClearTokens = tokensModule.clearTokens as unknown as jest.Mock;

    requestInterceptor = null;
    responseSuccessInterceptor = null;
    responseErrorInterceptor = null;
    apiInstance = jest.fn() as MockApiInstance;
    apiInstance.interceptors = {
      request: {
        use: jest.fn((handler) => {
          requestInterceptor = handler;
        }),
      },
      response: {
        use: jest.fn((success, handler) => {
          responseSuccessInterceptor = success;
          responseErrorInterceptor = handler;
        }),
      },
    };

    mockAxios.create.mockReturnValue(apiInstance);
    mockAxios.post.mockResolvedValue({ data: {} });
    mockGetAccessToken.mockReturnValue(null);
    mockGetRefreshToken.mockReturnValue(null);
  });

  it('adds Authorization header when access token exists', async () => {
    mockGetAccessToken.mockReturnValue('token');
    await import('../http');

    const config = {};
    const result = requestInterceptor?.(config);

    expect(result.headers.Authorization).toBe('Bearer token');
  });

  it('keeps request headers unchanged when no access token', async () => {
    await import('../http');

    const config = {};
    const result = requestInterceptor?.(config);

    expect(result.headers).toBeUndefined();
  });

  it('rejects non-401 errors', async () => {
    await import('../http');

    const error = { response: { status: 500 } };

    await expect(responseErrorInterceptor?.(error)).rejects.toBe(error);
  });

  it('rejects 401 errors without request config', async () => {
    await import('../http');

    const error = { response: { status: 401 } };

    await expect(responseErrorInterceptor?.(error)).rejects.toBe(error);
  });

  it('returns response from success interceptor', async () => {
    await import('../http');

    const response = { data: { ok: true } };
    const result = responseSuccessInterceptor?.(response);

    expect(result).toBe(response);
  });

  it('rejects 401 when no refresh token is available', async () => {
    await import('../http');

    const error = { response: { status: 401 }, config: {} };

    await expect(responseErrorInterceptor?.(error)).rejects.toBe(error);
  });

  it('refreshes token and retries the request', async () => {
    mockGetRefreshToken.mockReturnValue('refresh');
    mockAxios.post.mockResolvedValueOnce({ data: { access: 'new-access' } });
    apiInstance.mockResolvedValueOnce('retried');

    await import('../http');

    const error = { response: { status: 401 }, config: requestInterceptor?.({ headers: { Authorization: 'Bearer expired' } }) };

    const result = await responseErrorInterceptor?.(error);

    expect(mockSetTokens).toHaveBeenCalledWith({ access: 'new-access', refresh: 'refresh' });
    expect(apiInstance).toHaveBeenCalledWith(
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer new-access' }) })
    );
    expect(result).toBe('retried');
  });

  it('reuses refresh promise for concurrent 401 responses', async () => {
    mockGetRefreshToken.mockReturnValue('refresh');
    let resolvePost: (value: any) => void;
    const postPromise: Promise<any> = new Promise((resolve) => {
      resolvePost = resolve;
    });
    mockAxios.post.mockReturnValueOnce(postPromise);
    apiInstance.mockResolvedValue('retried');

    await import('../http');

    const errorOne = { response: { status: 401 }, config: requestInterceptor?.({ headers: { Authorization: 'Bearer expired' } }) };
    const errorTwo = { response: { status: 401 }, config: requestInterceptor?.({ headers: { Authorization: 'Bearer expired' } }) };

    const firstAttempt = responseErrorInterceptor?.(errorOne);
    const secondAttempt = responseErrorInterceptor?.(errorTwo);

    expect(mockAxios.post).toHaveBeenCalledTimes(1);

    resolvePost!({ data: { access: 'new-access' } });

    await expect(firstAttempt).resolves.toBe('retried');
    await expect(secondAttempt).resolves.toBe('retried');
    expect(apiInstance).toHaveBeenCalledTimes(2);
  });

  it('rejects when refresh token response is missing access', async () => {
    mockGetRefreshToken.mockReturnValue('refresh');
    mockAxios.post.mockResolvedValueOnce({ data: {} });

    await import('../http');

    const error = { response: { status: 401 }, config: requestInterceptor?.({ headers: { Authorization: 'Bearer expired' } }) };

    await expect(responseErrorInterceptor?.(error)).rejects.toBe(error);
    expect(mockSetTokens).not.toHaveBeenCalled();
  });

  it.each([400, 401, 403])('clears tokens when the server refuses the renewal with %i', async (status) => {
    // Fails if a session that the server ended stays open in the browser.
    mockGetRefreshToken.mockReturnValue('refresh');
    mockAxios.post.mockRejectedValueOnce({ response: { status } });

    await import('../http');

    const error = { response: { status: 401 }, config: requestInterceptor?.({ headers: { Authorization: 'Bearer expired' } }) };

    await expect(responseErrorInterceptor?.(error)).rejects.toBe(error);
    expect(mockClearTokens).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a lost connection', new Error('Network Error')],
    ['an overload', { response: { status: 503 } }],
    ['a request limit', { response: { status: 429 } }],
  ])('keeps the session after a 401 when %s stops the renewal', async (_reason, failure) => {
    // Fails if a momentary problem signs the person out for good.
    mockGetRefreshToken.mockReturnValue('refresh');
    mockAxios.post.mockRejectedValueOnce(failure);

    await import('../http');

    const error = { response: { status: 401 }, config: requestInterceptor?.({ headers: { Authorization: 'Bearer expired' } }) };

    await expect(responseErrorInterceptor?.(error)).rejects.toBe(error);
    expect(mockClearTokens).toHaveBeenCalledTimes(0);
  });

  it('rejects when request already retried', async () => {
    mockGetRefreshToken.mockReturnValue('refresh');
    await import('../http');

    const error = { response: { status: 401 }, config: { _retry: true } };

    await expect(responseErrorInterceptor?.(error)).rejects.toBe(error);
    expect(mockAxios.post).not.toHaveBeenCalled();
  });
  describe('session boundary', () => {
    function pendingRefresh() {
      let resolve!: (value: { data: { access: string } }) => void;
      let reject!: (reason: Error) => void;
      const promise = new Promise<{ data: { access: string } }>((done, fail) => {
        resolve = done;
        reject = fail;
      });
      return { promise, resolve, reject };
    }

    it('ignores a refresh result belonging to the previous session', async () => {
      const pending = pendingRefresh();
      mockGetRefreshToken.mockReturnValue('old-refresh');
      mockAxios.post.mockReturnValueOnce(pending.promise);
      await import('../http');
      const config = requestInterceptor?.({ headers: { Authorization: 'Bearer old' } });
      const error = { response: { status: 401 }, config };
      const attempt = responseErrorInterceptor?.(error);
      mockGetRefreshToken.mockReturnValue('new-refresh');
      pending.resolve({ data: { access: 'old-rotated-access' } });
      await expect(attempt).rejects.toBe(error);
      expect(mockSetTokens).not.toHaveBeenCalled();
      expect(mockClearTokens).not.toHaveBeenCalled();
      expect(apiInstance).not.toHaveBeenCalled();
    });

    it('preserves a new session when an old refresh fails', async () => {
      const pending = pendingRefresh();
      mockGetRefreshToken.mockReturnValue('old-refresh');
      mockAxios.post.mockReturnValueOnce(pending.promise);
      await import('../http');
      const config = requestInterceptor?.({ headers: { Authorization: 'Bearer old' } });
      const error = { response: { status: 401 }, config };
      const attempt = responseErrorInterceptor?.(error);
      mockGetRefreshToken.mockReturnValue('new-refresh');
      pending.reject(new Error('revoked old refresh'));
      await expect(attempt).rejects.toBe(error);
      expect(mockClearTokens).not.toHaveBeenCalled();
      expect(mockSetTokens).not.toHaveBeenCalled();
      expect(apiInstance).not.toHaveBeenCalled();
    });

    it('does not refresh a stale request under the new identity', async () => {
      mockGetRefreshToken.mockReturnValue('old-refresh');
      await import('../http');
      const config = requestInterceptor?.({ headers: { Authorization: 'Bearer old' } });
      mockGetRefreshToken.mockReturnValue('new-refresh');
      const error = { response: { status: 401 }, config };
      await expect(responseErrorInterceptor?.(error)).rejects.toBe(error);
      expect(mockAxios.post).not.toHaveBeenCalled();
      expect(mockClearTokens).not.toHaveBeenCalled();
      expect(apiInstance).not.toHaveBeenCalled();
    });

    it('does not resurrect a signed-out session from a pending refresh', async () => {
      const pending = pendingRefresh();
      mockGetRefreshToken.mockReturnValue('old-refresh');
      mockAxios.post.mockReturnValueOnce(pending.promise);
      await import('../http');
      const config = requestInterceptor?.({ headers: { Authorization: 'Bearer old' } });
      const error = { response: { status: 401 }, config };
      const attempt = responseErrorInterceptor?.(error);
      mockGetRefreshToken.mockReturnValue(null);
      pending.resolve({ data: { access: 'old-rotated-access' } });
      await expect(attempt).rejects.toBe(error);
      expect(mockSetTokens).not.toHaveBeenCalled();
      expect(apiInstance).not.toHaveBeenCalled();
    });

    it('starts a separate refresh for a newer session', async () => {
      const oldPending = pendingRefresh();
      const newPending = pendingRefresh();
      mockGetRefreshToken.mockReturnValue('old-refresh');
      mockAxios.post.mockReturnValueOnce(oldPending.promise).mockReturnValueOnce(newPending.promise);
      apiInstance.mockResolvedValue('retried-new');
      await import('../http');
      const oldError = { response: { status: 401 }, config: requestInterceptor?.({ headers: { Authorization: 'Bearer old' } }) };
      const oldAttempt = responseErrorInterceptor?.(oldError);
      mockGetRefreshToken.mockReturnValue('new-refresh');
      const newError = { response: { status: 401 }, config: requestInterceptor?.({ headers: { Authorization: 'Bearer new' } }) };
      const newAttempt = responseErrorInterceptor?.(newError);
      const oldRejected = expect(oldAttempt).rejects.toBe(oldError);
      oldPending.resolve({ data: { access: 'old-result' } });
      await oldRejected;
      const sameSessionError = { response: { status: 401 }, config: requestInterceptor?.({ headers: { Authorization: 'Bearer new' } }) };
      const sharedAttempt = responseErrorInterceptor?.(sameSessionError);
      expect(mockAxios.post).toHaveBeenCalledTimes(2);
      newPending.resolve({ data: { access: 'new-result' } });
      await expect(newAttempt).resolves.toBe('retried-new');
      await expect(sharedAttempt).resolves.toBe('retried-new');
      expect(mockSetTokens).toHaveBeenCalledTimes(1);
      expect(mockSetTokens).toHaveBeenCalledWith({ access: 'new-result', refresh: 'new-refresh' });
      expect(apiInstance).toHaveBeenCalledTimes(2);
    });
  });

  describe('expired access token', () => {
    const MINUTE = 60;

    function accessToken(secondsToExpiry: number) {
      const payload = { exp: Math.floor(Date.now() / 1000) + secondsToExpiry };
      return `header.${btoa(JSON.stringify(payload))}.signature`;
    }

    it('renews the session before sending the request', async () => {
      // Fails if an expired token reaches the server, which reads it as an anonymous visitor.
      mockGetAccessToken.mockReturnValue(accessToken(-MINUTE));
      mockGetRefreshToken.mockReturnValue('refresh');
      mockAxios.post.mockResolvedValueOnce({ data: { access: 'renewed-access' } });
      await import('../http');

      const config = await requestInterceptor?.({});

      expect(config.headers.Authorization).toBe('Bearer renewed-access');
    });

    it('sends a current token without asking for another', async () => {
      // Fails if every request pays for a renewal it does not need.
      const current = accessToken(10 * MINUTE);
      mockGetAccessToken.mockReturnValue(current);
      mockGetRefreshToken.mockReturnValue('refresh');
      await import('../http');

      const config = await requestInterceptor?.({});

      expect(config.headers.Authorization).toBe(`Bearer ${current}`);
      expect(mockAxios.post).not.toHaveBeenCalled();
    });

    it('shares one renewal between simultaneous requests', async () => {
      // Fails if a page that loads several resources renews the session once per resource.
      mockGetAccessToken.mockReturnValue(accessToken(-MINUTE));
      mockGetRefreshToken.mockReturnValue('refresh');
      mockAxios.post.mockResolvedValue({ data: { access: 'renewed-access' } });
      await import('../http');

      const configs = await Promise.all([requestInterceptor?.({}), requestInterceptor?.({})]);

      expect(configs.map((config) => config.headers.Authorization)).toEqual(['Bearer renewed-access', 'Bearer renewed-access']);
      expect(mockAxios.post).toHaveBeenCalledTimes(1);
    });

    it('sends the request as a visitor when the server ends the session', async () => {
      // Fails if a finished session keeps public pages from loading.
      mockGetAccessToken.mockReturnValue(accessToken(-MINUTE));
      mockGetRefreshToken.mockReturnValue('refresh');
      mockAxios.post.mockRejectedValueOnce({ response: { status: 401 } });
      await import('../http');

      const config = await requestInterceptor?.({ url: 'peluches/' });

      expect(config).toEqual({ url: 'peluches/', _authRefreshToken: null });
      expect(mockClearTokens).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['a lost connection', new Error('Network Error')],
      ['an overload', { response: { status: 503 } }],
      ['a request limit', { response: { status: 429 } }],
    ])('sends the request as it was when %s stops the renewal', async (_reason, failure) => {
      // Fails if a momentary problem while renewing ends the session.
      const expired = accessToken(-MINUTE);
      mockGetAccessToken.mockReturnValue(expired);
      mockGetRefreshToken.mockReturnValue('refresh');
      mockAxios.post.mockRejectedValueOnce(failure);
      await import('../http');

      const config = await requestInterceptor?.({ url: 'peluches/' });

      expect(config.headers.Authorization).toBe(`Bearer ${expired}`);
      expect(mockClearTokens).toHaveBeenCalledTimes(0);
    });

    it('does not check the session with an expired token when the renewal gets no answer', async () => {
      // Fails if the server is asked anyway: it reads the expired token as a visitor and answers that the session is over.
      const failure = new Error('Network Error');
      mockGetAccessToken.mockReturnValue(accessToken(-MINUTE));
      mockGetRefreshToken.mockReturnValue('refresh');
      mockAxios.post.mockRejectedValueOnce(failure);
      await import('../http');

      await expect(requestInterceptor?.({ url: 'validate_token/' })).rejects.toBe(failure);
      expect(mockClearTokens).toHaveBeenCalledTimes(0);
    });

    it('drops a request whose session changed during the renewal', async () => {
      // Fails if a request made by one account leaves under another one.
      mockGetAccessToken.mockReturnValue(accessToken(-MINUTE));
      mockGetRefreshToken.mockReturnValue('old-refresh');
      mockAxios.post.mockResolvedValueOnce({ data: { access: 'old-session-access' } });
      await import('../http');

      const attempt = requestInterceptor?.({});
      mockGetRefreshToken.mockReturnValue('new-refresh');

      await expect(attempt).rejects.toThrow('The session changed before the request was sent.');
    });
  });

});
