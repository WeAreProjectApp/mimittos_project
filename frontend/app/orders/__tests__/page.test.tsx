import { describe, it, expect, beforeEach } from '@jest/globals'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

jest.mock('next/navigation', () => ({
  useRouter: jest.fn(() => ({ push: jest.fn() })),
}))

jest.mock('@/lib/hooks/useRequireAuth', () => ({
  useRequireAuth: jest.fn(),
}))

jest.mock('@/lib/stores/authStore', () => ({
  useAuthStore: jest.fn(),
}))

jest.mock('@/lib/services/orderService', () => ({
  orderService: { getMyOrders: jest.fn() },
}))

import { useRouter } from 'next/navigation'

import { useAuthStore } from '@/lib/stores/authStore'
import { orderService } from '@/lib/services/orderService'
import OrdersPage from '../page'

const mockUseAuthStore = useAuthStore as unknown as jest.Mock
const mockUseRouter = useRouter as unknown as jest.Mock
const mockGetMyOrders = orderService.getMyOrders as jest.Mock

const order = {
  order_number: 'PELUCH-TEST-0001',
  status: 'payment_confirmed',
  total_amount: 150000,
  deposit_amount: 75000,
  balance_amount: 75000,
  city: 'Bogotá',
  department: 'Cundinamarca',
  customer_name: 'Ana García',
  created_at: '2026-04-20T10:00:00Z',
  items: [],
}

describe('OrdersPage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockUseAuthStore.mockReturnValue({ user: { first_name: 'Ana', last_name: 'García', email: 'ana@test.com' }, signOut: jest.fn() })
    mockGetMyOrders.mockResolvedValue([])
  })

  it('renders the personalized greeting with user first name', async () => {
    render(<OrdersPage />)
    await waitFor(() => {
      expect(screen.getByText(/Hola, Ana/i)).toBeInTheDocument()
    })
  })

  const customerOrder = {
    order_number: 'PELUCH-TEST-0002',
    status: 'payment_confirmed',
    total_amount: 128000,
    deposit_amount: 64000,
    city: 'Bogotá',
    department: 'Cundinamarca',
    customer_name: 'Ana García',
    created_at: '2026-04-20T10:00:00Z',
  }
  const FULL_PAYMENT = { payment_mode: 'full', amount_paid_now: 115200, balance_amount: 0 }
  const DEPOSIT = { payment_mode: 'deposit', amount_paid_now: 64000, balance_amount: 64000 }

  it.each([
    { payment: 'a full payment', amounts: FULL_PAYMENT, summary: '💳 Pago completo $115.200 · Saldo $0' },
    { payment: 'a deposit', amounts: DEPOSIT, summary: '💳 Abono $64.000 · Saldo $64.000' },
  ])('shows what was charged for $payment', async ({ amounts, summary }) => {
    // Fails if someone who paid everything sees the deposit they did not choose.
    mockGetMyOrders.mockResolvedValue([{ ...customerOrder, ...amounts }])

    render(<OrdersPage />)

    expect(await screen.findByText(summary)).toBeInTheDocument()
  })

  it('shows the total that the customer pays, with the discount taken off', async () => {
    // Fails if the total is only the products, and does not match what the customer paid.
    mockGetMyOrders.mockResolvedValue([{ ...customerOrder, ...FULL_PAYMENT }])

    render(<OrdersPage />)

    expect(await screen.findByText('$115.200')).toBeInTheDocument()
  })

  it.each([
    { payment: 'a full payment', amounts: FULL_PAYMENT, summary: '💳 Pago pendiente $115.200 · Saldo $0' },
    { payment: 'a deposit', amounts: DEPOSIT, summary: '💳 Abono pendiente $64.000 · Saldo $64.000' },
  ])('says that $payment is still pending', async ({ amounts, summary }) => {
    // Fails if someone who left without paying reads that the order is already paid.
    mockGetMyOrders.mockResolvedValue([{ ...customerOrder, ...amounts, status: 'pending_payment' }])

    render(<OrdersPage />)

    expect(await screen.findByText(summary)).toBeInTheDocument()
  })

  it('leads to the payment of an order that is not paid yet', async () => {
    // Fails if someone who left halfway finds the order, and no way to pay it.
    mockGetMyOrders.mockResolvedValue([{ ...customerOrder, ...DEPOSIT, status: 'pending_payment' }])

    render(<OrdersPage />)

    expect(await screen.findByRole('link', { name: 'Pagar ahora' })).toHaveAttribute('href', '/payment?order=PELUCH-TEST-0002')
  })

  it.each(['payment_confirmed', 'cancelled'])('does not ask for the money of an order in %s', async (status) => {
    // Fails if someone who already paid, or whose order was closed, is asked to pay.
    mockGetMyOrders.mockResolvedValue([{ ...customerOrder, ...DEPOSIT, status }])

    render(<OrdersPage />)

    expect(await screen.findByText('PELUCH-TEST-0002')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Pagar ahora' })).not.toBeInTheDocument()
  })

  it('says nothing about the payment of a cancelled order', async () => {
    // Fails if someone whose bank declined the payment reads that everything was charged.
    mockGetMyOrders.mockResolvedValue([{ ...customerOrder, ...FULL_PAYMENT, status: 'cancelled' }])

    render(<OrdersPage />)

    expect(await screen.findByText('CANCELADO')).toBeInTheDocument()
    expect(screen.queryByText(/💳/)).not.toBeInTheDocument()
  })

  it('renders empty orders state after data loads', async () => {
    render(<OrdersPage />)
    await waitFor(() => {
      expect(screen.getByText(/Aún no tienes pedidos/i)).toBeInTheDocument()
    })
  })

  it.each([
    ['a lost connection', new Error('Network Error')],
    ['an overload', { response: { status: 503 } }],
  ])('loads the orders on a second try after %s', async (_reason, failure) => {
    // Fails if a momentary problem leaves a signed-in customer without a way to see the orders.
    mockGetMyOrders.mockRejectedValueOnce(failure).mockResolvedValueOnce([order])
    render(<OrdersPage />)

    await userEvent.click(await screen.findByRole('button', { name: 'Intentar de nuevo' }))

    expect(await screen.findByText('PELUCH-TEST-0001')).toBeInTheDocument()
  })

  it.each([401, 403])('asks to sign in when the server refuses the session with %i', async (status) => {
    // Fails if a finished session shows a retry that can never work.
    const push = jest.fn()
    mockUseRouter.mockReturnValue({ push })
    mockGetMyOrders.mockRejectedValueOnce({ response: { status } })
    render(<OrdersPage />)

    await waitFor(() => {
      expect(push).toHaveBeenCalledWith('/sign-in')
    })
  })
})
