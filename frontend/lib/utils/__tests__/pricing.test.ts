import { roundToHundred, computeDeposit, onlinePaymentAmount } from '@/lib/utils/pricing'

describe('roundToHundred', () => {
  it('rounds 99999 up to 100000', () => {
    expect(roundToHundred(99999)).toBe(100000)
  })

  it('leaves a multiple of 100 unchanged', () => {
    expect(roundToHundred(80000)).toBe(80000)
  })
})

describe('computeDeposit', () => {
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
