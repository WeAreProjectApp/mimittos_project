import { describe, it, expect, beforeEach } from '@jest/globals'
import { render, screen, fireEvent } from '@testing-library/react'

jest.mock('next/image', () => ({
  __esModule: true,
  // eslint-disable-next-line @next/next/no-img-element
  default: ({ alt }: { alt: string }) => <img alt={alt} />,
}))

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}))

jest.mock('@/lib/services/http', () => ({
  api: { get: jest.fn().mockResolvedValue({ data: [] }) },
}))

jest.mock('@/components/ui/motion', () => ({
  FadeUp: ({ children, ...p }: { children: React.ReactNode; [k: string]: unknown }) => <div {...p}>{children}</div>,
  FadeIn: ({ children, ...p }: { children: React.ReactNode; [k: string]: unknown }) => <div {...p}>{children}</div>,
  SlideIn: ({ children, ...p }: { children: React.ReactNode; [k: string]: unknown }) => <div {...p}>{children}</div>,
  StaggerContainer: ({ children, ...p }: { children: React.ReactNode; [k: string]: unknown }) => <div {...p}>{children}</div>,
  StaggerItem: ({ children, ...p }: { children: React.ReactNode; [k: string]: unknown }) => <div {...p}>{children}</div>,
}))

import HomePage from '../page'

describe('HomePage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('renders hero heading', () => {
    render(<HomePage />)
    const h1 = screen.getByRole('heading', { level: 1 })
    expect(h1).toBeInTheDocument()
    expect(h1).toHaveTextContent(/recuerdo/i)
  })

  it('renders explore catalog link pointing to /catalog', () => {
    render(<HomePage />)
    const link = screen.getByRole('link', { name: /Explorar catálogo/i })
    expect(link).toHaveAttribute('href', '/catalog')
  })

  it('renders design your peluche link pointing to peluche detail or catalog fallback', () => {
    render(<HomePage />)
    const links = screen.getAllByRole('link', { name: /Diseña tu peluche/i })
    expect(links[0].getAttribute('href')).toMatch(/^\/(peluches\/|catalog)/)
  })

  it('shows first FAQ answer open by default', () => {
    render(<HomePage />)
    expect(screen.getByText(/Estamos en Bogotá/i)).toBeInTheDocument()
  })

  it('renders all FAQ questions', () => {
    render(<HomePage />)
    expect(screen.getByText(/Dónde están ubicados/i)).toBeInTheDocument()
    expect(screen.getByText(/envíos a todo Colombia/i)).toBeInTheDocument()
    expect(screen.getByText(/puedo personalizar/i)).toBeInTheDocument()
  })

  it('answers what the shipping costs with the rule that the shop charges', () => {
    // Fails if the answer promises again a price by city, or a payment to the carrier, that the cart does not follow.
    render(<HomePage />)
    fireEvent.click(screen.getByText(/Cuánto vale el envío/i))
    expect(screen.getByText(/El envío tiene un valor fijo/)).toHaveTextContent(
      'El envío tiene un valor fijo por cada peluche, según su talla, igual para toda Colombia, y lo ves en el carrito antes de pagar. ' +
        'Si pagas todo tu pedido, el envío va incluido en ese pago; si eliges el abono, lo pagas junto con el saldo al recibirlo.',
    )
  })

  it('hides first FAQ answer after clicking its container', () => {
    // quality: allow-negation-only (the answer is present before the click and its removal is the accordion contract)
    render(<HomePage />)
    const firstAnswer = screen.getByText(/Estamos en Bogotá/i)
    fireEvent.click(firstAnswer.closest('[style*="cursor: pointer"]')! as HTMLElement)
    expect(screen.queryByText(/Estamos en Bogotá/i)).not.toBeInTheDocument()
  })
})
