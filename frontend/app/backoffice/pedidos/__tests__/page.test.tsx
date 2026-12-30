import { describe, it, expect, beforeEach } from '@jest/globals'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

jest.mock('@/lib/services/orderService', () => ({
  orderService: {
    listOrders: jest.fn(),
    updateStatus: jest.fn(),
    updateTracking: jest.fn(),
    getOrderDetail: jest.fn(),
  },
}))

import { orderService } from '@/lib/services/orderService'
import PedidosAdminPage from '../page'

const mockListOrders = orderService.listOrders as jest.Mock
const mockUpdateStatus = orderService.updateStatus as jest.Mock
const mockUpdateTracking = orderService.updateTracking as jest.Mock
const mockGetOrderDetail = orderService.getOrderDetail as jest.Mock

const sampleOrder = {
  order_number: 'MIM-001',
  customer_name: 'María García',
  customer_email: 'maria@example.com',
  city: 'Bogotá',
  status: 'pending_payment' as const,
  total_amount: 250000,
  deposit_amount: 125000,
  created_at: '2026-04-01T10:00:00Z',
}

const sampleOrderDetail = {
  ...sampleOrder,
  department: 'Cundinamarca',
  customer_phone: '3001234567',
  address: 'Calle 1 #2-3',
  postal_code: '110111',
  balance_amount: 125000,
  shipping_amount: 0,
  discount_amount: 0,
  payment_mode: 'deposit' as const,
  amount_paid_now: 125000,
  tracking_number: '',
  shipping_carrier: '',
  notes: '',
  updated_at: '2026-04-01T10:00:00Z',
  status_history: [],
  payment: { reference: 'REF-1', status: 'approved', payment_method_type: 'CARD', checkout_url: '', created_at: '2026-04-01T10:00:00Z' },
  items: [
    {
      id: 1,
      peluch_title: 'Osito Coral',
      peluch_slug: 'osito-coral',
      size: { id: 1, label: 'Mediano', slug: 'mediano', cm: '35cm', sort_order: 1 },
      color: { id: 1, name: 'Rosa Coral', slug: 'rosa-coral', hex_code: '#D4848A', sort_order: 1 },
      quantity: 1,
      unit_price: 128000,
      personalization_cost: 20000,
      line_total: 148000,
      has_huella: false,
      huella_type: '',
      huella_text: '',
      huella_media_url: null,
      has_corazon: false,
      corazon_phrase: '',
      has_audio: true,
      audio_media_url: 'http://example.com/audio/1.mp3',
      audio_duration_sec: 14.2,
      audio_size_kb: 90,
      configuration_snapshot: {},
    },
  ],
}

type OrdersPage = {
  count: number
  next: string | null
  previous: string | null
  results: typeof sampleOrder[]
}

function ordersPage(results: typeof sampleOrder[], overrides: Partial<OrdersPage> = {}): OrdersPage {
  return { count: results.length, next: null, previous: null, results, ...overrides }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve
    reject = promiseReject
  })
  return { promise, resolve, reject }
}

