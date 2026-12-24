import { afterEach, describe, it, expect, beforeEach } from '@jest/globals'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import CheckoutPage from '../page'
import { calcDeposit, calcShipping, useCartStore } from '../../../lib/stores/cartStore'
import { orderService } from '../../../lib/services/orderService'
import { forgetOrderAccess, getOrderAccessToken } from '../../../lib/utils/orderAccess'
import { useRouter } from 'next/navigation'

jest.mock('../../../lib/stores/cartStore', () => ({
  useCartStore: jest.fn(),
  describeCartPersonalization: jest.requireActual('../../../lib/stores/cartStore').describeCartPersonalization,
  lineTotal: jest.fn((item: any) => (item.unit_price + item.personalization_cost) * item.quantity),
  calcDeposit: jest.fn(() => 0),
  calcShipping: jest.fn(() => 0),
  calcFullPaymentDiscount: jest.fn(() => 0),
  calcAmountToPayNow: jest.fn(() => 0),
  calcBalanceAtDelivery: jest.fn(() => 0),
}))

jest.mock('../../../lib/services/orderService', () => ({
  orderService: { createOrder: jest.fn() },
}))

jest.mock('next/navigation', () => ({
  useRouter: jest.fn(() => ({ push: jest.fn() })),
}))

const mockUseCartStore = useCartStore as unknown as jest.Mock
const mockCalcDeposit = calcDeposit as jest.Mock
const mockCalcShipping = calcShipping as jest.Mock
const mockOrderService = orderService as jest.Mocked<typeof orderService>
const mockUseRouter = useRouter as unknown as jest.Mock
const futureExpiry = () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
const AUDIO_RETRY_MESSAGE = 'Vuelve a subir el audio de este peluche para completar tu pedido.'

const peluchItem = {
  cart_line_id: 'cl_00000000-0000-4000-8000-000000000001',
  peluch_id: 1, peluch_slug: 'osito-coral', title: 'Osito Coral',
  size_id: 2, size_label: 'Mediano',
  color_id: 1, color_name: 'Rosa Coral', color_hex: '#D4848A',
  unit_price: 128000, personalization_cost: 0, quantity: 1,
  gallery_urls: ['http://example.com/img.jpg'],
  has_huella: false, huella_type: '', huella_text: '', huella_media_id: null,
  has_corazon: false, corazon_phrase: '',
  has_audio: false, audio_media_id: null,
}

const setCartState = (state: any) => {
  mockUseCartStore.mockImplementation((selector: (store: any) => unknown) => selector(state))
}

