export type Tone = 'accent' | 'code' | 'link' | 'success' | 'error'

export type Span = Readonly<{
  text: string
  bold?: true
  italic?: true
  dim?: true
  underline?: true
  tone?: Tone
}>

export type Line = readonly Span[]

type Style = Omit<Span, 'text'>

type Align = 'left' | 'center' | 'right'

interface Piece {
  readonly text: string
  readonly style: Style
  readonly cells: number
  readonly isSpace: boolean
}

const WIDE_RANGES: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f],
  [0x2e80, 0x303e],
  [0x3041, 0x33ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xa000, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe4f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x1f300, 0x1f64f],
  [0x1f680, 0x1f6ff],
  [0x1f900, 0x1f9ff],
  [0x1fa70, 0x1faff],
  [0x20000, 0x3fffd],
]
const ZERO_WIDTH = /[\p{Mn}\p{Me}\p{Cf}]/u
const LONGEST_WORD_KEPT = 12
const CODE_GUTTER = ' │ '
const QUOTE_BAR = '│ '
const TAB = '  '
const ACCENT: Style = { tone: 'accent' }

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)/
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/
const QUOTE = /^ {0,3}>\s?(.*)$/
const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/
const TABLE_DIVIDER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/

const INLINE = {
  escape: /\\([\\`*_{}[\]()#+\-.!|~>])/y,
  code: /(`+)(?!`)([\s\S]*?[^`])\1(?!`)/y,
  strong: /(\*\*|__)(?=\S)([\s\S]*?\S)\1/y,
  emphasis: /([*_])(?=\S)([\s\S]*?[^\s*_])\1/y,
  link: /\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/y,
}
type InlineName = keyof typeof INLINE

function dimmed(text: string): Span {
  return { text, dim: true }
}

function cellOf(char: string): number {
  if (ZERO_WIDTH.test(char)) {
    return 0
  }
  const code = char.codePointAt(0) ?? 0
  return WIDE_RANGES.some(([low, high]) => code >= low && code <= high) ? 2 : 1
}

export function cellsOf(text: string): number {
  let cells = 0
  for (const char of text) {
    cells += cellOf(char)
  }
  return cells
}

function chunksOf(text: string, width: number): readonly string[] {
  const chunks: string[] = []
  let chunk = ''
  let used = 0
  for (const char of text) {
    const cells = cellOf(char)
    if (used + cells > width && chunk !== '') {
      chunks.push(chunk)
      chunk = ''
      used = 0
    }
    chunk += char
    used += cells
  }
  chunks.push(chunk)
  return chunks
}

export function cutTo(text: string, width: number): string {
  if (cellsOf(text) <= width) {
    return text
  }
  const [head = ''] = chunksOf(text, Math.max(0, width - 1))
  return `${head}…`
}

function isSameStyle(one: Style, other: Style): boolean {
  return (
    one.bold === other.bold &&
    one.italic === other.italic &&
    one.dim === other.dim &&
    one.underline === other.underline &&
    one.tone === other.tone
  )
}

function styleOf({ bold, italic, dim, underline, tone }: Span): Style {
  return {
    ...(bold === undefined ? {} : { bold }),
    ...(italic === undefined ? {} : { italic }),
    ...(dim === undefined ? {} : { dim }),
    ...(underline === undefined ? {} : { underline }),
    ...(tone === undefined ? {} : { tone }),
  }
}

interface Builder {
  readonly add: (text: string, style: Style) => void
  readonly addAll: (spans: Line) => void
  readonly spans: () => Line
}

function builder(): Builder {
  const spans: Span[] = []
  const add = (text: string, style: Style): void => {
    if (text === '') {
      return
    }
    const last = spans.at(-1)
    if (last !== undefined && isSameStyle(styleOf(last), style)) {
      spans[spans.length - 1] = { ...style, text: last.text + text }
      return
    }
    spans.push({ ...style, text })
  }
  return {
    add,
    addAll: (more): void => {
      more.forEach(span => {
        add(span.text, styleOf(span))
      })
    },
    spans: () => spans,
  }
}

function inlineOf(text: string, style: Style): Line {
  const spans = builder()
  let plain = ''
  const flush = (): void => {
    spans.add(plain, style)
    plain = ''
  }
  const matchAt = (name: InlineName, at: number): RegExpExecArray | null => {
    const pattern = INLINE[name]
    pattern.lastIndex = at
    return pattern.exec(text)
  }
  let at = 0
  while (at < text.length) {
    const escape = matchAt('escape', at)
    if (escape !== null) {
      plain += escape[1] ?? ''
      at += escape[0].length
      continue
    }
    const code = matchAt('code', at)
    if (code !== null) {
      flush()
      spans.add((code[2] ?? '').trim(), { ...style, tone: 'code' })
      at += code[0].length
      continue
    }
    const before = at === 0 ? ' ' : (text[at - 1] ?? ' ')
    const isWordBefore = /\w/.test(before)
    const strong = matchAt('strong', at)
    if (strong !== null && !(strong[1] === '__' && isWordBefore)) {
      flush()
      spans.addAll(inlineOf(strong[2] ?? '', { ...style, bold: true }))
      at += strong[0].length
      continue
    }
    const emphasis = matchAt('emphasis', at)
    if (emphasis !== null && !(emphasis[1] === '_' && isWordBefore)) {
      flush()
      spans.addAll(inlineOf(emphasis[2] ?? '', { ...style, italic: true }))
      at += emphasis[0].length
      continue
    }
    const link = matchAt('link', at)
    if (link !== null) {
      flush()
      spans.addAll(
        inlineOf(link[1] ?? '', { ...style, tone: 'link', underline: true }),
      )
      at += link[0].length
      continue
    }
    plain += text[at] ?? ''
    at += 1
  }
  flush()
  return spans.spans()
}

function piecesOf(spans: Line): readonly Piece[] {
  return spans.flatMap(span =>
    span.text
      .split(/(\s+)/)
      .filter(part => part !== '')
      .map(part => {
        const isSpace = /^\s+$/.test(part)
        return {
          text: isSpace ? ' ' : part,
          style: styleOf(span),
          cells: isSpace ? 1 : cellsOf(part),
          isSpace,
        }
      }),
  )
}

function wrapped(spans: Line, width: number): readonly Line[] {
  const room = Math.max(1, width)
  const lines: Builder[] = [builder()]
  let used = 0
  let space: Piece | undefined
  const newLine = (): Builder => {
    const line = builder()
    lines.push(line)
    used = 0
    space = undefined
    return line
  }
  for (const piece of piecesOf(spans)) {
    let line = lines.at(-1) ?? newLine()
    if (piece.isSpace) {
      space = used > 0 ? piece : undefined
      continue
    }
    const gap = space === undefined ? 0 : 1
    if (used + gap + piece.cells <= room) {
      if (space !== undefined) {
        line.add(' ', space.style)
      }
      line.add(piece.text, piece.style)
      used += gap + piece.cells
      space = undefined
      continue
    }
    if (used > 0) {
      line = newLine()
    }
    for (const chunk of chunksOf(piece.text, room)) {
      if (used > 0) {
        line = newLine()
      }
      line.add(chunk, piece.style)
      used = cellsOf(chunk)
    }
    space = undefined
  }
  return lines.map(line => line.spans())
}

function hanging(
  spans: Line,
  width: number,
  first: Line,
  rest: Line,
): readonly Line[] {
  const indent = cellsOf(first.map(span => span.text).join(''))
  return wrapped(spans, width - indent).map((line, index) => [
    ...(index === 0 ? first : rest).filter(span => span.text !== ''),
    ...line,
  ])
}

function textOf(spans: Line): string {
  return spans.map(span => span.text).join('')
}

function cellsOfRow(line: string): readonly string[] {
  let row = line.trim()
  if (row.startsWith('|')) {
    row = row.slice(1)
  }
  if (row.endsWith('|') && !row.endsWith('\\|')) {
    row = row.slice(0, -1)
  }
  const cells: string[] = []
  let cell = ''
  let isCode = false
  for (let at = 0; at < row.length; at += 1) {
    const char = row[at] ?? ''
    if (char === '\\' && row[at + 1] === '|') {
      cell += '|'
      at += 1
      continue
    }
    if (char === '`') {
      isCode = !isCode
    }
    if (char === '|' && !isCode) {
      cells.push(cell.trim())
      cell = ''
      continue
    }
    cell += char
  }
  cells.push(cell.trim())
  return cells
}

