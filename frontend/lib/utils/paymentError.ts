import { isAxiosError } from 'axios'

/** What the buyer types for each method. Bancolombia asks for nothing on our page. */
const WHAT_TO_CHECK: Record<string, string | undefined> = {
  CARD: 'los datos de tu tarjeta',
  NEQUI: 'tu número de celular Nequi',
  PSE: 'tu banco y tu número de documento',
}

/** Says the same time as the server, which answers with `RESULT_UNKNOWN` to whoever tries again before that. */
const UNKNOWN_RESULT =
  'No sabemos si tu pago entró, y puede tardar hasta media hora en saberse. No hagas otro pedido. Mira en Nequi o en tu banco: si el cobro está, no pagues de nuevo; si no está, intenta otra vez aquí.'

type FailedPayment = {
  message?: string
  response?: { status?: number; data?: { detail?: string; wompi_detail?: string } }
}

/**
 * Tell the buyer why a payment did not go through, and what to do next.
 *
 * `wompi_detail` is what Wompi answered to the server: a code with a list of fields, or a whole HTML
 * page when Wompi is down. It is meant for the logs, so the buyer never reads it.
 */
export function paymentErrorMessage(error: unknown, method: string): string {
  const { message, response } = error as FailedPayment
  const detail = response?.data?.detail
  const answer = response?.data?.wompi_detail ?? ''

  const refused = answer.includes('INPUT_VALIDATION_ERROR')
  // Each field comes in quotes, so `reference_one`, which only PSE has, is not taken for `reference`.
  const names = (field: string) => answer.includes(`'${field}'`)

  if (refused && (names('acceptance_token') || names('accept_personal_auth'))) {
    // The page asks Wompi for both when it opens, and they expire.
    return 'No se hizo el pago. Recarga esta página e intenta de nuevo.'
  }
  // Every try of an order goes with the same reference: if it was used, an earlier one did reach Wompi.
  if (refused && !names('reference')) {
    const typed = WHAT_TO_CHECK[method]
    return typed
      ? `Wompi no aceptó el pago. Revisa ${typed}, o intenta con otro método.`
      : 'Wompi no aceptó el pago. Intenta con otro método.'
  }
  // Below 500 our server decided by itself, before asking Wompi, and says why.
  if (detail && (response?.status ?? 0) < 500) return detail
  if (response || isAxiosError(error)) return UNKNOWN_RESULT

  // A card goes to Wompi first, and nothing has been charged yet. `fetch` fails with a TypeError.
  if (error instanceof TypeError) return 'No pudimos conectarnos con Wompi. Revisa tu conexión e intenta de nuevo.'
  return message || 'No pudimos procesar el pago. Intenta de nuevo.'
}
