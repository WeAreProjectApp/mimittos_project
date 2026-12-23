import { isAxiosError } from 'axios'

/** What the buyer types for each method. Bancolombia asks for nothing on our page. */
const WHAT_TO_CHECK: Record<string, string | undefined> = {
  CARD: 'los datos de tu tarjeta',
  NEQUI: 'tu número de celular Nequi',
  PSE: 'tu banco y tu número de documento',
}

type FailedPayment = {
  message?: string
  response?: { data?: { detail?: string; wompi_detail?: string } }
}

/**
 * Tell the buyer why a payment did not go through, and what to do next.
 *
 * `wompi_detail` is what Wompi answered to the server: a code with a list of fields, or a whole HTML
 * page when Wompi is down. It is meant for the logs, so the buyer never reads it.
 */
export function paymentErrorMessage(error: unknown, method: string): string {
  const { message, response } = error as FailedPayment

  if (response?.data?.wompi_detail?.includes('INPUT_VALIDATION_ERROR')) {
    const typed = WHAT_TO_CHECK[method]
    return typed
      ? `Wompi no aceptó el pago. Revisa ${typed}, o intenta con otro método.`
      : 'Wompi no aceptó el pago. Intenta con otro método.'
  }
  if (response?.data?.detail) return response.data.detail

  if (response || isAxiosError(error)) {
    // Our server did not get to answer, but the charge may have gone through. A paid order leaves the
    // payment page as soon as it loads.
    return 'Se cortó la conexión y no sabemos si tu pago entró. Recarga esta página antes de intentar otra vez: si entró, verás tu pedido.'
  }
  // A card goes to Wompi first, and nothing has been charged yet. `fetch` fails with a TypeError.
  if (error instanceof TypeError) return 'No pudimos conectarnos con Wompi. Revisa tu conexión e intenta de nuevo.'

  return message || 'No pudimos procesar el pago. Intenta de nuevo.'
}
