import { describe, expect, it } from '@jest/globals'

import { peluchSaveErrorMessage } from '../peluchSaveError'

const refused = (data: unknown) => ({ response: { status: 400, data } })

describe('peluchSaveErrorMessage', () => {
  it('asks for another slug when a plush already has it', () => {
    // Fails if the shop reads the English message of the server.
    const error = refused({ slug: ['peluch with this slug already exists.'] })

    expect(peluchSaveErrorMessage(error)).toBe('Ya hay otro peluche con ese slug. Cámbialo en «Slug (URL)» y guarda de nuevo.')
  })

  it('names each refused field as the form does, once', () => {
    // Fails if the shop has to guess what "size_prices_data" is, or reads the same name twice.
    const error = refused({
      slug: ['Enter a valid slug.'],
      size_prices_data: [{ price: ['A valid integer is required.'] }],
      huella_extra_cost: ['A valid integer is required.'],
      audio_extra_cost: ['A valid integer is required.'],
    })

    expect(peluchSaveErrorMessage(error)).toBe('No se pudo guardar. Revisa «Slug (URL)», «Tallas y precios», «Personalizaciones».')
  })

  it('says how to keep the text when the session has ended', () => {
    // Fails if the shop leaves the page to sign in and loses what it wrote.
    const error = { response: { status: 403, data: { detail: 'Admin access required.' } } }

    expect(peluchSaveErrorMessage(error)).toBe(
      'Tu sesión se cerró. Entra de nuevo en otra pestaña y vuelve a guardar en ésta: así no pierdes lo que escribiste.',
    )
  })

  it('does not show the page of a server that is down', () => {
    // Fails if the shop reads HTML.
    const error = { response: { status: 502, data: '<html>502 Bad Gateway</html>' } }

    expect(peluchSaveErrorMessage(error)).toBe('No se pudo guardar el peluche. Intenta de nuevo.')
  })
})
