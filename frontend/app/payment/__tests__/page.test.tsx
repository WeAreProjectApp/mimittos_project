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
    })
    mockGetPseBanks.mockResolvedValue([])
  })

  it('renders payment method selector after order info loads', async () => {
    render(<Suspense fallback={null}><PaymentPage /></Suspense>)
    await waitFor(() => {
      expect(screen.getByText('ORD-001')).toBeInTheDocument()
    })
  })

  it('renders Wompi security text', async () => {
    render(<Suspense fallback={null}><PaymentPage /></Suspense>)
    expect(await screen.findByText(/Pago seguro · Wompi/i)).toBeInTheDocument()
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
})
