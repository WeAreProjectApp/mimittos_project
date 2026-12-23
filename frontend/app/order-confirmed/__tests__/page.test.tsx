import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Suspense, type ComponentType } from 'react'

jest.mock('next/navigation', () => ({ __esModule: true, useSearchParams: jest.fn() }))
import { paymentService, type PaymentInfo } from '@/lib/services/paymentService'
import { useCartStore } from '@/lib/stores/cartStore'
import { takeSignUpEmail } from '@/lib/utils/signUpEmail'

let OrderConfirmedPage: ComponentType

const mockGetInfo = jest.spyOn(paymentService, 'getInfo')
const mockCheckStatus = jest.spyOn(paymentService, 'checkStatus')
const mockedNavigation = jest.requireMock('next/navigation') as { useSearchParams: jest.Mock }
const originalClearCart = useCartStore.getState().clearCart
const paymentInfo: PaymentInfo = {
  order_number: 'ORD-001', reference: 'REF-001', amount_in_cents: 12800000, currency: 'COP',
  total_amount: 128000, deposit_amount: 64000, balance_amount: 64000, shipping_amount: 0,
  discount_amount: 0, payment_mode: 'deposit', amount_paid_now: 64000, customer_name: 'Ana García',
  customer_email: 'buyer@example.com', customer_phone: '3001234567', status: 'pending',
}