function alignOf(divider: string): Align {
  const isLeft = divider.startsWith(':')
  const isRight = divider.endsWith(':')
  if (isLeft && isRight) {
    return 'center'
  }
  return isRight ? 'right' : 'left'
}

function sumOf(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0)
}

function mostOf(
  columns: readonly number[],
  score: (column: number) => number,
): number | undefined {
  return columns.reduce<number | undefined>(
    (best, column) =>
      best === undefined || score(column) > score(best) ? column : best,
    undefined,
  )
}

function shared(
  natural: readonly number[],
  longest: readonly number[],
  room: number,
): readonly number[] | undefined {
  const at = (values: readonly number[], column: number): number =>
    values[column] ?? 1
  const narrowest = natural.map((width, column) =>
    Math.min(width, at(longest, column)),
  )
  const widths = [...natural]
  let open = natural.map((_, column) => column)
  let left = room
  while (open.length > 0) {
    const share = left / open.length
    const short = open.filter(column => at(natural, column) <= share)
    if (short.length === 0) {
      break
    }
    left -= sumOf(short.map(column => at(natural, column)))
    open = open.filter(column => !short.includes(column))
  }
  const total = sumOf(open.map(column => at(natural, column)))
  open.forEach(column => {
    widths[column] = Math.max(
      at(narrowest, column),
      Math.floor((left * at(natural, column)) / total),
    )
  })
  let excess = sumOf(open.map(column => at(widths, column))) - left
  while (excess !== 0) {
    if (excess < 0) {
      const needy = mostOf(
        open,
        column => at(natural, column) - at(widths, column),
      )
      if (needy === undefined || at(natural, needy) <= at(widths, needy)) {
        break
      }
      widths[needy] = at(widths, needy) + 1
      excess += 1
      continue
    }
    const slack = mostOf(
      open,
      column => at(widths, column) - at(narrowest, column),
    )
    if (slack === undefined || at(widths, slack) <= at(narrowest, slack)) {
      return undefined
    }
    widths[slack] = at(widths, slack) - 1
    excess -= 1
  }
  return widths
}

