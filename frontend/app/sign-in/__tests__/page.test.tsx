import { describe, it, expect, beforeEach } from '@jest/globals';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import SignInPage from '../page';
import { useAuthStore } from '../../../lib/stores/authStore';
import { api } from '../../../lib/services/http';
import { useRouter } from 'next/navigation';

jest.mock('react-google-recaptcha', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require('react');
  const MockRecaptcha = React.forwardRef(
    ({ onChange: _onChange, sitekey }: { onChange?: (token: string | null) => void; sitekey?: string }, ref: any) => {
      React.useImperativeHandle(ref, () => ({ reset: () => {} }));
      return <div data-testid="mock-recaptcha" data-sitekey={sitekey} />;
    },
  );
  MockRecaptcha.displayName = 'MockRecaptcha';
  return MockRecaptcha;
});

jest.mock('../../../lib/services/http', () => ({
  api: { get: jest.fn().mockRejectedValue(new Error('no key')), post: jest.fn() },
}));

jest.mock('next/navigation', () => ({
  useRouter: jest.fn(),
}));

jest.mock('../../../lib/stores/authStore', () => ({
  useAuthStore: jest.fn(),
}));

const mockUseAuthStore = useAuthStore as unknown as jest.Mock;
const mockUseRouter = useRouter as unknown as jest.Mock;
const mockApiGet = api.get as unknown as jest.Mock;
let user: ReturnType<typeof userEvent.setup>;

const setAuthStoreState = (state: any) => {
  mockUseAuthStore.mockImplementation((selector?: (store: any) => unknown) =>
    selector ? selector(state) : state
  );
};

describe('SignInPage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    user = userEvent.setup();
    Object.assign(mockUseAuthStore, { getState: jest.fn().mockReturnValue({ user: null }) });
  });

  it('signs in successfully and redirects', async () => {
    const signIn = jest.fn().mockResolvedValue(undefined);
    setAuthStoreState({ signIn });
    const replace = jest.fn();
    mockUseRouter.mockReturnValue({ replace });

    render(<SignInPage />);

    await user.type(screen.getByPlaceholderText('sofia@ejemplo.com'), 'user@example.com');
    await user.type(screen.getByPlaceholderText('••••••••'), 'password123');
    await user.click(screen.getByRole('button', { name: /Entrar/i }));

    await waitFor(() => {
      expect(signIn).toHaveBeenCalledWith({ email: 'user@example.com', password: 'password123', captcha_token: undefined });
    });
    expect(replace).toHaveBeenCalledWith('/orders');
  });

  it('shows an error when sign in fails', async () => {
    const signIn = jest.fn().mockRejectedValue({ response: { data: { error: 'Invalid' } } });
    setAuthStoreState({ signIn });
    mockUseRouter.mockReturnValue({ replace: jest.fn() });

    render(<SignInPage />);

    await user.type(screen.getByPlaceholderText('sofia@ejemplo.com'), 'user@example.com');
    await user.type(screen.getByPlaceholderText('••••••••'), 'password123');
    await user.click(screen.getByRole('button', { name: /Entrar/i }));

    expect(await screen.findByText('Invalid')).toBeInTheDocument();
  });

  it('shows default error when sign in fails without response', async () => {
    const signIn = jest.fn().mockRejectedValue(new Error('boom'));
    setAuthStoreState({ signIn });
    mockUseRouter.mockReturnValue({ replace: jest.fn() });

    render(<SignInPage />);

    await user.type(screen.getByPlaceholderText('sofia@ejemplo.com'), 'user@example.com');
    await user.type(screen.getByPlaceholderText('••••••••'), 'password123');
    await user.click(screen.getByRole('button', { name: /Entrar/i }));

    expect(await screen.findByText('Correo o contraseña incorrectos')).toBeInTheDocument();
  });

  it('shows default error when sign in error payload is missing', async () => {
    const signIn = jest.fn().mockRejectedValue({ response: { data: null } });
    setAuthStoreState({ signIn });
    mockUseRouter.mockReturnValue({ replace: jest.fn() });

    render(<SignInPage />);

    await user.type(screen.getByPlaceholderText('sofia@ejemplo.com'), 'user@example.com');
    await user.type(screen.getByPlaceholderText('••••••••'), 'password123');
    await user.click(screen.getByRole('button', { name: /Entrar/i }));

    expect(await screen.findByText('Correo o contraseña incorrectos')).toBeInTheDocument();
  });

  it('blames the captcha, not the password, when the server rejects the captcha', async () => {
    const signIn = jest.fn().mockRejectedValue({
      response: { data: { captcha_token: ['La verificación reCAPTCHA falló.'] } },
    });
    setAuthStoreState({ signIn });
    mockUseRouter.mockReturnValue({ replace: jest.fn() });

    render(<SignInPage />);

    await user.type(screen.getByPlaceholderText('sofia@ejemplo.com'), 'user@example.com');
    await user.type(screen.getByPlaceholderText('••••••••'), 'password123');
    await user.click(screen.getByRole('button', { name: /Entrar/i }));

    // Bug it catches: telling someone who typed the right password that it is wrong.
    expect(await screen.findByText(/No pudimos comprobar el captcha/)).toBeInTheDocument();
    expect(screen.queryByText('Correo o contraseña incorrectos')).not.toBeInTheDocument();
  });

  it('brings the captcha back when its key had not loaded', async () => {
    mockApiGet
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ data: { site_key: 'test-site-key' } });
    const signIn = jest.fn().mockRejectedValue({
      response: { data: { captcha_token: ['La verificación reCAPTCHA falló.'] } },
    });
    setAuthStoreState({ signIn });
    mockUseRouter.mockReturnValue({ replace: jest.fn() });

    render(<SignInPage />);

    await user.type(screen.getByPlaceholderText('sofia@ejemplo.com'), 'user@example.com');
    await user.type(screen.getByPlaceholderText('••••••••'), 'password123');
    await user.click(screen.getByRole('button', { name: /Entrar/i }));

    // Bug it catches: a page left without captcha, where nobody can sign in until it is reloaded.
    expect(await screen.findByTestId('mock-recaptcha')).toHaveAttribute('data-sitekey', 'test-site-key');
  });

  it('says what to do when the captcha is pending and cannot be seen', async () => {
    mockApiGet.mockResolvedValueOnce({ data: { site_key: 'test-site-key' } });
    setAuthStoreState({ signIn: jest.fn() });
    mockUseRouter.mockReturnValue({ replace: jest.fn() });

    render(<SignInPage />);

    expect(await screen.findByTestId('mock-recaptcha')).toHaveAttribute('data-sitekey', 'test-site-key');
    await user.type(screen.getByPlaceholderText('sofia@ejemplo.com'), 'user@example.com');
    await user.type(screen.getByPlaceholderText('••••••••'), 'password123');
    await user.click(screen.getByRole('button', { name: /Entrar/i }));

    // Bug it catches: asking to complete a captcha that an ad blocker hides, with no way out.
    expect(
      await screen.findByText(
        'Por favor completa el captcha. Si no lo ves, recarga la página o desactiva el bloqueador de anuncios.',
      ),
    ).toBeInTheDocument();
  });
});
