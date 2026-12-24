import { describe, it, expect } from '@jest/globals'
import { render, screen } from '@testing-library/react'
import TermsPage from '../page'

describe('TermsPage', () => {
  it('renders the Términos y Condiciones h1 heading', () => {
    render(<TermsPage />)
    expect(screen.getByRole('heading', { level: 1, name: /Términos y Condiciones/i })).toBeInTheDocument()
  })

  it('states the shipping cost that the shop charges', () => {
    // Fails if the terms promise a price by city, or a free shipping, that the cart does not give.
    render(<TermsPage />)
    expect(
      screen.getByText(/El costo de envío es un valor fijo por cada peluche, según su talla, igual para todas las ciudades/),
    ).toHaveTextContent(
      'Si pagas el total de tu pedido, el envío va incluido en ese pago; si eliges el abono, se paga junto con el saldo al recibirlo.',
    )
  })

  it('renders a contact page link at the bottom', () => {
    render(<TermsPage />)
    expect(screen.getByRole('link', { name: /Contáctanos/i })).toHaveAttribute('href', '/contact')
  })
})
