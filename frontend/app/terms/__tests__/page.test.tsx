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

  it('describes the two ways to pay and the means that Wompi offers', () => {
    // Fails if the terms name a fixed deposit, or a way to pay that the shop does not have.
    render(<TermsPage />)
    expect(screen.getByText(/eliges una de dos formas de pago/)).toHaveTextContent(
      'El pago en línea se hace por Wompi, con tarjeta de crédito o débito, PSE, Nequi o Bancolombia.',
    )
  })

  it('says what a customer gets back when a peluch comes with a defect', () => {
    // Fails if the terms promise the new peluch and the money at once, or speak only of the deposit.
    render(<TermsPage />)
    expect(screen.getByText(/no aceptamos devoluciones por cambio de opinión/)).toHaveTextContent(
      'lo reemplazamos sin costo alguno o, si lo prefieres, te devolvemos todo lo que pagaste.',
    )
  })

  it('renders a contact page link at the bottom', () => {
    render(<TermsPage />)
    expect(screen.getByRole('link', { name: /Contáctanos/i })).toHaveAttribute('href', '/contact')
  })

  it('promises only the notices that the shop always sends', () => {
    // Fails if the terms announce messages by WhatsApp or one for each stage: the shop does not send them.
    render(<TermsPage />)
    expect(screen.getByText(/desde la confirmación de tu pago/)).toHaveTextContent(
      'Te avisamos por correo cuando confirmamos tu pago y cuando despachamos tu pedido, y te mandamos su número de guía en cuanto está disponible.',
    )
  })
})