describe('PedidosAdminPage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockListOrders.mockResolvedValue(ordersPage([]))
    mockUpdateStatus.mockResolvedValue({})
    mockUpdateTracking.mockResolvedValue({})
    mockGetOrderDetail.mockResolvedValue(sampleOrderDetail)
  })

  it('renders the Pedidos h1 heading', async () => {
    render(<PedidosAdminPage />)

    await act(async () => {
      await Promise.resolve()
    })

    expect(screen.getByRole('heading', { level: 1, name: 'Pedidos' })).toBeInTheDocument()
  })

  it('renders empty table row after orders load', async () => {
    render(<PedidosAdminPage />)
    await waitFor(() => {
      expect(screen.getByText('Sin pedidos')).toBeInTheDocument()
    })
  })

  it('shows the error message when listOrders rejects', async () => {
    mockListOrders.mockRejectedValueOnce(new Error('boom'))
    render(<PedidosAdminPage />)
    await waitFor(() => {
      expect(screen.getByText(/No se pudieron cargar los pedidos/i)).toBeInTheDocument()
    })

    // Fails if an active request rejection leaves its loading indicator visible.
    expect(screen.queryByText('Cargando...')).not.toBeInTheDocument()
  })

  it('renders one row per order returned by the service', async () => {
    mockListOrders.mockResolvedValueOnce(ordersPage([sampleOrder]))
    render(<PedidosAdminPage />)
    await waitFor(() => {
      expect(screen.getByText('MIM-001')).toBeInTheDocument()
    })
    expect(screen.getByText('María García')).toBeInTheDocument()
    expect(screen.getByText('Bogotá')).toBeInTheDocument()
  })

  it('shows the whole payment of a customer who chose to pay everything', async () => {
    // Fails if staff read only a deposit for a customer who chose the full payment.
    const fullPayment = { ...sampleOrder, payment_mode: 'full', amount_paid_now: 225000 }
    mockListOrders.mockResolvedValueOnce(ordersPage([fullPayment]))
    render(<PedidosAdminPage />)

    const row = within(await screen.findByTestId('order-row-MIM-001'))

    expect(row.getByText('$225.000')).toBeInTheDocument()
    expect(row.getByText('Eligió pago completo')).toBeInTheDocument()
  })

  it('refetches with status filter when a filter button is clicked', async () => {
    render(<PedidosAdminPage />)
    await waitFor(() => expect(mockListOrders).toHaveBeenCalledTimes(1))

    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'En producción' }))

    await waitFor(() => expect(mockListOrders).toHaveBeenCalledTimes(2))
    expect(mockListOrders).toHaveBeenLastCalledWith(
      { status: 'in_production', page: 1, page_size: 100 },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
  })

  it('keeps the newest status results when superseded requests resolve late', async () => {
    const initialRequest = deferred<OrdersPage>()
    const productionRequest = deferred<OrdersPage>()
    const shippedRequest = deferred<OrdersPage>()
    mockListOrders
      .mockReturnValueOnce(initialRequest.promise)
      .mockReturnValueOnce(productionRequest.promise)
      .mockReturnValueOnce(shippedRequest.promise)
    const user = userEvent.setup()
    render(<PedidosAdminPage />)

    await waitFor(() => expect(mockListOrders).toHaveBeenCalledTimes(1))
    await user.click(screen.getByRole('button', { name: 'En producción' }))
    await waitFor(() => expect(mockListOrders).toHaveBeenCalledTimes(2))
    await user.click(screen.getByRole('button', { name: 'Despachado' }))
    await waitFor(() => expect(mockListOrders).toHaveBeenCalledTimes(3))

    const [, initialOptions] = mockListOrders.mock.calls[0]
    const [, productionOptions] = mockListOrders.mock.calls[1]
    expect(initialOptions.signal.aborted).toBe(true)
    expect(productionOptions.signal.aborted).toBe(true)

    await act(async () => {
      shippedRequest.resolve(ordersPage([{ ...sampleOrder, order_number: 'MIM-SHIP-NEW', customer_name: 'Pedido vigente' }]))
      await Promise.resolve()
    })
    await act(async () => {
      initialRequest.resolve(ordersPage([{ ...sampleOrder, order_number: 'MIM-OLD', customer_name: 'Pedido antiguo' }]))
      await Promise.resolve()
    })

    // Fails if a late pre-filter response overwrites the active status result.
    expect(screen.getByTestId('order-row-MIM-SHIP-NEW')).toHaveTextContent('Pedido vigente')
    expect(screen.queryByText('Pedido antiguo')).not.toBeInTheDocument()
  })

  it('keeps loading when an obsolete request rejects during an active request', async () => {
    const initialRequest = deferred<OrdersPage>()
    const activeRequest = deferred<OrdersPage>()
    mockListOrders
      .mockReturnValueOnce(initialRequest.promise)
      .mockReturnValueOnce(activeRequest.promise)
    const user = userEvent.setup()
    render(<PedidosAdminPage />)

    await waitFor(() => expect(mockListOrders).toHaveBeenCalledTimes(1))
    await user.click(screen.getByRole('button', { name: 'En producción' }))
    await waitFor(() => expect(mockListOrders).toHaveBeenCalledTimes(2))

    await act(async () => {
      initialRequest.reject(new Error('obsolete failure'))
      await Promise.resolve()
    })

    // Fails if an obsolete catch or finally clears loading for the pending status filter.
    expect(screen.getByText('Cargando...')).toBeInTheDocument()
    expect(screen.queryByText('No se pudieron cargar los pedidos.')).not.toBeInTheDocument()

    await act(async () => {
      activeRequest.resolve(ordersPage([{ ...sampleOrder, order_number: 'MIM-PROD-NEW', customer_name: 'Producción vigente' }]))
      await Promise.resolve()
    })

    expect(screen.getByTestId('order-row-MIM-PROD-NEW')).toHaveTextContent('Producción vigente')
    expect(screen.queryByText('Cargando...')).not.toBeInTheDocument()
  })

  it('aborts the active order request when the page unmounts', async () => {
    const activeRequest = deferred<OrdersPage>()
    mockListOrders.mockReturnValue(activeRequest.promise)
    const { unmount } = render(<PedidosAdminPage />)

    await waitFor(() => expect(mockListOrders).toHaveBeenCalledTimes(1))
    const [, options] = mockListOrders.mock.calls[0]
    unmount()

    // Fails if navigating away leaves the active orders request in flight.
    expect(options.signal.aborted).toBe(true)
  })

  it('updates the order status optimistically when the select changes', async () => {
    mockListOrders.mockResolvedValueOnce(ordersPage([sampleOrder]))
    const user = userEvent.setup()
    render(<PedidosAdminPage />)

    await waitFor(() => expect(screen.getByText('MIM-001')).toBeInTheDocument())

    const statusSelect = screen.getByRole('combobox') as HTMLSelectElement
    await user.selectOptions(statusSelect, 'shipped')

    await waitFor(() => expect(mockUpdateStatus).toHaveBeenCalledWith('MIM-001', 'shipped'))
  })

  it('submits the tracking number when the confirm button is clicked', async () => {
    mockListOrders.mockResolvedValueOnce(ordersPage([sampleOrder]))
    const user = userEvent.setup()
    render(<PedidosAdminPage />)

    const trackingInput = await screen.findByPlaceholderText('Guía...')
    await user.type(trackingInput, 'GUIA-7777')
    await user.click(screen.getByRole('button', { name: '✓' }))

    // Without a carrier nothing is sent for it, so the server keeps the one it already had.
    await waitFor(() => expect(mockUpdateTracking).toHaveBeenCalledWith('MIM-001', 'GUIA-7777', undefined))
  })

  it('submits the carrier next to the tracking number', async () => {
    // Fails if customers get a tracking number without knowing which company to ask.
    mockListOrders.mockResolvedValueOnce(ordersPage([sampleOrder]))
    const user = userEvent.setup()
    render(<PedidosAdminPage />)

    await user.type(await screen.findByPlaceholderText('Transportadora...'), 'Servientrega')
    await user.type(screen.getByPlaceholderText('Guía...'), 'GUIA-7777')
    await user.click(screen.getByRole('button', { name: '✓' }))

    await waitFor(() => expect(mockUpdateTracking).toHaveBeenCalledWith('MIM-001', 'GUIA-7777', 'Servientrega'))
    expect(screen.getByPlaceholderText('Transportadora...')).toHaveValue('')
  })

  it('asks for the tracking number when only the carrier is typed', async () => {
    // Fails if staff believe that the carrier was saved when nothing was sent.
    mockListOrders.mockResolvedValueOnce(ordersPage([sampleOrder]))
    const alertSpy = jest.spyOn(window, 'alert').mockImplementation(() => {})
    const user = userEvent.setup()
    render(<PedidosAdminPage />)

    await user.type(await screen.findByLabelText('Transportadora'), 'Servientrega')
    await user.click(screen.getByRole('button', { name: '✓' }))

    expect(alertSpy).toHaveBeenCalledWith('Escribe también el número de guía para guardar la transportadora.')
    expect(mockUpdateTracking).toHaveBeenCalledTimes(0)
    alertSpy.mockRestore()
  })

  it('does not submit tracking when the input is empty', async () => {
    // quality: allow-mock-only (not calling the tracking service is the validation contract for an empty input)
    mockListOrders.mockResolvedValueOnce(ordersPage([sampleOrder]))
    const user = userEvent.setup()
    render(<PedidosAdminPage />)

    await waitFor(() => expect(screen.getByText('MIM-001')).toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: '✓' }))

    expect(mockUpdateTracking).not.toHaveBeenCalled()
  })

  it('alerts when updateStatus rejects', async () => {
    mockListOrders.mockResolvedValueOnce(ordersPage([sampleOrder]))
    mockUpdateStatus.mockRejectedValueOnce(new Error('nope'))
    const alertSpy = jest.spyOn(window, 'alert').mockImplementation(() => {})
    const user = userEvent.setup()
    render(<PedidosAdminPage />)

    await waitFor(() => expect(screen.getByText('MIM-001')).toBeInTheDocument())
    await user.selectOptions(screen.getByRole('combobox'), 'cancelled')

    await waitFor(() => expect(alertSpy).toHaveBeenCalledWith('No se pudo actualizar el estado.'))
    alertSpy.mockRestore()
  })

  it('alerts when updateTracking rejects', async () => {
    mockListOrders.mockResolvedValueOnce(ordersPage([sampleOrder]))
    mockUpdateTracking.mockRejectedValueOnce(new Error('nope'))
    const alertSpy = jest.spyOn(window, 'alert').mockImplementation(() => {})
    const user = userEvent.setup()
    render(<PedidosAdminPage />)

    const trackingInput = await screen.findByPlaceholderText('Guía...')
    await user.type(trackingInput, 'X-1')
    await user.click(screen.getByRole('button', { name: '✓' }))

    await waitFor(() => expect(alertSpy).toHaveBeenCalledWith('No se pudo actualizar la guía.'))
    alertSpy.mockRestore()
  })

  it('opens the order detail modal when a row is clicked', async () => {
    mockListOrders.mockResolvedValueOnce(ordersPage([sampleOrder]))
    const user = userEvent.setup()
    render(<PedidosAdminPage />)

    await waitFor(() => expect(screen.getByTestId('order-row-MIM-001')).toBeInTheDocument())
    await user.click(screen.getByTestId('order-row-MIM-001'))

    await waitFor(() => expect(mockGetOrderDetail).toHaveBeenCalledWith('MIM-001'))
    expect(await screen.findByRole('dialog', { name: /Detalle del pedido MIM-001/i })).toBeInTheDocument()
  })

  it('renders the item size and color in the detail modal', async () => {
    mockListOrders.mockResolvedValueOnce(ordersPage([sampleOrder]))
    const user = userEvent.setup()
    render(<PedidosAdminPage />)

    await waitFor(() => expect(screen.getByTestId('order-row-MIM-001')).toBeInTheDocument())
    await user.click(screen.getByTestId('order-row-MIM-001'))

    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('Osito Coral')
    expect(dialog).toHaveTextContent('Mediano')
    expect(dialog).toHaveTextContent('Rosa Coral')
  })

  it.each([
    {
      order: 'a deposit that nobody has paid yet',
      detail: { discount_amount: 12500, payment: { ...sampleOrderDetail.payment, status: 'pending' } },
      shown: { discount: '—', online: '$125.000', status: 'Pendiente' },
    },
    {
      order: 'a full payment',
      detail: { payment_mode: 'full', discount_amount: 25000, amount_paid_now: 225000, balance_amount: 0 },
      shown: { discount: '- $25.000', online: '$225.000', status: 'Aprobado' },
    },
    {
      order: 'an order older than the charged amount',
      detail: { amount_paid_now: 0 },
      shown: { discount: '—', online: '$125.000', status: 'Aprobado' },
    },
  ])('shows the payment of $order as it is', async ({ detail, shown }) => {
    // Fails if staff read a discount nobody was given, an amount that is not the one of the order, or a status in English.
    mockListOrders.mockResolvedValueOnce(ordersPage([sampleOrder]))
    mockGetOrderDetail.mockResolvedValueOnce({ ...sampleOrderDetail, ...detail })
    const user = userEvent.setup()
    render(<PedidosAdminPage />)
    await user.click(await screen.findByTestId('order-row-MIM-001'))
    const dialog = within(await screen.findByRole('dialog'))
    const valueOf = (label: string) => dialog.getByText(label).nextElementSibling

    await dialog.findByText('Estado de pago')

    expect(valueOf('Descuento (pago completo)')).toHaveTextContent(shown.discount)
    expect(valueOf('Pago en línea (Wompi)')).toHaveTextContent(shown.online)
    expect(valueOf('Estado de pago')).toHaveTextContent(shown.status)
  })

  it('renders an audio player with the uploaded audio URL in the detail modal', async () => {
    mockListOrders.mockResolvedValueOnce(ordersPage([sampleOrder]))
    const user = userEvent.setup()
    render(<PedidosAdminPage />)

    await waitFor(() => expect(screen.getByTestId('order-row-MIM-001')).toBeInTheDocument())
    await user.click(screen.getByTestId('order-row-MIM-001'))

    await screen.findByTestId('item-audio')
    expect(screen.getByTestId('audio-player')).toHaveAttribute('src', 'http://example.com/audio/1.mp3')
  })

  it('shows an error in the detail modal when getOrderDetail rejects', async () => {
    mockListOrders.mockResolvedValueOnce(ordersPage([sampleOrder]))
    mockGetOrderDetail.mockRejectedValueOnce(new Error('boom'))
    const user = userEvent.setup()
    render(<PedidosAdminPage />)

    await waitFor(() => expect(screen.getByTestId('order-row-MIM-001')).toBeInTheDocument())
    await user.click(screen.getByTestId('order-row-MIM-001'))

    expect(await screen.findByText(/No se pudo cargar el detalle del pedido/i)).toBeInTheDocument()
  })

  it('does not open the detail modal when the status select is changed', async () => {
    // quality: allow-mock-only (changing status must not request order details; the service boundary is the contract)
    mockListOrders.mockResolvedValueOnce(ordersPage([sampleOrder]))
    const user = userEvent.setup()
    render(<PedidosAdminPage />)

    await waitFor(() => expect(screen.getByText('MIM-001')).toBeInTheDocument())
    await user.selectOptions(screen.getByRole('combobox'), 'shipped')

    expect(mockGetOrderDetail).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})


