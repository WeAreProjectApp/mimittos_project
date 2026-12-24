import { describe, expect, it } from '@jest/globals'

import { peluchSaveErrorMessage } from '../peluchSaveError'

const refused = (data: unknown) => ({ response: { status: 400, data } })

const writtenByOurServer: { name: string; data: unknown; expected: string }[] = [
  {
    name: 'there are 4 featured ones already',
    data: { detail: 'Solo se pueden tener máximo 4 peluches destacados.' },
    expected: 'Solo se pueden tener máximo 4 peluches destacados.',
  },
  {
    name: 'one of its sizes was deleted',
    data: { size_prices_data: ['Una talla ya no existe. Actualiza el formulario antes de guardar.'] },
    expected: 'Una talla ya no existe. Actualiza el formulario antes de guardar.',
  },
]

describe('peluchSaveErrorMessage', () => {
  it('asks for another slug when a plush already has it', () => {
    // Fails if the shop reads the English message of the server.
    const error = refused({ slug: ['peluch with this slug already exists.'] })

    expect(peluchSaveErrorMessage(error)).toBe('Ya hay otro peluche con ese slug. Cámbialo en «Slug (URL)» y guarda de nuevo.')
  })

  it.each(writtenByOurServer)('keeps the reason of our server when $name', ({ data, expected }) => {
    // Fails if a rule that the shop can follow turns into a list of fields.
    expect(peluchSaveErrorMessage(refused(data))).toBe(expected)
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

  it('does not show the inner name of a field that the form does not have', () => {
    // Fails if the shop reads a word like "gallery_id".
    expect(peluchSaveErrorMessage(refused({ gallery_id: ['Invalid pk.'] }))).toBe('No se pudo guardar el peluche. Intenta de nuevo.')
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
