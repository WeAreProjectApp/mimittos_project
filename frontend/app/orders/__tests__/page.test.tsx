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
