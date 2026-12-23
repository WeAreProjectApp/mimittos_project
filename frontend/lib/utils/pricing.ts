import type { OrderListItem, PaymentMode } from '../types'

export function roundToHundred(value: number): number {
  // Match Python's nearest-even rounding, which determines the actual charge.
  const hundreds = value / 100
  const lower = Math.floor(hundreds)
  const rounded = hundreds - lower === 0.5
    ? lower + (lower % 2 === 0 ? 0 : 1)
    : Math.round(hundreds)
  return rounded * 100
}

export function computeDeposit(total: number, depositPct: number): number {
  return roundToHundred((total * depositPct) / 100)
}

/** Name of what the customer pays online: the whole order or a deposit. */
export function onlinePaymentLabel(mode?: PaymentMode): string {
  return mode === 'full' ? 'Pago completo' : 'Abono'
}

/** What the customer pays online. Orders older than `amount_paid_now` hold 0 there, and all of them are deposits. */
export function onlinePaymentAmount(order: Pick<OrderListItem, 'payment_mode' | 'amount_paid_now' | 'deposit_amount'>): number {
  return order.payment_mode === 'full' ? order.amount_paid_now : order.deposit_amount
}

/** What the order costs the customer in all: the online payment plus the balance, which already hold shipping and discount. `total_amount` is only the products. */
export function orderTotal(order: Pick<OrderListItem, 'payment_mode' | 'amount_paid_now' | 'deposit_amount' | 'balance_amount'>): number {
  return onlinePaymentAmount(order) + order.balance_amount
}
