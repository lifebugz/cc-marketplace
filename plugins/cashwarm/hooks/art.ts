export interface Slice {
  readonly share: number
  readonly color: string
}

export const INK = {
  warm: '#D47A1F',
  cold: '#3F87D6',
  gain: '#2A9D4B',
  loss: '#E5534B',
  unneeded: '#B8860B',
  miss: '#8B7CF6',
  rail: '#808080',
} as const

const ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const FULL_BLOCK = 0x2588
const LIGHT_SHADE = 0x2591
const DEFAULT_COLOR = 0x01000000
const RING_SIZE = 120
const RING_RADIUS = 52
const DOT_ROW = 10

function svg(width: number, height: number, body: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${String(width)}" height="${String(height)}" viewBox="0 0 ${String(width)} ${String(height)}">${body}</svg>`
}

function fixed(value: number): string {
  return value.toFixed(1)
}

export function ringSvg(shareLeft: number, color: string): string {
  const around = 2 * Math.PI * RING_RADIUS
  const share = Math.min(1, Math.max(0, shareLeft))
  const rail = `<circle cx="60" cy="60" r="${String(RING_RADIUS)}" fill="none" stroke="${INK.rail}" stroke-opacity="0.35" stroke-width="8"/>`
  const arc =
    share === 0
      ? ''
      : `<circle cx="60" cy="60" r="${String(RING_RADIUS)}" fill="none" stroke="${color}" stroke-width="8" stroke-linecap="round" stroke-dasharray="${fixed(share * around)} ${fixed(around)}" transform="rotate(-90 60 60)"/>`
  return svg(RING_SIZE, RING_SIZE, rail + arc)
}

export function meterSvg(share: number, color: string, width: number): string {
  const filled = Math.min(1, Math.max(0, share)) * width
  return svg(
    width,
    6,
    `<rect x="0" y="0" width="${String(width)}" height="6" rx="3" fill="${INK.rail}" fill-opacity="0.35"/><rect x="0" y="0" width="${fixed(filled)}" height="6" rx="3" fill="${color}"/>`,
  )
}

export function timelineSvg(
  from: number,
  to: number,
  dots: readonly number[],
  width: number,
): string {
  const span = Math.max(1, to - from)
  const xOf = (at: number): string =>
    fixed(4 + ((at - from) / span) * (width - 8))
  const rail = `<rect x="4" y="${String(DOT_ROW - 1)}" width="${String(width - 8)}" height="2" fill="${INK.warm}" fill-opacity="0.45"/>`
  const ends = `<rect x="3" y="3" width="2" height="14" fill="${INK.rail}"/><rect x="${String(width - 5)}" y="3" width="2" height="14" fill="${INK.rail}"/>`
  const marks = dots
    .map(
      (at, index) =>
        `<circle cx="${xOf(at)}" cy="${String(DOT_ROW)}" r="${index === 0 ? '5' : '3'}" fill="${INK.warm}"/>`,
    )
    .join('')
  return svg(width, 20, rail + ends + marks)
}

export function splitSvg(slices: readonly Slice[], width: number): string {
  let left = 0
  const bars = slices
    .filter(slice => slice.share > 0)
    .map(slice => {
      const wide = slice.share * width
      const bar = `<rect x="${fixed(left)}" y="0" width="${fixed(Math.max(0, wide - 2))}" height="12" rx="2" fill="${slice.color}"/>`
      left += wide
      return bar
    })
    .join('')
  return svg(width, 12, bars)
}

export function dailySvg(values: readonly number[], width: number): string {
  const peak = Math.max(0.01, ...values.map(value => Math.abs(value)))
  const up = Math.max(0, ...values) / peak
  const down = Math.max(0, ...values.map(value => -value)) / peak
  const room = 48
  const zero = 2 + (room * up) / Math.max(0.01, up + down)
  const scale = room / Math.max(0.01, up + down) / peak
  const step = width / Math.max(1, values.length)
  const bars = values
    .map((value, index) => {
      const tall = Math.abs(value) * scale
      const top = value >= 0 ? zero - tall : zero
      return `<rect x="${fixed(index * step + 4)}" y="${fixed(top)}" width="${fixed(step - 8)}" height="${fixed(tall)}" rx="2" fill="${value >= 0 ? INK.gain : INK.loss}"/>`
    })
    .join('')
  const axis = `<rect x="0" y="${fixed(zero)}" width="${String(width)}" height="1" fill="${INK.rail}"/>`
  return svg(width, room + 4, bars + axis)
}

function base64(bytes: readonly number[]): string {
  let text = ''
  for (let at = 0; at < bytes.length; at += 3) {
    const first = bytes[at] ?? 0
    const second = bytes[at + 1] ?? 0
    const third = bytes[at + 2] ?? 0
    const word = (first << 16) | (second << 8) | third
    text +=
      ALPHABET.charAt((word >> 18) & 63) + ALPHABET.charAt((word >> 12) & 63)
    text += at + 1 < bytes.length ? ALPHABET.charAt((word >> 6) & 63) : '='
    text += at + 2 < bytes.length ? ALPHABET.charAt(word & 63) : '='
  }
  return text
}

function rgb(color: string): number {
  return Number.parseInt(color.slice(1), 16)
}

function cellsOf(glyphs: readonly number[], colors: readonly number[]): string {
  const words = new Uint32Array(glyphs.length * 3)
  glyphs.forEach((glyph, index) => {
    words[index * 3] = glyph
    words[index * 3 + 1] = colors[index] ?? DEFAULT_COLOR
    words[index * 3 + 2] = DEFAULT_COLOR
  })
  return base64(Array.from(new Uint8Array(words.buffer)))
}

export function meterCells(
  columns: number,
  share: number,
  color: string,
): string {
  const filled = Math.round(Math.min(1, Math.max(0, share)) * columns)
  const glyphs = Array.from({ length: columns }, (_, index) =>
    index < filled ? FULL_BLOCK : LIGHT_SHADE,
  )
  const colors = glyphs.map((_, index) =>
    index < filled ? rgb(color) : rgb(INK.rail),
  )
  return cellsOf(glyphs, colors)
}

export function splitCells(columns: number, slices: readonly Slice[]): string {
  const colors: number[] = []
  let covered = 0
  slices.forEach(slice => {
    covered += slice.share
    const upTo = Math.round(Math.min(1, covered) * columns)
    while (colors.length < upTo) {
      colors.push(rgb(slice.color))
    }
  })
  const filled = colors.length
  while (colors.length < columns) {
    colors.push(rgb(INK.rail))
  }
  return cellsOf(
    colors.map((_, index) => (index < filled ? FULL_BLOCK : LIGHT_SHADE)),
    colors,
  )
}

export function timelineText(
  from: number,
  to: number,
  dots: readonly number[],
  columns: number,
): string {
  const span = Math.max(1, to - from)
  const row = Array.from({ length: columns }, () => '━')
  dots.forEach(at => {
    const cell = Math.min(
      columns - 1,
      Math.max(0, Math.round(((at - from) / span) * (columns - 1))),
    )
    row[cell] = '┿'
  })
  row[0] = '●'
  row[columns - 1] = '┥'
  return row.join('')
}
