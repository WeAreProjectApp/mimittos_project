import { describe, it, expect, beforeEach, afterEach } from '@jest/globals'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import ContactForm from '../ContactForm'

describe('ContactForm', () => {
  let openedUrls: URL[]

  beforeEach(() => {
    openedUrls = []
    jest.spyOn(window, 'open').mockImplementation((url) => {
      openedUrls.push(new URL(String(url)))
      return null
    })
  })

  afterEach(() => { jest.restoreAllMocks() })

  it('opens the store WhatsApp chat with everything the visitor wrote', async () => {
    // Fails if the message reaches nobody: the page reloads, or the chat opens empty or for another number.
    const user = userEvent.setup()
    render(<ContactForm />)

    await user.type(screen.getByLabelText('Nombre completo'), 'Ana García')
    await user.type(screen.getByLabelText('Correo electrónico'), 'ana@test.com')
    await user.selectOptions(screen.getByLabelText('Asunto'), 'Garantía o reparación')
    await user.type(screen.getByLabelText('Mensaje'), 'Se descosió una oreja & quiero arreglarla')
    await user.click(screen.getByRole('button', { name: 'Enviar por WhatsApp' }))

    expect(openedUrls.map((url) => `${url.origin}${url.pathname}`)).toEqual(['https://wa.me/573244790777'])
    expect(openedUrls[0].searchParams.get('text')).toBe(
      'Hola, soy Ana García (ana@test.com).\nAsunto: Garantía o reparación\n\nSe descosió una oreja & quiero arreglarla',
    )
  })

  it('does not ask for an email to write to the store', async () => {
    // Fails if someone without an email at hand cannot send the message, or sends an empty pair of brackets.
    const user = userEvent.setup()
    render(<ContactForm />)

    await user.type(screen.getByLabelText('Nombre completo'), 'Ana García')
    await user.type(screen.getByLabelText('Mensaje'), 'Hola')
    await user.click(screen.getByRole('button', { name: 'Enviar por WhatsApp' }))

    expect(openedUrls[0].searchParams.get('text')).toBe('Hola, soy Ana García.\nAsunto: Consulta sobre un pedido\n\nHola')
  })

  it('sends only the message, and to the store, when the browser submits the form by itself', async () => {
    // Fails if pressing the button before the page code loads loses the message, or leaves a name and an email in an address.
    const user = userEvent.setup()
    render(<ContactForm />)

    await user.type(screen.getByLabelText('Nombre completo'), 'Ana García')
    await user.type(screen.getByLabelText('Correo electrónico'), 'ana@test.com')
    await user.type(screen.getByLabelText('Mensaje'), 'Hola')

    const form = screen.getByRole<HTMLButtonElement>('button', { name: 'Enviar por WhatsApp' }).form!
    expect(form).toHaveAttribute('action', 'https://wa.me/573244790777')
    expect(Array.from(new FormData(form).entries())).toEqual([['text', 'Hola']])
  })
})