function shrunk(
  natural: readonly number[],
  longest: readonly number[],
  room: number,
): readonly number[] {
  const widths = [...natural]
  let excess = sumOf(widths) - room
  while (excess > 0) {
    const above = widths.flatMap((width, column) =>
      width > (longest[column] ?? 0) ? [column] : [],
    )
    const pool = above.length > 0 ? above : widths.map((_, column) => column)
    const widest = mostOf(pool, column => widths[column] ?? 0) ?? 0
    if ((widths[widest] ?? 0) <= 1) {
      break
    }
    widths[widest] = (widths[widest] ?? 1) - 1
    excess -= 1
  }
  return widths
}

function fitted(
  natural: readonly number[],
  longest: readonly number[],
  room: number,
): readonly number[] {
  if (sumOf(natural) <= room) {
    return natural
  }
  return shared(natural, longest, room) ?? shrunk(natural, longest, room)
}

function leftPadOf(extra: number, align: Align): number {
  if (align === 'right') {
    return extra
  }
  return align === 'center' ? Math.floor(extra / 2) : 0
}

function padded(line: Line, width: number, align: Align): Line {
  const extra = Math.max(0, width - cellsOf(textOf(line)))
  const left = leftPadOf(extra, align)
  return [
    ...(left > 0 ? [{ text: ' '.repeat(left) }] : []),
    ...line,
    ...(extra - left > 0 ? [{ text: ' '.repeat(extra - left) }] : []),
  ]
}