describe('CheckoutPage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    localStorage.clear()
    forgetOrderAccess('PELUCH-001')
    forgetOrderAccess('ORD-GRANT')
  })

  afterEach(() => {
    forgetOrderAccess('PELUCH-001')
    forgetOrderAccess('ORD-GRANT')
  })

  it('renders empty cart message when cart is empty', async () => {
    setCartState({ items: [], clearCart: jest.fn() })
    render(<CheckoutPage />)
    await waitFor(() => {
      expect(screen.getByText(/Tu carrito está vacío/)).toBeInTheDocument()
    })
  })

  it('disables submit button when cart is empty', async () => {
    setCartState({ items: [], clearCart: jest.fn() })
    render(<CheckoutPage />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Ir a pagar/i })).toBeDisabled()
    })
  })

  it('disables submit button when terms not accepted', async () => {
    setCartState({ items: [peluchItem], clearCart: jest.fn() })
    render(<CheckoutPage />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Ir a pagar/i })).toBeDisabled()
    })
  })

  it('shows item title in order summary', async () => {
    setCartState({ items: [peluchItem], clearCart: jest.fn() })
    render(<CheckoutPage />)
    await waitFor(() => {
      expect(screen.getByText('Osito Coral')).toBeInTheDocument()
    })
  })

  it.each([
    { shop: 'ships for free', shipping: 0, deposit: 'Hoy pagás solo el anticipo. El saldo ($64.000) se cancela al recibir.' },
    { shop: 'charges the shipping', shipping: 12000, deposit: 'Hoy pagás solo el anticipo. El saldo + envío ($76.000) se cancela al recibir.' },
  ])('says what is paid at delivery when the shop $shop', async ({ shipping, deposit }) => {
    // Fails if the checkout names a shipping that nobody pays, or hides one that is charged.
    mockCalcDeposit.mockReturnValueOnce(64000)
    mockCalcShipping.mockReturnValueOnce(shipping)
    setCartState({ items: [peluchItem], clearCart: jest.fn() })
    render(<CheckoutPage />)

    expect(await screen.findByText(/^Hoy pagás solo el anticipo/)).toHaveTextContent(deposit)
  })

  it('enables submit button after accepting terms', async () => {
    setCartState({ items: [peluchItem], clearCart: jest.fn() })
    render(<CheckoutPage />)

    await waitFor(() => expect(screen.getByRole('checkbox')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('checkbox'))

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Ir a pagar/i })).not.toBeDisabled()
    })
  })

  it('calls orderService.createOrder on successful submission', async () => {
    const clearCart = jest.fn()
    setCartState({ items: [peluchItem], clearCart })
    mockOrderService.createOrder.mockResolvedValueOnce({
      order_number: 'PELUCH-001',
      order_access_token: 'initial-order-token',
      expires_at: futureExpiry(),
      deposit_amount: 64000,
      balance_amount: 64000,
      shipping_amount: 0,
      discount_amount: 0,
      payment_mode: 'deposit',
      amount_paid_now: 64000,
      total_amount: 128000,
      is_guest: false,
    })

    jest.spyOn(HTMLFormElement.prototype, 'checkValidity').mockReturnValue(true)
    jest.spyOn(HTMLFormElement.prototype, 'reportValidity').mockReturnValue(true)

    render(<CheckoutPage />)

    await waitFor(() => expect(screen.getByRole('checkbox')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('checkbox'))
    await waitFor(() => expect(screen.getByRole('button', { name: /Ir a pagar/i })).not.toBeDisabled())

    await act(async () => {
      fireEvent.submit(screen.getByRole('button', { name: /Ir a pagar/i }).closest('form')!)
    })

    await waitFor(() => {
      expect(mockOrderService.createOrder).toHaveBeenCalledTimes(1)
    })

    jest.restoreAllMocks()
  })

  it('shows error message when order creation fails', async () => {
    setCartState({ items: [peluchItem], clearCart: jest.fn() })
    mockOrderService.createOrder.mockRejectedValueOnce({
      response: { data: { detail: 'Stock insuficiente' } },
    })

    jest.spyOn(HTMLFormElement.prototype, 'checkValidity').mockReturnValue(true)
    jest.spyOn(HTMLFormElement.prototype, 'reportValidity').mockReturnValue(true)

    render(<CheckoutPage />)

    await waitFor(() => expect(screen.getByRole('checkbox')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('checkbox'))
    await waitFor(() => expect(screen.getByRole('button', { name: /Ir a pagar/i })).not.toBeDisabled())

    await act(async () => {
      fireEvent.submit(screen.getByRole('button', { name: /Ir a pagar/i }).closest('form')!)
    })

    expect(await screen.findByText('Stock insuficiente')).toBeInTheDocument()
    jest.restoreAllMocks()
  })

  it('stores the issued grant before navigating to payment', async () => {
    // Fails if checkout navigates to a private payment page without its new capability.
    const push = jest.fn()
    push.mockImplementation(() => expect(getOrderAccessToken('ORD-GRANT')).toBe('order-token'))
    mockUseRouter.mockReturnValue({ push })
    setCartState({ items: [peluchItem], clearCart: jest.fn() })
    mockOrderService.createOrder.mockResolvedValueOnce({
      order_number: 'ORD-GRANT', order_access_token: 'order-token', expires_at: futureExpiry(),
      deposit_amount: 64000, balance_amount: 64000, shipping_amount: 0, discount_amount: 0,
      payment_mode: 'deposit', amount_paid_now: 64000, total_amount: 128000, is_guest: true,
    })
    jest.spyOn(HTMLFormElement.prototype, 'checkValidity').mockReturnValue(true)
    jest.spyOn(HTMLFormElement.prototype, 'reportValidity').mockReturnValue(true)

    render(<CheckoutPage />)
    await waitFor(() => expect(screen.getByRole('checkbox')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('checkbox'))
    await act(async () => {
      fireEvent.submit(screen.getByRole('button', { name: /Ir a pagar/i }).closest('form')!)
    })

    await waitFor(() => expect(push).toHaveBeenCalledWith('/payment?order=ORD-GRANT&amount=64000&guest=1'))
    expect(getOrderAccessToken('ORD-GRANT')).toBe('order-token')
    jest.restoreAllMocks()
  })

  it('keeps the pay button off while the payment page opens', async () => {
    // Fails if another tap on a slow phone can create a second order.
    mockUseRouter.mockReturnValue({ push: jest.fn() })
    setCartState({ items: [peluchItem], clearCart: jest.fn() })
    mockOrderService.createOrder.mockResolvedValueOnce({
      order_number: 'PELUCH-001', order_access_token: 'order-token', expires_at: futureExpiry(),
      deposit_amount: 64000, balance_amount: 64000, shipping_amount: 0, discount_amount: 0,
      payment_mode: 'deposit', amount_paid_now: 64000, total_amount: 128000, is_guest: false,
    })
    jest.spyOn(HTMLFormElement.prototype, 'checkValidity').mockReturnValue(true)
    jest.spyOn(HTMLFormElement.prototype, 'reportValidity').mockReturnValue(true)

    render(<CheckoutPage />)
    await waitFor(() => expect(screen.getByRole('checkbox')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('checkbox'))
    await act(async () => {
      fireEvent.submit(screen.getByRole('button', { name: /Ir a pagar/i }).closest('form')!)
    })

    expect(screen.getByRole('button', { name: 'Procesando...' })).toBeDisabled()
    jest.restoreAllMocks()
  })

  // DRF 3.18 sends {"items": {"1": {...}}} with only the invalid lines; the array shape is the older format.
  const mediaErrorBodies = [
    { shape: 'the indexed object sent by the API', items: { 1: { audio_media_id: [AUDIO_RETRY_MESSAGE] } } },
    { shape: 'a per-line array', items: [{}, { audio_media_token: [AUDIO_RETRY_MESSAGE] }] },
  ]

  it.each(mediaErrorBodies)('attaches media recovery to the failed line from $shape', async ({ items }) => {
    // Fails if an indexed error is attached to the first cart line instead of its failed variant.
    const clearCart = jest.fn()
    const unaffectedItem = { ...peluchItem, quantity: 1 }
    const failedItem = {
      ...peluchItem, cart_line_id: 'cl_00000000-0000-4000-8000-000000000002', peluch_id: 2, peluch_slug: 'conejo-lila', title: 'Conejo Lila',
      size_id: 5, size_label: 'Grande', color_id: 7, color_name: 'Lila', quantity: 2,
    }
    setCartState({ items: [unaffectedItem, failedItem], clearCart })
    mockOrderService.createOrder.mockRejectedValueOnce({ response: { data: { items } } })
    jest.spyOn(HTMLFormElement.prototype, 'checkValidity').mockReturnValue(true)
    jest.spyOn(HTMLFormElement.prototype, 'reportValidity').mockReturnValue(true)

    render(<CheckoutPage />)
    await waitFor(() => expect(screen.getByRole('checkbox')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('checkbox'))
    await act(async () => {
      fireEvent.submit(screen.getByRole('button', { name: /Ir a pagar/i }).closest('form')!)
    })

    expect(await screen.findByText('Actualiza los archivos de los productos indicados para continuar. Tu carrito se conserva.')).toBeInTheDocument()
    const recoveryLink = screen.getByRole('link', { name: 'Volver a personalizar Conejo Lila' })
    expect(recoveryLink).toHaveAttribute('href', '/peluches/conejo-lila?cartItem=cl_00000000-0000-4000-8000-000000000002')
    expect(recoveryLink.parentElement).toHaveTextContent(AUDIO_RETRY_MESSAGE)
    expect(screen.queryByRole('link', { name: 'Volver a personalizar Osito Coral' })).not.toBeInTheDocument()
    expect(mockOrderService.createOrder).toHaveBeenCalledWith(expect.objectContaining({ items: [
      expect.objectContaining({ peluch_id: 1, size_id: 2, color_id: 1, quantity: 1 }),
      expect.objectContaining({ peluch_id: 2, size_id: 5, color_id: 7, quantity: 2 }),
    ] }))
    expect(clearCart).not.toHaveBeenCalled()
    jest.restoreAllMocks()
  })

  const cartValidationFields = [
    { field: 'quantity', message: 'Puedes pedir hasta 10 unidades de este peluche.' },
    { field: 'peluch_id', message: 'Peluche no encontrado.' },
    { field: 'size_id', message: 'Este tamaño no está disponible para este peluche.' },
    { field: 'color_id', message: 'Este color no está disponible para este peluche.' },
    { field: 'has_huella', message: 'Este peluche no ofrece personalización de huella.' },
    { field: 'has_audio', message: 'Este peluche no ofrece audio personalizado.' },
  ]
  const cartErrorBodies = cartValidationFields.flatMap(({ field, message }) => [
    { field, shape: 'indexed object', message, items: { 1: { [field]: [message] } } },
    { field, shape: 'legacy array', message, items: [{}, { [field]: [message] }] },
  ])

  it.each(cartErrorBodies)('shows the $field rejection from $shape on its cart line', async ({ message, items }) => {
    // Catches non-media errors being discarded after a valid HTTP 400 response.
    const clearCart = jest.fn()
    const push = jest.fn()
    mockUseRouter.mockReturnValue({ push })
    const failedItem = { ...peluchItem, cart_line_id: 'cl_00000000-0000-4000-8000-000000000002', peluch_id: 2, title: 'Conejo Lila', quantity: 11 }
    setCartState({ items: [peluchItem, failedItem], clearCart })
    mockOrderService.createOrder.mockRejectedValueOnce({ response: { data: { items } } })

    render(<CheckoutPage />)
    fireEvent.click(await screen.findByRole('checkbox'))
    await act(async () => {
      fireEvent.submit(screen.getByRole('button', { name: /Ir a pagar/i }).closest('form')!)
    })

    const recoveryLink = await screen.findByRole('link', { name: 'Revisar Conejo Lila en el carrito' })
    expect(recoveryLink).toHaveAttribute('href', '/cart')
    expect(recoveryLink.parentElement).toHaveTextContent(message)
    expect(screen.queryByRole('link', { name: 'Revisar Osito Coral en el carrito' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Volver a personalizar/ })).not.toBeInTheDocument()
    expect(mockOrderService.createOrder).toHaveBeenCalledWith(expect.objectContaining({ items: [peluchItem, failedItem] }))
    expect(clearCart).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
  })

  it('keeps media recovery available for a line with a quantity rejection', async () => {
    // Both corrections must remain reachable when DRF reports both types of error.
    const clearCart = jest.fn()
    const failedItem = { ...peluchItem, quantity: 11 }
    setCartState({ items: [failedItem], clearCart })
    mockOrderService.createOrder.mockRejectedValueOnce({ response: { data: { items: { 0: {
      quantity: ['Puedes pedir hasta 10 unidades de este peluche.'],
      audio_media_id: [AUDIO_RETRY_MESSAGE],
    } } } } })

    render(<CheckoutPage />)
    fireEvent.click(await screen.findByRole('checkbox'))
    await act(async () => {
      fireEvent.submit(screen.getByRole('button', { name: /Ir a pagar/i }).closest('form')!)
    })

    expect(await screen.findByRole('link', { name: 'Revisar Osito Coral en el carrito' })).toHaveAttribute('href', '/cart')
    const mediaLink = screen.getByRole('link', { name: 'Volver a personalizar Osito Coral' })
    expect(mediaLink).toHaveAttribute('href', '/peluches/osito-coral?cartItem=cl_00000000-0000-4000-8000-000000000001')
    expect(mediaLink.parentElement).toHaveTextContent(AUDIO_RETRY_MESSAGE)
    expect(clearCart).not.toHaveBeenCalled()
  })

  const checkoutFieldLabels = [
    'Nombre completo', 'Correo electrónico', 'Celular', 'Departamento',
    'Ciudad', 'Código postal', 'Dirección completa', 'Notas para el pedido (opcional)',
  ]

  it.each(checkoutFieldLabels)('renders the %s field at 16px to prevent iOS focus zoom', async (label) => {
    // Fails if a checkout field drops below 16px, which makes iOS Safari zoom in on focus (FORM-3).
    setCartState({ items: [peluchItem], clearCart: jest.fn() })
    render(<CheckoutPage />)

    expect(await screen.findByLabelText(label)).toHaveStyle({ fontSize: '16px' })
  })

it('links the rejected named sibling by its stable identity', async () => {
  // Catches recovery choosing the first SKU match instead of the rejected Sol line.
  jest.spyOn(HTMLFormElement.prototype, 'checkValidity').mockReturnValue(true)
  jest.spyOn(HTMLFormElement.prototype, 'reportValidity').mockReturnValue(true)
  const luna = { ...peluchItem, has_huella: true, huella_type: 'name', huella_text: 'Luna' }
  const sol = { ...luna, cart_line_id: 'cl_00000000-0000-4000-8000-000000000002', huella_text: 'Sol' }
  setCartState({ items: [luna, sol], clearCart: jest.fn() })
  mockOrderService.createOrder.mockRejectedValueOnce({ response: { data: { items: { 1: { audio_media_id: [AUDIO_RETRY_MESSAGE] } } } } })
  await act(async () => { render(<CheckoutPage />) })
  fireEvent.click(await screen.findByRole('checkbox'))
  await act(async () => { fireEvent.submit(screen.getByRole('button', { name: /Ir a pagar/i }).closest('form')!) })

  expect(await screen.findByRole('link', { name: 'Volver a personalizar Osito Coral' })).toHaveAttribute('href', '/peluches/osito-coral?cartItem=cl_00000000-0000-4000-8000-000000000002')
  expect(screen.getByRole('group', { name: 'Osito Coral Nombre: Luna' })).toHaveTextContent('Nombre: Luna')
  expect(screen.getByRole('group', { name: 'Osito Coral Nombre: Sol' })).toHaveTextContent(AUDIO_RETRY_MESSAGE)
  expect(mockOrderService.createOrder).toHaveBeenCalledWith(expect.objectContaining({ items: [luna, sol] }))
})

})
