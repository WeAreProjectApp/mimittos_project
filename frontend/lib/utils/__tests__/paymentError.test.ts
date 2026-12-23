import { describe, expect, it } from '@jest/globals'
import { AxiosError } from 'axios'

import { paymentErrorMessage } from '../paymentError'

const SERVER_MESSAGE = 'Error procesando el pago. Por favor intenta de nuevo.'

const answered = (status: number, data: unknown) => ({
  message: `Request failed with status code ${status}`,
  response: { status, data },
})

const refusedByWompi: { method: string; expected: string }[] = [
  { method: 'CARD', expected: 'Wompi no aceptó el pago. Revisa los datos de tu tarjeta, o intenta con otro método.' },
  { method: 'NEQUI', expected: 'Wompi no aceptó el pago. Revisa tu número de celular Nequi, o intenta con otro método.' },
  { method: 'PSE', expected: 'Wompi no aceptó el pago. Revisa tu banco y tu número de documento, o intenta con otro método.' },
  { method: 'BANCOLOMBIA_TRANSFER', expected: 'Wompi no aceptó el pago. Intenta con otro método.' },
]

const withoutAnAnswer: { name: string; error: unknown }[] = [
  { name: 'the connection drops', error: new AxiosError('Network Error') },
  { name: 'something else answers for the server', error: answered(504, '<html>504 Gateway Time-out</html>') },
]

describe('paymentErrorMessage', () => {
  it.each(refusedByWompi)('says what to check when Wompi refuses a $method payment', ({ method, expected }) => {
    // Fails if the buyer reads the code and the field names that Wompi sends.
    const wompi_detail = "INPUT_VALIDATION_ERROR | {'payment_method': ['is invalid']}"

    expect(paymentErrorMessage(answered(502, { detail: SERVER_MESSAGE, wompi_detail }), method)).toBe(expected)
  })

  it('keeps the message of the server when Wompi is down', () => {
    // Fails if the buyer reads the HTML page of a broken gateway.
    const wompi_detail = '<html>502 Bad Gateway</html>'

    expect(paymentErrorMessage(answered(502, { detail: SERVER_MESSAGE, wompi_detail }), 'PSE')).toBe(SERVER_MESSAGE)
  })

  it('keeps the reason that the server gives by itself', () => {
    // Fails if someone who already paid is told anything else.
    const error = answered(400, { detail: 'Este pedido ya fue pagado.' })

    expect(paymentErrorMessage(error, 'NEQUI')).toBe('Este pedido ya fue pagado.')
  })

  it.each(withoutAnAnswer)('asks to look before paying again when $name', ({ error }) => {
    // Fails if a buyer who may have been charged is only told to try again.
    expect(paymentErrorMessage(error, 'NEQUI')).toBe(
      'Se cortó la conexión y no sabemos si tu pago entró. Recarga esta página antes de intentar otra vez: si entró, verás tu pedido.',
    )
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