describe('order detail request lifecycle', () => {
  const secondOrder = { ...sampleOrder, order_number: 'MIM-002', customer_name: 'Cliente B' }
  const secondDetail = {
    ...sampleOrderDetail, ...secondOrder, address: 'Dirección B',
    items: [{ ...sampleOrderDetail.items[0], peluch_title: 'Peluche B', has_corazon: true, corazon_phrase: 'Frase B' }],
  }

  beforeEach(() => {
    jest.clearAllMocks()
    mockListOrders.mockResolvedValue(ordersPage([sampleOrder, secondOrder]))
  })

  async function switchOrders(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByTestId('order-row-MIM-001'))
    await screen.findByText('Cargando detalle…')
    await user.click(screen.getByRole('button', { name: 'Cerrar' }))
    await user.click(screen.getByTestId('order-row-MIM-002'))
    return screen.getByRole('dialog', { name: 'Detalle del pedido MIM-002' })
  }

  it('keeps the selected order details after a previous order resolves late', async () => {
    const first = deferred<typeof sampleOrderDetail>()
    const second = deferred<typeof secondDetail>()
    mockGetOrderDetail.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const user = userEvent.setup()
    await act(async () => { render(<PedidosAdminPage />) })
    const dialog = await switchOrders(user)

    await act(async () => { second.resolve(secondDetail) })
    await act(async () => { first.resolve(sampleOrderDetail) })

    expect(dialog).toHaveTextContent('Cliente B')
    expect(dialog).toHaveTextContent('Dirección B')
    expect(dialog).toHaveTextContent('Frase B')
    expect(dialog).not.toHaveTextContent('María García')
    expect(dialog).not.toHaveTextContent('Osito Coral')
  })

  it.each([
    { outcome: 'resolves', settle: (request: ReturnType<typeof deferred<typeof sampleOrderDetail>>) => request.resolve(sampleOrderDetail) },
    { outcome: 'rejects', settle: (request: ReturnType<typeof deferred<typeof sampleOrderDetail>>) => request.reject(new Error('old request')) },
  ])('keeps the current loading state when the old request $outcome', async ({ settle }) => {
    const first = deferred<typeof sampleOrderDetail>()
    const second = deferred<typeof secondDetail>()
    mockGetOrderDetail.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const user = userEvent.setup()
    await act(async () => { render(<PedidosAdminPage />) })
    const dialog = await switchOrders(user)

    await act(async () => { settle(first) })

    expect(within(dialog).getByText('Cargando detalle…')).toBeVisible()
    expect(dialog).not.toHaveTextContent('No se pudo cargar el detalle del pedido.')
    expect(dialog).not.toHaveTextContent('María García')
    await act(async () => { second.resolve(secondDetail) })
    expect(dialog).toHaveTextContent('Cliente B')
  })

  it('preserves the current request error after an obsolete success', async () => {
    const first = deferred<typeof sampleOrderDetail>()
    const second = deferred<typeof secondDetail>()
    mockGetOrderDetail.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const user = userEvent.setup()
    await act(async () => { render(<PedidosAdminPage />) })
    const dialog = await switchOrders(user)

    await act(async () => { second.reject(new Error('current failure')) })
    await act(async () => { first.resolve(sampleOrderDetail) })

    expect(within(dialog).getByText('No se pudo cargar el detalle del pedido.')).toBeVisible()
    expect(dialog).not.toHaveTextContent('Cargando detalle…')
    expect(dialog).not.toHaveTextContent('María García')
    await user.click(within(dialog).getByRole('button', { name: 'Cerrar' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('keeps a reopened order loading until its new request completes', async () => {
    const first = deferred<typeof sampleOrderDetail>()
    const reopened = deferred<typeof sampleOrderDetail>()
    mockGetOrderDetail.mockReturnValueOnce(first.promise).mockReturnValueOnce(reopened.promise)
    const user = userEvent.setup()
    await act(async () => { render(<PedidosAdminPage />) })
    await user.click(await screen.findByTestId('order-row-MIM-001'))
    await user.click(screen.getByRole('button', { name: 'Cerrar' }))
    await user.click(screen.getByTestId('order-row-MIM-001'))

    await act(async () => { first.resolve(sampleOrderDetail) })

    expect(screen.getByText('Cargando detalle…')).toBeVisible()
    expect(screen.queryByText('Osito Coral')).not.toBeInTheDocument()
    await act(async () => { reopened.resolve(sampleOrderDetail) })
    expect(screen.getByRole('dialog')).toHaveTextContent('Osito Coral')
  })
})
