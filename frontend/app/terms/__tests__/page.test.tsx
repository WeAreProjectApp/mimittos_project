import { describe, it, expect } from '@jest/globals'
import { render, screen } from '@testing-library/react'
import TermsPage from '../page'

describe('TermsPage', () => {
  it('renders the Términos y Condiciones h1 heading', () => {
    render(<TermsPage />)
    expect(screen.getByRole('heading', { level: 1, name: /Términos y Condiciones/i })).toBeInTheDocument()
  })

  it('states the shipping cost that the shop charges', () => {
    // Fails if the terms promise a price by city, or hide where the cost of a shipping would show.
    render(<TermsPage />)
    expect(screen.getByText(/envíos a todo el territorio colombiano, sin costo/)).toHaveTextContent(
      'Si algún peluche llega a tener un costo de envío, lo verás en el carrito antes de pagar: se paga junto con el saldo al recibirlo, o en ese mismo momento si pagas todo tu pedido.',
    )
  })

  it('renders a contact page link at the bottom', () => {
    render(<TermsPage />)
    expect(screen.getByRole('link', { name: /Contáctanos/i })).toHaveAttribute('href', '/contact')
  })
})