function borderOf(
  widths: readonly number[],
  [left, middle, right]: readonly [string, string, string],
): Line {
  const run = widths.map(width => '─'.repeat(width + 2)).join(middle)
  return [{ text: `${left}${run}${right}`, dim: true }]
}

function tableRowLines(
  cells: readonly Line[],
  widths: readonly number[],
  aligns: readonly Align[],
): readonly Line[] {
  const columns = cells.map((cell, column) =>
    wrapped(cell, widths[column] ?? 1),
  )
  const height = Math.max(1, ...columns.map(column => column.length))
  return Array.from({ length: height }, (_, row) => [
    dimmed('│ '),
    ...columns.flatMap((column, index) => [
      ...padded(column[row] ?? [], widths[index] ?? 1, aligns[index] ?? 'left'),
      dimmed(index === columns.length - 1 ? ' │' : ' │ '),
    ]),
  ])
}

function tableAsListLines(
  header: readonly Line[],
  body: readonly (readonly Line[])[],
  width: number,
): readonly Line[] {
  return body.flatMap((row, index) => [
    ...(index > 0 ? [[]] : []),
    ...row.flatMap((cell, column) =>
      hanging(
        [...(header[column] ?? []), { text: ': ' }, ...cell],
        width,
        column === 0 ? [dimmed('• ')] : [{ text: '  ' }],
        [{ text: '  ' }],
      ),
    ),
  ])
}

function tableLines(
  rows: readonly (readonly string[])[],
  dividers: readonly string[],
  width: number,
): readonly Line[] {
  const [headerRow = [], ...bodyRows] = rows
  const count = headerRow.length
  const cellsAt = (row: readonly string[], style: Style): readonly Line[] =>
    Array.from({ length: count }, (_, column) =>
      inlineOf(row[column] ?? '', style),
    )
  const header = cellsAt(headerRow, { bold: true })
  const body = bodyRows.map(row => cellsAt(row, {}))
  const aligns = Array.from({ length: count }, (_, column) =>
    alignOf(dividers[column] ?? ''),
  )
  const all = [header, ...body]
  const natural = Array.from({ length: count }, (_, column) =>
    Math.max(1, ...all.map(row => cellsOf(textOf(row[column] ?? [])))),
  )
  const longest = Array.from({ length: count }, (_, column) =>
    Math.max(
      1,
      ...all.flatMap(row =>
        textOf(row[column] ?? [])
          .split(/\s+/)
          .map(word => cellsOf(word)),
      ),
    ),
  )
  const widths = fitted(natural, longest, width - 3 * count - 1)
  const isTooNarrow = widths.some(
    (fit, column) => fit < Math.min(longest[column] ?? 1, LONGEST_WORD_KEPT),
  )
  if (isTooNarrow) {
    return tableAsListLines(header, body, width)
  }
  const bodyLines = body.map(row => tableRowLines(row, widths, aligns))
  const isTall = bodyLines.some(lines => lines.length > 1)
  return [
    borderOf(widths, ['┌', '┬', '┐']),
    ...tableRowLines(header, widths, aligns),
    borderOf(widths, ['├', '┼', '┤']),
    ...bodyLines.flatMap((lines, index) => [
      ...(isTall && index > 0 ? [borderOf(widths, ['├', '┼', '┤'])] : []),
      ...lines,
    ]),
    borderOf(widths, ['└', '┴', '┘']),
  ]
}

function codeLines(source: readonly string[], width: number): readonly Line[] {
  const room = Math.max(1, width - CODE_GUTTER.length)
  return source.flatMap(line =>
    chunksOf(line.replaceAll('\t', TAB), room).map(chunk => [
      dimmed(CODE_GUTTER),
      ...(chunk === '' ? [] : [{ text: chunk }]),
    ]),
  )
}

function isBlockStart(line: string, next: string | undefined): boolean {
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    RULE.test(line) ||
    QUOTE.test(line) ||
    LIST_ITEM.test(line) ||
    isTableStart(line, next)
  )
}

function isTableStart(line: string, next: string | undefined): boolean {
  return line.includes('|') && next !== undefined && TABLE_DIVIDER.test(next)
}

