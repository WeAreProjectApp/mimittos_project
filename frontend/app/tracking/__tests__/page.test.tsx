import { describe, it, expect, beforeEach } from '@jest/globals'
import { render, screen } from '@testing-library/react'
import { Suspense } from 'react'

jest.mock('next/navigation', () => ({
  useSearchParams: jest.fn(),
  useRouter: jest.fn(() => ({ push: jest.fn() })),
}))

jest.mock('@/lib/services/orderService', () => ({
  orderService: { trackOrder: jest.fn() },
}))

import { useSearchParams } from 'next/navigation'
import { orderService } from '@/lib/services/orderService'
import TrackingPage from '../page'

const mockUseSearchParams = useSearchParams as unknown as jest.Mock

const trackedOrder = {
  order_number: 'MMT-20260420-T001',
  status: 'in_production',
  tracking_number: '',
  shipping_carrier: '',
  created_at: '2026-04-20T15:00:00Z',
  updated_at: '2026-04-21T15:00:00Z',
  payment_status: 'approved',
  checkout_url: '',
  customer_name: 'Test Buyer',
  customer_phone: '',
  address: 'Test address',
  city: 'Bogotá',
  department: 'Cundinamarca',
  postal_code: '',
  items: [],
}

describe('TrackingPage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockUseSearchParams.mockReturnValue({ get: () => null })
  })

  it('renders the tracking search input', () => {
    render(<Suspense fallback={null}><TrackingPage /></Suspense>)
    expect(screen.getByPlaceholderText(/PELUCH-20260420-XXXX/i)).toBeInTheDocument()
  })

  const openOrder = (state: { status: string; payment_status: string; checkout_url?: string }) => {
    mockUseSearchParams.mockReturnValue({ get: (key: string) => key === 'order' ? 'ORD-UNPAID' : null })
    ;(orderService.trackOrder as jest.Mock).mockResolvedValue({
      order_number: 'ORD-UNPAID',
      tracking_number: '',
      shipping_carrier: '',
      checkout_url: '',
      created_at: '2026-04-20T15:00:00Z',
      updated_at: '2026-04-21T15:00:00Z',
      customer_name: 'Test Buyer',
      address: 'Test address',
      city: 'Bogotá',
      department: 'Cundinamarca',
      items: [],
      ...state,
    })
    render(<Suspense fallback={null}><TrackingPage /></Suspense>)
  }

  // The statuses are the ones that the server sends, in lower case.
  it.each([
    { payment: 'has not arrived', state: { status: 'pending_payment', payment_status: 'pending' }, notice: 'Tu pago aún no ha sido confirmado.' },
    { payment: 'was rejected', state: { status: 'cancelled', payment_status: 'declined' }, notice: 'Tu método de pago fue rechazado. Intenta con otro método o contacta a tu banco.' },
    { payment: 'failed', state: { status: 'cancelled', payment_status: 'error' }, notice: 'Ocurrió un error al procesar tu pago. Por favor intenta de nuevo.' },
  ])('says that the payment $payment', async ({ state, notice }) => {
    // Fails if the customer looks the order up and nothing says that it was not paid.
    openOrder(state)

    expect(await screen.findByText(notice)).toBeInTheDocument()
  })

  it.each([
    { payment: 'has not arrived', payment_status: 'pending', link: 'Pagar ahora' },
    { payment: 'was rejected', payment_status: 'declined', link: 'Intentar de nuevo' },
    { payment: 'was voided', payment_status: 'voided', link: 'Intentar de nuevo' },
    { payment: 'failed', payment_status: 'error', link: 'Intentar de nuevo' },
  ])('leads to pay an open order whose payment $payment', async ({ payment_status, link }) => {
    // Fails if the customer reads that the order is not paid, and finds no way to pay it.
    openOrder({ status: 'pending_payment', payment_status })

    expect(await screen.findByRole('link', { name: link })).toHaveAttribute('href', '/payment?order=ORD-UNPAID')
  })

  it('says whether to wait or to pay while the payment has not arrived', async () => {
    // Fails if the customer reads that the order is not paid, and not what to do about it.
    openOrder({ status: 'pending_payment', payment_status: 'pending' })

    expect(
      await screen.findByText('Si ya pagaste, espera unos minutos: te avisamos por correo. Si no, puedes pagarlo ahora.'),
    ).toBeInTheDocument()
  })

  it('does not call rejected the payment of an order in production', async () => {
    // Fails if someone who paid by transfer, after a declined card, reads that nothing was paid.
    openOrder({ status: 'in_production', payment_status: 'declined' })

    expect(await screen.findByText('ORD-UNPAID', { selector: 'h3' })).toBeInTheDocument()
    expect(screen.queryByText('Pago rechazado')).not.toBeInTheDocument()
  })

  it('does not offer to pay a cancelled order', async () => {
    // Fails if an old payment link charges someone for an order that nobody will make.
    openOrder({ status: 'cancelled', payment_status: 'declined', checkout_url: 'https://checkout.wompi.co/l/old' })

    expect(await screen.findByText('Este pedido fue cancelado.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Intentar de nuevo' })).not.toBeInTheDocument()
  })

  it('renders the Seguimiento section heading', () => {
    render(<Suspense fallback={null}><TrackingPage /></Suspense>)
    expect(screen.getByText('Seguimiento')).toBeInTheDocument()
  })

  it('confirms the payment without calling it a deposit', async () => {
    // Fails if someone who paid everything reads that only a deposit arrived.
    mockUseSearchParams.mockReturnValue({ get: (key: string) => key === 'order' ? 'ORD-TRACKING' : null })
    ;(orderService.trackOrder as jest.Mock).mockResolvedValue({
      order_number: 'ORD-TRACKING',
      status: 'payment_confirmed',
      payment_status: 'approved',
      tracking_number: '',
      shipping_carrier: '',
      checkout_url: '',
      created_at: '2026-04-20T15:00:00Z',
      updated_at: '2026-04-21T15:00:00Z',
      customer_name: 'Test Buyer',
      address: 'Test address',
      city: 'Bogotá',
      department: 'Cundinamarca',
      items: [],
    })

    render(<Suspense fallback={null}><TrackingPage /></Suspense>)

    expect(await screen.findByText('El pago fue procesado exitosamente.')).toBeInTheDocument()
    expect(screen.getByText('Ya tenemos tu pedido.')).toBeInTheDocument()
  })

  it('shows access recovery after a protected tracking lookup is rejected', async () => {
    // Fails if tracking leaves a guest at a generic failure instead of code recovery.
    mockUseSearchParams.mockReturnValue({ get: (key: string) => key === 'order' ? 'ORD-TRACKING' : null })
    ;(orderService.trackOrder as jest.Mock).mockRejectedValue({ response: { status: 403, data: { code: 'order_access_required' } } })

    render(<Suspense fallback={null}><TrackingPage /></Suspense>)

    expect(await screen.findByTestId('order-access-recovery')).toBeInTheDocument()
  })

  it('opens the store WhatsApp chat from the order help button', async () => {
    // Fails if the help button points to any number other than the store's.
    mockUseSearchParams.mockReturnValue({ get: (key: string) => key === 'order' ? trackedOrder.order_number : null })
    ;(orderService.trackOrder as jest.Mock).mockResolvedValue(trackedOrder)

    render(<Suspense fallback={null}><TrackingPage /></Suspense>)

    const helpButton = await screen.findByRole('link', { name: 'Escribir por WhatsApp' })
    expect(helpButton).toHaveAttribute('href', 'https://wa.me/573244790777')
  })
})
