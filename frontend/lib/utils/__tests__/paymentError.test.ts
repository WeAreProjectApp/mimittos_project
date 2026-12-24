import { describe, expect, it } from '@jest/globals'
import { AxiosError } from 'axios'

import { paymentErrorMessage } from '../paymentError'

const answered = (status: number, data: unknown) => ({
  message: `Request failed with status code ${status}`,
  response: { status, data },
})
/** The answer of our server when Wompi does not take a payment. */
const fromWompi = (wompi_detail: string) =>
  answered(502, { detail: 'Error procesando el pago. Por favor intenta de nuevo.', wompi_detail })

const refusedData: { method: string; expected: string }[] = [
  { method: 'CARD', expected: 'Wompi no aceptó el pago. Revisa los datos de tu tarjeta, o intenta con otro método.' },
  { method: 'NEQUI', expected: 'Wompi no aceptó el pago. Revisa tu número de celular Nequi, o intenta con otro método.' },
  { method: 'PSE', expected: 'Wompi no aceptó el pago. Revisa tu banco y tu número de documento, o intenta con otro método.' },
  { method: 'BANCOLOMBIA_TRANSFER', expected: 'Wompi no aceptó el pago. Intenta con otro método.' },
]

const unknownResults: { name: string; error: unknown }[] = [
  {
    name: 'an earlier try reached Wompi',
    error: fromWompi("INPUT_VALIDATION_ERROR | {'reference': ['La referencia ya ha sido usada']}"),
  },
  { name: 'our server gets no answer from Wompi', error: fromWompi('') },
  { name: 'Wompi is down', error: fromWompi('<html>502 Bad Gateway</html>') },
  { name: 'something else answers for our server', error: answered(504, '<html>504 Gateway Time-out</html>') },
  { name: 'the connection drops', error: new AxiosError('Network Error') },
]

describe('paymentErrorMessage', () => {
  it.each(refusedData)('says what to check when Wompi refuses a $method payment', ({ method, expected }) => {
    // Fails if the buyer reads the code and the field names that Wompi sends.
    const error = fromWompi("INPUT_VALIDATION_ERROR | {'payment_method': {'reference_one': ['is invalid']}}")

    expect(paymentErrorMessage(error, method)).toBe(expected)
  })

  it.each(['acceptance_token', 'accept_personal_auth'])('asks to load the page again when %s has expired', (field) => {
    // Fails if someone who left the page open is told that their own data is wrong.
    const error = fromWompi(`INPUT_VALIDATION_ERROR | {'${field}': ['is invalid']}`)

    expect(paymentErrorMessage(error, 'NEQUI')).toBe('No se hizo el pago. Recarga esta página e intenta de nuevo.')
  })

  it.each(unknownResults)('asks to look for the charge before paying again when $name', ({ error }) => {
    // Fails if a buyer who may have been charged is told to try again.
    expect(paymentErrorMessage(error, 'NEQUI')).toBe(
      'No sabemos si tu pago entró, y puede tardar hasta media hora en saberse. No hagas otro pedido. Mira en Nequi o en tu banco: si el cobro está, no pagues de nuevo; si no está, intenta otra vez aquí.',
    )
  })

  it('keeps the reason that our server gives by itself', () => {
    // Fails if someone who already paid is told anything else.
    const error = answered(400, { detail: 'Este pedido ya fue pagado.' })

    expect(paymentErrorMessage(error, 'NEQUI')).toBe('Este pedido ya fue pagado.')
  })

  it('shows what Wompi says about a mistyped card', () => {
    // Fails if the reason of a refused card is lost: it comes in Spanish and names the field.
    expect(paymentErrorMessage(new Error('Número de tarjeta inválido.'), 'CARD')).toBe('Número de tarjeta inválido.')
  })

  it('asks to check the connection when the card never reached Wompi', () => {
    // Fails if the buyer reads the English message of the browser.
    expect(paymentErrorMessage(new TypeError('Failed to fetch'), 'CARD')).toBe(
      'No pudimos conectarnos con Wompi. Revisa tu conexión e intenta de nuevo.',
    )
  })
})