function blockLines(source: readonly string[], width: number): Line[] {
  const out: Line[] = []
  let paragraph: string[] = []
  let last: 'none' | 'list' | 'other' = 'none'
  const open = (kind: 'list' | 'other'): void => {
    if (out.length > 0 && !(kind === 'list' && last === 'list')) {
      out.push([])
    }
    last = kind
  }
  const closeParagraph = (): void => {
    if (paragraph.length === 0) {
      return
    }
    open('other')
    out.push(...wrapped(inlineOf(paragraph.join(' '), {}), width))
    paragraph = []
  }
  let at = 0
  while (at < source.length) {
    const line = source[at] ?? ''
    const next = source[at + 1]
    at += 1
    if (line.trim() === '') {
      closeParagraph()
      continue
    }
    const fence = FENCE.exec(line)
    if (fence !== null) {
      closeParagraph()
      const marker = fence[1] ?? '```'
      const body: string[] = []
      while (at < source.length) {
        const inside = source[at] ?? ''
        at += 1
        if (inside.trim().startsWith(marker)) {
          break
        }
        body.push(inside)
      }
      open('other')
      out.push(...codeLines(body, width))
      continue
    }
    const heading = HEADING.exec(line)
    if (heading !== null) {
      closeParagraph()
      open('other')
      const isMajor = (heading[1] ?? '').length <= 2
      out.push(
        ...wrapped(
          inlineOf(heading[2] ?? '', {
            bold: true,
            ...(isMajor ? ACCENT : {}),
          }),
          width,
        ),
      )
      continue
    }
    if (RULE.test(line)) {
      closeParagraph()
      open('other')
      out.push([dimmed('─'.repeat(Math.max(1, width)))])
      continue
    }
    if (isTableStart(line, next)) {
      closeParagraph()
      const rows = [cellsOfRow(line)]
      const dividers = cellsOfRow(next ?? '')
      at += 1
      while (at < source.length) {
        const row = source[at] ?? ''
        if (row.trim() === '' || !row.includes('|')) {
          break
        }
        rows.push(cellsOfRow(row))
        at += 1
      }
      open('other')
      out.push(...tableLines(rows, dividers, width))
      continue
    }
    if (QUOTE.test(line)) {
      closeParagraph()
      const inner: string[] = []
      let quoted = QUOTE.exec(line)
      while (quoted !== null) {
        inner.push(quoted[1] ?? '')
        quoted = at < source.length ? QUOTE.exec(source[at] ?? '') : null
        if (quoted !== null) {
          at += 1
        }
      }
      open('other')
      out.push(
        ...blockLines(inner, width - QUOTE_BAR.length).map(quotedLine => [
          dimmed(QUOTE_BAR),
          ...quotedLine,
        ]),
      )
      continue
    }
    const item = LIST_ITEM.exec(line)
    if (item !== null) {
      closeParagraph()
      const text = [item[3] ?? '']
      while (at < source.length) {
        const more = source[at] ?? ''
        if (more.trim() === '' || isBlockStart(more, source[at + 1])) {
          break
        }
        text.push(more.trim())
        at += 1
      }
      open('list')
      const depth = Math.min(4, Math.floor((item[1] ?? '').length / 2))
      const marker = /^\d/.test(item[2] ?? '') ? (item[2] ?? '') : '•'
      const indent = '  '.repeat(depth)
      out.push(
        ...hanging(
          inlineOf(text.join(' '), {}),
          width,
          [{ text: indent }, { text: `${marker} `, dim: true }],
          [{ text: `${indent}${' '.repeat(cellsOf(marker) + 1)}` }],
        ),
      )
      continue
    }
    paragraph.push(line.trim())
  }
  closeParagraph()
  return out
}

export function linesOf(markdown: string, width: number): readonly Line[] {
  if (width < 1) {
    return []
  }
  return blockLines(markdown.split(/\r?\n/), width)
}

export function wrapOf(spans: Line, width: number): readonly Line[] {
  return wrapped(spans, width)
}
