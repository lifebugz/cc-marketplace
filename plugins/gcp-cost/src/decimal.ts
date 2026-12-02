export type Nanos = bigint

const NANOS_PER_UNIT = 1_000_000_000n
const NANOS_PER_CENT = 10_000_000n
const MAX_NANOS_FIELD = 999_999_999
const WHOLE_NUMBER = /^-?\d+$/
const DECIMAL = /^(-?)(\d+)(?:\.(\d{1,9}))?$/

export function nanosOfMoney(
  units: string | undefined,
  nanos: number | undefined,
): Nanos {
  const whole = units ?? '0'
  const fraction = nanos ?? 0
  if (!WHOLE_NUMBER.test(whole)) {
    throw new Error(`price units "${whole}" is not a whole number`)
  }
  if (!Number.isInteger(fraction) || Math.abs(fraction) > MAX_NANOS_FIELD) {
    throw new Error(`price nanos ${String(fraction)} is out of range`)
  }
  return BigInt(whole) * NANOS_PER_UNIT + BigInt(fraction)
}

export function nanosOfDecimal(text: string): Nanos {
  const match = DECIMAL.exec(text)
  if (match === null) {
    throw new Error(`"${text}" is not a decimal with at most 9 places`)
  }
  const [, sign = '', whole = '0', fraction = ''] = match
  const size = BigInt(whole) * NANOS_PER_UNIT + BigInt(fraction.padEnd(9, '0'))
  return sign === '-' ? -size : size
}

export function exactText(amount: Nanos): string {
  const size = amount < 0n ? -amount : amount
  const whole = (size / NANOS_PER_UNIT).toString()
  const fraction = (size % NANOS_PER_UNIT)
    .toString()
    .padStart(9, '0')
    .replace(/0+$/, '')
  const sign = amount < 0n ? '-' : ''
  return fraction === '' ? `${sign}${whole}` : `${sign}${whole}.${fraction}`
}

export function centsText(amount: Nanos): string {
  const size = amount < 0n ? -amount : amount
  const cents = (size + NANOS_PER_CENT / 2n) / NANOS_PER_CENT
  const sign = amount < 0n && cents > 0n ? '-' : ''
  const whole = (cents / 100n).toString()
  const fraction = (cents % 100n).toString().padStart(2, '0')
  return `${sign}${whole}.${fraction}`
}
