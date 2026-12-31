import { describe, it, expect, beforeEach } from '@jest/globals'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Suspense } from 'react'

jest.mock('next/navigation', () => ({
  useRouter: jest.fn(),
  useSearchParams: jest.fn(),
}))

jest.mock('@/lib/services/paymentService', () => ({
  paymentService: {
    getInfo: jest.fn(),
    getAcceptanceTokens: jest.fn(),
    getPseBanks: jest.fn(),
    processCard: jest.fn(),
    processNequi: jest.fn(),
    processPse: jest.fn(),
    processBancolombia: jest.fn(),
    tokenizeCard: jest.fn(),
    pollStatus: jest.fn(),
    checkStatus: jest.fn(),
  },
}))

import { useRouter, useSearchParams } from 'next/navigation'
import { paymentService } from '@/lib/services/paymentService'
import PaymentPage from '../page'

const mockUseSearchParams = useSearchParams as unknown as jest.Mock
const mockUseRouter = useRouter as unknown as jest.Mock
const mockGetInfo = paymentService.getInfo as jest.Mock
const mockGetAcceptanceTokens = paymentService.getAcceptanceTokens as jest.Mock
const mockGetPseBanks = paymentService.getPseBanks as jest.Mock
const mockProcessNequi = paymentService.processNequi as jest.Mock

const mockPaymentInfo = {
  order_number: 'ORD-001',
  reference: 'REF-001',
  amount_in_cents: 12800000,
  currency: 'COP',
  total_amount: 128000,
  deposit_amount: 64000,
  balance_amount: 64000,
  customer_name: 'Ana García',
  customer_email: 'ana@test.com',
  customer_phone: '3001234567',
  status: 'pending',
}

