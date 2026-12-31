import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import SignUpPage from '../page';
import { useAuthStore } from '../../../lib/stores/authStore';
import { api } from '../../../lib/services/http';
import { keepSignUpEmail, takeSignUpEmail } from '../../../lib/utils/signUpEmail';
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

const setAuthStoreState = (state: any) => {
  mockUseAuthStore.mockImplementation((selector?: (store: any) => unknown) =>
    selector ? selector(state) : state
  );
};

const acceptTerms = () => {
  const termsCheckbox = screen.getByText(/Términos y Condiciones/i).closest('label')!.firstElementChild as HTMLElement;
  fireEvent.click(termsCheckbox);
};

// Each second schedules the next one, so they pass one by one.
const waitOutCooldown = async () => {
  for (let second = 0; second < 60; second += 1) {
    await act(async () => { jest.advanceTimersByTime(1_000); });
  }
};

describe('SignUpPage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('opens with the email kept by the order confirmation, and forgets it', async () => {
    // Fails if a guest has to type the email of the order again, or if it stays in the tab.
    setAuthStoreState({ signUp: jest.fn() });
    mockUseRouter.mockReturnValue({ replace: jest.fn() });
    keepSignUpEmail('maria@example.com');

    render(<SignUpPage />);

    expect(await screen.findByDisplayValue('maria@example.com')).toBeInTheDocument();
    expect(takeSignUpEmail()).toBe('');
  });

  it('opens with an empty email when the browser blocks the storage of the tab', () => {
    // Fails if whoever blocks storage gets an error page instead of the form.
    setAuthStoreState({ signUp: jest.fn() });
    mockUseRouter.mockReturnValue({ replace: jest.fn() });
    const blocked = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });

    try {
      render(<SignUpPage />);

      expect(screen.getByPlaceholderText('sofia@ejemplo.com')).toHaveValue('');
    } finally {
      blocked.mockRestore();
    }
  });

  it('shows error when passwords do not match', async () => {
    // quality: allow-mock-only (client validation must block sign-up when passwords differ)
    const signUp = jest.fn();
    setAuthStoreState({ signUp });
    mockUseRouter.mockReturnValue({ replace: jest.fn() });

    render(<SignUpPage />);

    fireEvent.change(screen.getByPlaceholderText('Sofía'), { target: { value: 'Test' } });
    fireEvent.change(screen.getByPlaceholderText('Martínez'), { target: { value: 'User' } });
    fireEvent.change(screen.getByPlaceholderText('sofia@ejemplo.com'), { target: { value: 'user@example.com' } });
    fireEvent.change(screen.getByPlaceholderText('Mínimo 8 caracteres'), { target: { value: 'password123' } });
    fireEvent.change(screen.getByPlaceholderText('Repite la contraseña'), { target: { value: 'password456' } });
    fireEvent.click(screen.getByRole('button', { name: /Crear mi cuenta/i }));

    expect(await screen.findByText('Las contraseñas no coinciden')).toBeInTheDocument();
    expect(signUp).not.toHaveBeenCalled();
  });

  it('shows error when password is too short', async () => {
    // quality: allow-mock-only (client validation must block sign-up when the password is too short)
    const signUp = jest.fn();
    setAuthStoreState({ signUp });
    mockUseRouter.mockReturnValue({ replace: jest.fn() });

    render(<SignUpPage />);

    fireEvent.change(screen.getByPlaceholderText('sofia@ejemplo.com'), { target: { value: 'user@example.com' } });
    fireEvent.change(screen.getByPlaceholderText('Mínimo 8 caracteres'), { target: { value: 'short' } });
    fireEvent.change(screen.getByPlaceholderText('Repite la contraseña'), { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: /Crear mi cuenta/i }));

    expect(await screen.findByText('La contraseña debe tener al menos 8 caracteres')).toBeInTheDocument();
    expect(signUp).not.toHaveBeenCalled();
  });

  it('verifies registration with the password chosen in the form', async () => {
    const signUp = jest.fn().mockResolvedValue({ email: 'user@example.com' });
    const verifyRegistration = jest.fn().mockResolvedValue(undefined);
    setAuthStoreState({ signUp, verifyRegistration, resendVerification: jest.fn() });
    const replace = jest.fn();
    mockUseRouter.mockReturnValue({ replace });

    render(<SignUpPage />);

    fireEvent.change(screen.getByPlaceholderText('Sofía'), { target: { value: 'Test' } });
    fireEvent.change(screen.getByPlaceholderText('Martínez'), { target: { value: 'User' } });
    fireEvent.change(screen.getByPlaceholderText('sofia@ejemplo.com'), { target: { value: 'user@example.com' } });
    fireEvent.change(screen.getByPlaceholderText('Mínimo 8 caracteres'), { target: { value: 'password123' } });
    fireEvent.change(screen.getByPlaceholderText('Repite la contraseña'), { target: { value: 'password123' } });
    acceptTerms();
    fireEvent.click(screen.getByRole('button', { name: /Crear mi cuenta/i }));

    await waitFor(() => {
      expect(signUp).toHaveBeenCalledWith({
        email: 'user@example.com',
        password: 'password123',
        first_name: 'Test',
        last_name: 'User',
        captcha_token: undefined,
      });
    });

    expect(await screen.findByPlaceholderText('000000')).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('000000'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /Activar mi cuenta/i }));

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/orders'));
    expect(verifyRegistration).toHaveBeenCalledWith({
      email: 'user@example.com', code: '123456', new_password: 'password123',
    });
  });

  it('shows an error when sign up fails', async () => {
    const signUp = jest.fn().mockRejectedValue({ response: { data: { error: 'Registration failed' } } });
    setAuthStoreState({ signUp });
    mockUseRouter.mockReturnValue({ replace: jest.fn() });

    render(<SignUpPage />);

    fireEvent.change(screen.getByPlaceholderText('sofia@ejemplo.com'), { target: { value: 'user@example.com' } });
    fireEvent.change(screen.getByPlaceholderText('Mínimo 8 caracteres'), { target: { value: 'password123' } });
    fireEvent.change(screen.getByPlaceholderText('Repite la contraseña'), { target: { value: 'password123' } });
    acceptTerms();
    fireEvent.click(screen.getByRole('button', { name: /Crear mi cuenta/i }));

    expect(await screen.findByText('Registration failed')).toBeInTheDocument();
  });

  it.each([
    { reason: 'the limit of codes', failure: { response: { data: { error: 'Has alcanzado el límite de intentos o envíos.' } } }, message: 'Has alcanzado el límite de intentos o envíos.' },
    { reason: 'a lost connection', failure: new Error('Network Error'), message: 'No pudimos reenviar el código. Intenta de nuevo.' },
  ])('says that no other code was sent because of $reason', async ({ failure, message }) => {
    // Fails if someone keeps waiting for a code that was never sent, or if impatient taps use up the allowed ones.
    jest.useFakeTimers();
    setAuthStoreState({
      signUp: jest.fn().mockResolvedValue({ email: 'user@example.com' }),
      resendVerification: jest.fn().mockRejectedValue(failure),
    });
    mockUseRouter.mockReturnValue({ replace: jest.fn() });
    render(<SignUpPage />);
    fireEvent.change(screen.getByPlaceholderText('sofia@ejemplo.com'), { target: { value: 'user@example.com' } });
    fireEvent.change(screen.getByPlaceholderText('Mínimo 8 caracteres'), { target: { value: 'password123' } });
    fireEvent.change(screen.getByPlaceholderText('Repite la contraseña'), { target: { value: 'password123' } });
    acceptTerms();
    fireEvent.click(screen.getByRole('button', { name: /Crear mi cuenta/i }));
    await screen.findByPlaceholderText('000000');
    await waitOutCooldown();

    const resend = screen.getByRole('button', { name: 'Reenviar código' });
    fireEvent.click(resend);
    expect(resend).toBeDisabled();

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(resend).toBeEnabled();
  });

  it('shows default error when sign up error payload is missing', async () => {
    const signUp = jest.fn().mockRejectedValue({ response: { data: null } });
    setAuthStoreState({ signUp });
    mockUseRouter.mockReturnValue({ replace: jest.fn() });

    render(<SignUpPage />);

    fireEvent.change(screen.getByPlaceholderText('sofia@ejemplo.com'), { target: { value: 'user@example.com' } });
    fireEvent.change(screen.getByPlaceholderText('Mínimo 8 caracteres'), { target: { value: 'password123' } });
    fireEvent.change(screen.getByPlaceholderText('Repite la contraseña'), { target: { value: 'password123' } });
    acceptTerms();
    fireEvent.click(screen.getByRole('button', { name: /Crear mi cuenta/i }));

    expect(await screen.findByText('Error al crear la cuenta')).toBeInTheDocument();
  });

  it('blames the captcha when the server rejects it on sign up', async () => {
    const signUp = jest.fn().mockRejectedValue({
      response: { data: { captcha_token: ['La verificación reCAPTCHA falló.'] } },
    });
    setAuthStoreState({ signUp });
    mockUseRouter.mockReturnValue({ replace: jest.fn() });

    render(<SignUpPage />);

    fireEvent.change(screen.getByPlaceholderText('sofia@ejemplo.com'), { target: { value: 'user@example.com' } });
    fireEvent.change(screen.getByPlaceholderText('Mínimo 8 caracteres'), { target: { value: 'password123' } });
    fireEvent.change(screen.getByPlaceholderText('Repite la contraseña'), { target: { value: 'password123' } });
    acceptTerms();
    fireEvent.click(screen.getByRole('button', { name: /Crear mi cuenta/i }));

    // Bug it catches: a sign-up that fails without saying that the captcha is the reason.
    expect(await screen.findByText(/No pudimos comprobar el captcha/)).toBeInTheDocument();
    expect(screen.queryByText('Error al crear la cuenta')).not.toBeInTheDocument();
  });

  it('brings the sign-up captcha back when its key had not loaded', async () => {
    mockApiGet
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ data: { site_key: 'test-site-key' } });
    const signUp = jest.fn().mockRejectedValue({
      response: { data: { captcha_token: ['La verificación reCAPTCHA falló.'] } },
    });
    setAuthStoreState({ signUp });
    mockUseRouter.mockReturnValue({ replace: jest.fn() });

    render(<SignUpPage />);

    fireEvent.change(screen.getByPlaceholderText('sofia@ejemplo.com'), { target: { value: 'user@example.com' } });
    fireEvent.change(screen.getByPlaceholderText('Mínimo 8 caracteres'), { target: { value: 'password123' } });
    fireEvent.change(screen.getByPlaceholderText('Repite la contraseña'), { target: { value: 'password123' } });
    acceptTerms();
    fireEvent.click(screen.getByRole('button', { name: /Crear mi cuenta/i }));

    // Bug it catches: a page left without captcha, where nobody can sign up until it is reloaded.
    expect(await screen.findByTestId('mock-recaptcha')).toHaveAttribute('data-sitekey', 'test-site-key');
  });

  it('says what to do when the sign-up captcha is pending and cannot be seen', async () => {
    mockApiGet.mockResolvedValueOnce({ data: { site_key: 'test-site-key' } });
    setAuthStoreState({ signUp: jest.fn() });
    mockUseRouter.mockReturnValue({ replace: jest.fn() });

    render(<SignUpPage />);

    expect(await screen.findByTestId('mock-recaptcha')).toHaveAttribute('data-sitekey', 'test-site-key');
    fireEvent.change(screen.getByPlaceholderText('sofia@ejemplo.com'), { target: { value: 'user@example.com' } });
    fireEvent.change(screen.getByPlaceholderText('Mínimo 8 caracteres'), { target: { value: 'password123' } });
    fireEvent.change(screen.getByPlaceholderText('Repite la contraseña'), { target: { value: 'password123' } });
    acceptTerms();
    fireEvent.click(screen.getByRole('button', { name: /Crear mi cuenta/i }));

    // Bug it catches: asking to complete a captcha that an ad blocker hides, with no way out.
    expect(
      await screen.findByText(
        'Por favor completa el captcha. Si no lo ves, recarga la página o desactiva el bloqueador de anuncios.',
      ),
    ).toBeInTheDocument();
  });
});
