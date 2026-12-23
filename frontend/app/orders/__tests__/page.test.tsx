import { describe, it, expect, beforeEach } from '@jest/globals'
import { render, screen, waitFor } from '@testing-library/react'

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

import { useAuthStore } from '@/lib/stores/authStore'
import { orderService } from '@/lib/services/orderService'
import OrdersPage from '../page'

const mockUseAuthStore = useAuthStore as unknown as jest.Mock
const mockGetMyOrders = orderService.getMyOrders as jest.Mock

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

  it.each([
    { payment: 'a full payment', amounts: { payment_mode: 'full', amount_paid_now: 115200, balance_amount: 0 }, summary: '💳 Pago completo $115.200 · Saldo $0' },
    { payment: 'a deposit', amounts: { payment_mode: 'deposit', amount_paid_now: 64000, balance_amount: 64000 }, summary: '💳 Abono $64.000 · Saldo $64.000' },
  ])('shows what was charged for $payment', async ({ amounts, summary }) => {
    // Fails if someone who paid everything sees the deposit they did not choose.
    mockGetMyOrders.mockResolvedValue([
      {
        order_number: 'PELUCH-TEST-0002',
        status: 'payment_confirmed',
        total_amount: 128000,
        deposit_amount: 64000,
        city: 'Bogotá',
        department: 'Cundinamarca',
        customer_name: 'Ana García',
        created_at: '2026-04-20T10:00:00Z',
        ...amounts,
      },
    ])

    render(<OrdersPage />)

    expect(await screen.findByText(summary)).toBeInTheDocument()
  })

  it('renders empty orders state after data loads', async () => {
    render(<OrdersPage />)
    await waitFor(() => {
      expect(screen.getByText(/Aún no tienes pedidos/i)).toBeInTheDocument()
    })
  })
})