describe('OrderConfirmedPage', () => {
  beforeAll(async () => {
    OrderConfirmedPage = (await import('../page')).default
  })

  beforeEach(() => {
    jest.clearAllMocks()
    mockedNavigation.useSearchParams.mockReturnValue({ get: (key: string) => ({ order: 'ORD-001', confirmed: '1', guest: '0' }[key] ?? null) })
    useCartStore.setState({ items: [], clearCart: originalClearCart })
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('retains the cart for an authorized pending order', async () => {
    // Fails if a crafted confirmed query clears products before the protected status says approved.
    const clearCart = jest.fn()
    useCartStore.setState({ clearCart })
    mockGetInfo.mockResolvedValue(paymentInfo)
    mockCheckStatus.mockResolvedValue({
      status: 'pending', order_status: 'pending_payment', synced: false, wompi_status_message: '',
      payment_method_type: '', amount_in_cents: 12800000,
    })

    render(<Suspense fallback={null}><OrderConfirmedPage /></Suspense>)

    await waitFor(() => expect(mockGetInfo).toHaveBeenCalledWith('ORD-001'))
    expect(clearCart).not.toHaveBeenCalled()
    expect(await screen.findByText('Pago en proceso')).toBeInTheDocument()
  })

  it('clears the cart once after protected order info reports approval', async () => {
    // Fails if checkout completion does not clear the purchased cart after authorization.
    const clearCart = jest.fn()
    useCartStore.setState({ clearCart })
    mockGetInfo.mockResolvedValue({ ...paymentInfo, status: 'approved' })

    render(<Suspense fallback={null}><OrderConfirmedPage /></Suspense>)

    await waitFor(() => expect(clearCart).toHaveBeenCalledTimes(1))
    expect(screen.getByText(/Pago confirmado/i)).toBeInTheDocument()
  })

  it('confirms a full payment as such', async () => {
    // Fails if someone who paid everything reads that only half of it arrived.
    mockGetInfo.mockResolvedValue({ ...paymentInfo, status: 'approved', payment_mode: 'full', amount_paid_now: 128000, balance_amount: 0 })

    render(<Suspense fallback={null}><OrderConfirmedPage /></Suspense>)

    expect(await screen.findByText('El pago completo fue acreditado.')).toBeInTheDocument()
    expect(screen.getByText('Tu pago fue procesado exitosamente. Comenzaremos a producir tu peluche muy pronto.')).toBeInTheDocument()
  })

  it('confirms a deposit without inventing its percentage', async () => {
    // Fails if a 30% deposit is confirmed as 50%.
    mockGetInfo.mockResolvedValue({ ...paymentInfo, status: 'approved', amount_paid_now: 38400, balance_amount: 89600 })

    render(<Suspense fallback={null}><OrderConfirmedPage /></Suspense>)

    expect(await screen.findByText('El abono fue acreditado.')).toBeInTheDocument()
    expect(screen.getByText('Tu abono fue procesado exitosamente. Comenzaremos a producir tu peluche muy pronto.')).toBeInTheDocument()
  })

  it.each([
    { buyer: 'with an account', guest: '0', href: '/payment?order=ORD-001' },
    { buyer: 'without an account', guest: '1', href: '/payment?order=ORD-001&guest=1' },
  ])('lets a rejected buyer $buyer pay the same order again', async ({ guest, href }) => {
    // Fails if whoever reads the rejection has to make another order to pay with another card.
    mockedNavigation.useSearchParams.mockReturnValue({ get: (key: string) => ({ order: 'ORD-001', guest }[key] ?? null) })
    mockGetInfo.mockResolvedValue({ ...paymentInfo, status: 'declined', order_status: 'pending_payment' })

    render(<Suspense fallback={null}><OrderConfirmedPage /></Suspense>)

    expect(await screen.findByRole('link', { name: 'Intentar de nuevo' })).toHaveAttribute('href', href)
    expect(screen.getByText('Tu pago no se completó. Puedes intentar de nuevo con este mismo pedido. Si haces otro, éste se cancela solo.')).toBeInTheDocument()
  })

  it('offers to pay again when the rejection arrives with the page open', async () => {
    // Fails if only whoever comes back later can try with another card.
    mockGetInfo.mockResolvedValue({ ...paymentInfo, order_status: 'pending_payment' })
    mockCheckStatus.mockResolvedValue({
      status: 'declined', order_status: 'pending_payment', synced: true, wompi_status_message: 'Fondos insuficientes',
      payment_method_type: 'CARD', amount_in_cents: 12800000,
    })
    jest.useFakeTimers()

    render(<Suspense fallback={null}><OrderConfirmedPage /></Suspense>)
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    await act(async () => { await jest.advanceTimersByTimeAsync(1_500) })

    expect(screen.getByText('Fondos insuficientes')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Intentar de nuevo' })).toHaveAttribute('href', '/payment?order=ORD-001')
  })

  it('sends a rejected buyer to the cart when the order is already closed', async () => {
    // Fails if the page offers to pay an order that the shop no longer charges.
    mockGetInfo.mockResolvedValue({ ...paymentInfo, status: 'declined', order_status: 'cancelled' })

    render(<Suspense fallback={null}><OrderConfirmedPage /></Suspense>)

    expect(await screen.findByRole('link', { name: 'Volver al carrito' })).toHaveAttribute('href', '/cart')
    expect(screen.queryByRole('link', { name: 'Intentar de nuevo' })).not.toBeInTheDocument()
  })

  it('sends a guest to sign up with the email of the order kept in the tab', async () => {
    // Fails if the address of the sign-up page carries the email, or if the buyer has to type it again.
    mockedNavigation.useSearchParams.mockReturnValue({ get: (key: string) => ({ order: 'ORD-001', guest: '1' }[key] ?? null) })
    mockGetInfo.mockResolvedValue({ ...paymentInfo, status: 'approved' })
    render(<Suspense fallback={null}><OrderConfirmedPage /></Suspense>)
    const link = await screen.findByRole('link', { name: /Crear cuenta/ })
    link.addEventListener('click', (event) => event.preventDefault()) // The test browser cannot open pages.

    fireEvent.click(link)

    expect(link).toHaveAttribute('href', '/sign-up')
    expect(takeSignUpEmail()).toBe('buyer@example.com')
  })

  it('retains the cart after an access-required response', async () => {
    // Fails if a rejected private page hides recovery or discards products before authorization.
    const retainedItem = { peluch_id: 1, size_id: 1, color_id: 1, quantity: 2 }
    useCartStore.setState({ items: [retainedItem] as never[] })
    mockGetInfo.mockRejectedValue({ response: { status: 403, data: { code: 'order_access_required' } } })

    render(<Suspense fallback={null}><OrderConfirmedPage /></Suspense>)

    expect(await screen.findByTestId('order-access-recovery')).toBeInTheDocument()
    jest.useFakeTimers()
    await act(async () => { await jest.advanceTimersByTimeAsync(60_000) })
    // quality: allow-mock-only (the absence of a private polling request is observable only at its service boundary)
    expect(mockCheckStatus).not.toHaveBeenCalled()
    expect(useCartStore.getState().items).toEqual([retainedItem])
  })

  it('stops polling after a protected status returns 403', async () => {
    // Fails if a later access rejection leaves private confirmation polling active.
    const retainedItem = { peluch_id: 1, size_id: 1, color_id: 1, quantity: 2 }
    useCartStore.setState({ items: [retainedItem] as never[] })
    mockGetInfo.mockResolvedValue(paymentInfo)
    mockCheckStatus.mockRejectedValue({ response: { status: 403, data: { code: 'order_access_required' } } })
    jest.useFakeTimers()

    render(<Suspense fallback={null}><OrderConfirmedPage /></Suspense>)
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    await act(async () => { await jest.advanceTimersByTimeAsync(1_500) })

    expect(await screen.findByTestId('order-access-recovery')).toBeInTheDocument()
    expect(mockCheckStatus).toHaveBeenCalledWith('ORD-001')
    await act(async () => { await jest.advanceTimersByTimeAsync(60_000) })
    // quality: allow-mock-only (the absence of further private polling is observable only at its service boundary)
    expect(mockCheckStatus).toHaveBeenCalledTimes(1)
    expect(useCartStore.getState().items).toEqual([retainedItem])
  })

  const nequiPending = {
    status: 'pending', order_status: 'pending_payment', synced: false, wompi_status_message: '',
    payment_method_type: 'NEQUI', amount_in_cents: 12800000,
  }
  const minutesPass = (minutes: number) => act(async () => { await jest.advanceTimersByTimeAsync(minutes * 60_000) })
  // Leaves the page counting down, with Nequi still silent.
  const waitForNequi = async () => {
    mockGetInfo.mockResolvedValue(paymentInfo)
    mockCheckStatus.mockResolvedValue(nequiPending)
    jest.useFakeTimers()
    render(<Suspense fallback={null}><OrderConfirmedPage /></Suspense>)
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    await act(async () => { await jest.advanceTimersByTimeAsync(1_500) })
  }

  it('confirms a Nequi payment that is approved after the countdown', async () => {
    // Fails if the page gives up after five minutes, or calls the payment rejected and the customer pays again.
    await waitForNequi()
    await minutesPass(6)

    expect(screen.getByText('Todavía no tenemos respuesta de Nequi')).toBeInTheDocument()
    expect(screen.getByText('Si ya aprobaste el cobro, no pagues de nuevo: te avisaremos por correo cuando se confirme.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Ver estado del pedido' })).toHaveAttribute('href', '/tracking?order=ORD-001')

    mockCheckStatus.mockResolvedValue({ ...nequiPending, status: 'approved', synced: true })
    await minutesPass(1)

    expect(screen.getByText('¡Pedido confirmado!')).toBeInTheDocument()
  })

  it('stops asking about a Nequi payment half an hour after the countdown', async () => {
    // Fails if a forgotten tab keeps the server asking Wompi for ever.
    await waitForNequi()
    await minutesPass(36)
    const asked = mockCheckStatus.mock.calls.length

    await minutesPass(60)

    // quality: allow-mock-only (the absence of further private polling is observable only at its service boundary)
    expect(mockCheckStatus).toHaveBeenCalledTimes(asked)
  })

  it('keeps the cart after a declined payment', async () => {
    // Fails if a declined charge empties the cart the decline screen promises to keep for the retry.
    const retainedItem = { peluch_id: 1, size_id: 1, color_id: 1, quantity: 2 }
    useCartStore.setState({ items: [retainedItem] as never[] })
    mockGetInfo.mockResolvedValue({ ...paymentInfo, status: 'declined' })

    render(<Suspense fallback={null}><OrderConfirmedPage /></Suspense>)

    expect(await screen.findByText('Pago rechazado por la pasarela')).toBeInTheDocument()
    expect(useCartStore.getState().items).toEqual([retainedItem])
  })
})
