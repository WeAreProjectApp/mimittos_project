import { roundToHundred, computeDeposit, onlinePaymentAmount, orderTotal } from '@/lib/utils/pricing'

describe('roundToHundred', () => {
  it.each([[25050, 25000], [25150, 25200], [25049, 25000], [25051, 25100]])(
    'matches the charged rounding for %s COP', (value, expected) => {
      expect(roundToHundred(value)).toBe(expected)
    },
  )
  it('rounds 99999 up to 100000', () => {
    expect(roundToHundred(99999)).toBe(100000)
  })

  it('leaves a multiple of 100 unchanged', () => {
    expect(roundToHundred(80000)).toBe(80000)
  })

  it.each([
    [4250, 4200], [4350, 4400], [14250, 14200], [17750, 17800], [850, 800],
  ])('rounds the tie %i to %i, as the server does', (value, rounded) => {
    // Fails if the cart shows an amount that is not the one charged. test_order_service.py holds the same table.
    expect(roundToHundred(value)).toBe(rounded)
  })
})

describe('computeDeposit', () => {
  it('matches the charged deposit for a halfway price', () => {
    expect(computeDeposit(50100, 50)).toBe(25000)
  })
  it('returns 30% of the total rounded to the nearest 100', () => {
    expect(computeDeposit(80000, 30)).toBe(24000)
  })

  it('returns 50% of the total when pct is 50', () => {
    expect(computeDeposit(81000, 50)).toBe(40500)
  })

  it('rounds the 50% of an odd total to the nearest 100', () => {
    expect(computeDeposit(81234, 50)).toBe(40600)
  })
})

describe('onlinePaymentAmount', () => {
  it('returns what was charged for an order paid in full', () => {
    // Fails if someone who paid everything is shown the deposit they did not choose.
    expect(onlinePaymentAmount({ payment_mode: 'full', amount_paid_now: 115200, deposit_amount: 64000 })).toBe(115200)
  })

  it('returns the deposit of an order older than the charged amount', () => {
    // Fails if the orders created before that field existed are shown as $0.
    expect(onlinePaymentAmount({ payment_mode: 'deposit', amount_paid_now: 0, deposit_amount: 64000 })).toBe(64000)
  })
})

describe('orderTotal', () => {
  it('adds the shipping, which a deposit leaves for the delivery', () => {
    // Products for 200000, half paid now, 15000 of shipping. Fails if the shipping is left out of the total.
    expect(orderTotal({ payment_mode: 'deposit', amount_paid_now: 100000, deposit_amount: 100000, balance_amount: 115000 })).toBe(215000)
  })

  it('takes off the discount of a full payment', () => {
    // Products for 200000, 10000 of discount, 15000 of shipping. Fails if the total ignores the discount.
    expect(orderTotal({ payment_mode: 'full', amount_paid_now: 205000, deposit_amount: 100000, balance_amount: 0 })).toBe(205000)
  })
})
