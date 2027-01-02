import { describe, it, expect } from '@jest/globals'
import { render, screen } from '@testing-library/react'
import TermsPage from '../page'

describe('TermsPage', () => {
  it('renders the Términos y Condiciones h1 heading', () => {
    render(<TermsPage />)
    expect(screen.getByRole('heading', { level: 1, name: /Términos y Condiciones/i })).toBeInTheDocument()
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