describe('PaymentPage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockUseRouter.mockReturnValue({ push: jest.fn(), replace: jest.fn() })
    mockUseSearchParams.mockReturnValue({ get: (key: string) => key === 'order' ? 'ORD-001' : null })
    mockGetInfo.mockResolvedValue(mockPaymentInfo)
    mockGetAcceptanceTokens.mockResolvedValue({
      acceptance_token: 'tok-acc',
      acceptance_permalink: 'https://wompi.co/terms',
      personal_auth_token: 'tok-personal',
      personal_auth_permalink: 'https://wompi.co/personal-data',
    })
    mockGetPseBanks.mockResolvedValue([])
  })

  it('renders payment method selector after order info loads', async () => {
    render(<Suspense fallback={null}><PaymentPage /></Suspense>)
    await waitFor(() => {
      expect(screen.getByText('ORD-001')).toBeInTheDocument()
    })
  })

  it('says what to check, and lets the buyer pay again, when Wompi refuses the Nequi number', async () => {
    // Fails if the buyer is left with a technical error, or with the pay button off.
    const user = userEvent.setup()
    ;(paymentService.processNequi as jest.Mock).mockRejectedValueOnce({
      response: {
        status: 502,
        data: {
          detail: 'Error procesando el pago. Por favor intenta de nuevo.',
          wompi_detail: "INPUT_VALIDATION_ERROR | {'payment_method': ['is invalid']}",
        },
      },
    })
    render(<Suspense fallback={null}><PaymentPage /></Suspense>)

    await user.click(await screen.findByRole('button', { name: /Nequi/i }))
    await user.click(screen.getByRole('button', { name: /^Pagar/ }))

    expect(
      await screen.findByText('Wompi no aceptó el pago. Revisa tu número de celular Nequi, o intenta con otro método.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Pagar/ })).toBeEnabled()
  })

  it('links the two texts that the buyer accepts by paying', async () => {
    // Fails if the buyer accepts the use of their personal data without being able to read that text.
    render(<Suspense fallback={null}><PaymentPage /></Suspense>)

    const terms = await screen.findByRole('link', { name: 'términos y condiciones de Wompi' })
    const personalData = screen.getByRole('link', { name: 'autorización para el tratamiento de tus datos personales' })

    expect(terms).toHaveAttribute('href', 'https://wompi.co/terms')
    expect(personalData).toHaveAttribute('href', 'https://wompi.co/personal-data')
    expect(terms.parentElement).toHaveTextContent(
      'Al pagar aceptas los términos y condiciones de Wompi y su autorización para el tratamiento de tus datos personales',
    )
  })

  it.each([
    { missing: 'terms', addresses: { acceptance_permalink: '', personal_auth_permalink: 'https://wompi.co/personal-data' }, linked: 'autorización para el tratamiento de tus datos personales', plain: 'términos y condiciones de Wompi' },
    { missing: 'authorization', addresses: { acceptance_permalink: 'https://wompi.co/terms', personal_auth_permalink: '' }, linked: 'términos y condiciones de Wompi', plain: 'autorización para el tratamiento de tus datos personales' },
  ])('names both texts when the address of the $missing did not come', async ({ addresses, linked, plain }) => {
    // Fails if the buyer accepts a text that the page does not name, or if a missing address becomes a link to the same page.
    mockGetAcceptanceTokens.mockResolvedValue({ acceptance_token: 'tok-acc', personal_auth_token: 'tok-personal', ...addresses })
    render(<Suspense fallback={null}><PaymentPage /></Suspense>)

    const link = await screen.findByRole('link', { name: linked })

    expect(link.parentElement).toHaveTextContent(
      'Al pagar aceptas los términos y condiciones de Wompi y su autorización para el tratamiento de tus datos personales',
    )
    expect(screen.queryByRole('link', { name: plain })).not.toBeInTheDocument()
  })

  it('renders Wompi security text', async () => {
    render(<Suspense fallback={null}><PaymentPage /></Suspense>)
    expect(await screen.findByText(/Pago seguro · Wompi/i)).toBeInTheDocument()
  })

  it.each([
    { label: 'Pago completo', charged: '$115.200', amounts: { payment_mode: 'full', amount_paid_now: 115200, balance_amount: 0 } },
    { label: 'Abono', charged: '$38.400', amounts: { payment_mode: 'deposit', amount_paid_now: 38400, deposit_amount: 38400, balance_amount: 89600 } },
  ])('announces the charge as $label', async ({ label, charged, amounts }) => {
    // Fails if someone who pays everything reads that it is half of the order, or a 30% deposit is announced as 50%.
    mockGetInfo.mockResolvedValue({ ...mockPaymentInfo, ...amounts })
    render(<Suspense fallback={null}><PaymentPage /></Suspense>)

    expect((await screen.findByText(label)).parentElement).toHaveTextContent(`${label}${charged}`)
  })

  it.each([
    { payment: 'a deposit', amounts: { payment_mode: 'deposit', amount_paid_now: 100000, balance_amount: 115000 }, total: 'Total del pedido: $215.000 (con envío)' },
    { payment: 'a full payment', amounts: { payment_mode: 'full', amount_paid_now: 205000, balance_amount: 0 }, total: 'Total del pedido: $205.000 (con envío)' },
  ])('shows a total that adds up when the customer makes $payment', async ({ amounts, total }) => {
    // Fails if the total leaves out the shipping or the discount, and does not match what the customer pays.
    mockGetInfo.mockResolvedValue({
      ...mockPaymentInfo, total_amount: 200000, deposit_amount: 100000, shipping_amount: 15000, ...amounts,
    })
    render(<Suspense fallback={null}><PaymentPage /></Suspense>)

    expect(await screen.findByText(/Total del pedido/)).toHaveTextContent(total)
  })

  it('offers only NIT as document type for a legal entity in PSE', async () => {
    const user = userEvent.setup()
    render(<Suspense fallback={null}><PaymentPage /></Suspense>)
    await waitFor(() => expect(screen.getByText('ORD-001')).toBeInTheDocument())

    await user.click(screen.getByRole('button', { name: /PSE/i }))
    await user.click(screen.getByRole('button', { name: 'Jurídica' }))

    expect(screen.getByRole('option', { name: 'NIT' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'CC' })).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'CE' })).not.toBeInTheDocument()
  })

  it('says that it is not possible to pay yet, and sends no payment, when Wompi does not answer', async () => {
    // Fails if the buyer is not told to wait, or if a charge goes out without its permissions.
    const notice =
      'Wompi no responde en este momento y todavía no se puede pagar. Tu pedido está guardado: espera unos minutos y recarga la página.'
    mockGetAcceptanceTokens.mockRejectedValue({ response: { status: 502 } })
    const user = userEvent.setup()
    render(<Suspense fallback={null}><PaymentPage /></Suspense>)
    expect(await screen.findByText(notice)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Nequi/i }))
    await user.click(screen.getByRole('button', { name: /^Pagar/ }))

    expect(screen.getByText(notice)).toBeInTheDocument()
    expect(paymentService.processNequi).toHaveBeenCalledTimes(0)
  })

  it('offers CC and CE as document types for a natural person in PSE', async () => {
    const user = userEvent.setup()
    render(<Suspense fallback={null}><PaymentPage /></Suspense>)
    await waitFor(() => expect(screen.getByText('ORD-001')).toBeInTheDocument())

    await user.click(screen.getByRole('button', { name: /PSE/i }))

    expect(screen.getByRole('option', { name: 'CC' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'CE' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'NIT' })).not.toBeInTheDocument()
  })

  it.each([
    { failure: 'an empty list', answer: () => Promise.resolve([]) },
    { failure: 'a lost connection', answer: () => Promise.reject(new Error('Network Error')) },
  ])('loads the PSE banks on a second try after $failure', async ({ answer }) => {
    // Fails if someone who wants to pay with PSE is left with an empty bank list and no way to ask for it again.
    mockGetPseBanks.mockImplementationOnce(answer).mockResolvedValueOnce([
      { financial_institution_code: '1007', financial_institution_name: 'Bancolombia' },
    ])
    const user = userEvent.setup()
    render(<Suspense fallback={null}><PaymentPage /></Suspense>)

    await user.click(await screen.findByRole('button', { name: /PSE/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos cargar los bancos.')

    await user.click(screen.getByRole('button', { name: 'Intentar de nuevo' }))

    expect(await screen.findByRole('option', { name: 'Bancolombia' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('keeps the PSE banks when a slower, empty answer arrives after them', async () => {
    // Fails if the banks someone is choosing from disappear because an older request came back empty.
    let answerSlowRequest: (list: unknown[]) => void = () => {}
    mockGetPseBanks
      .mockImplementationOnce(() => new Promise((resolve) => { answerSlowRequest = resolve }))
      .mockResolvedValueOnce([{ financial_institution_code: '1007', financial_institution_name: 'Bancolombia' }])
    const user = userEvent.setup()
    render(<Suspense fallback={null}><PaymentPage /></Suspense>)

    await user.click(await screen.findByRole('button', { name: /PSE/i }))
    await user.click(screen.getByRole('button', { name: /Nequi/i }))
    await user.click(screen.getByRole('button', { name: /PSE/i }))
    await screen.findByRole('option', { name: 'Bancolombia' })
    await act(async () => { answerSlowRequest([]) })

    expect(screen.getByRole('option', { name: 'Bancolombia' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows recovery without loading Wompi when order access is rejected', async () => {
    // Fails if a private payment page contacts Wompi before its order access is verified.
    mockGetInfo.mockRejectedValue({ response: { status: 403, data: { code: 'order_access_required' } } })

    render(<Suspense fallback={null}><PaymentPage /></Suspense>)

    expect(await screen.findByTestId('order-access-recovery')).toBeInTheDocument()
    // quality: allow-mock-only (there is no public UI for a Wompi bootstrap request)
    expect(mockGetAcceptanceTokens).not.toHaveBeenCalled()
  })

  describe('after a payment is accepted', () => {
    const payWithNequi = async () => {
      const user = userEvent.setup()
      const push = jest.fn()
      mockUseRouter.mockReturnValue({ push, replace: jest.fn() })
      mockProcessNequi.mockResolvedValue({ status: 'PENDING', redirect_url: '', wompi_id: 'wompi-nequi-1' })
      render(<Suspense fallback={null}><PaymentPage /></Suspense>)

      await user.click(await screen.findByRole('button', { name: /Nequi/i }))
      await user.click(screen.getByRole('button', { name: /^Pagar/ }))
      await waitFor(() => expect(push).toHaveBeenCalledWith('/order-confirmed?order=ORD-001'))
      // Let the page settle: the next one has been requested and has not opened yet.
      await act(async () => {})
    }

    it('keeps the pay button off while the next page opens', async () => {
      // Fails if another tap on a slow phone can start a second payment.
      await payWithNequi()

      expect(screen.getByRole('button', { name: 'Procesando...' })).toBeDisabled()
    })

    it('turns the pay button on again when the browser restores the page', async () => {
      // Fails if going back from the bank leaves the customer unable to pay.
      await payWithNequi()
      const restored = new Event('pageshow')
      Object.defineProperty(restored, 'persisted', { value: true })

      act(() => {
        window.dispatchEvent(restored)
      })

      expect(screen.getByRole('button', { name: /^Pagar/ })).toBeEnabled()
    })
  })
})
