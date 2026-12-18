import type { PromptBox } from 'claude-code'

const QUOTE_MARK = '>'
const FRAME_SIDE = '│'
const FRAME_LEFT = /^│ ?/
const FRAME_RIGHT = / *│$/
const FRAME_CORNER = /[╭╮╰╯]/
const FRAME_EDGE = /^[╭╰]?─*[╮╯]?$/

function quotedLine(line: string): string {
  return line === '' ? QUOTE_MARK : `${QUOTE_MARK} ${line}`
}

function isAtLineStart(box: Readonly<PromptBox>): boolean {
  return box.cursor === 0 || box.text[box.cursor - 1] === '\n'
}

function isFrameEdge(line: string | undefined): line is string {
  return line !== undefined && FRAME_CORNER.test(line) && FRAME_EDGE.test(line)
}

function unframed(
  lines: readonly string[],
  columns: number | undefined,
): readonly string[] {
  const start = isFrameEdge(lines[0]) ? 1 : 0
  const end =
    lines.length > start && isFrameEdge(lines.at(-1))
      ? lines.length - 1
      : lines.length
  const inside = lines.slice(start, end)
  const hasTop = start === 1
  const hasBottom = end < lines.length
  const lastIndex = inside.length - 1
  const startsWithSide = (index: number): boolean => index > 0 || hasTop
  const endsWithSide = (index: number): boolean =>
    index < lastIndex || hasBottom
  const isFullRow = (line: string): boolean => line.length === columns
  const isFramed =
    (inside.length > 1 || hasTop || hasBottom || inside.some(isFullRow)) &&
    inside.every(
      (line, index) =>
        (!startsWithSide(index) || line.startsWith(FRAME_SIDE)) &&
        (!endsWithSide(index) || line.endsWith(FRAME_SIDE)),
    )
  if (!isFramed) {
    return inside
  }
  return inside.map((line, index) => {
    const left =
      startsWithSide(index) || isFullRow(line)
        ? line.replace(FRAME_LEFT, '')
        : line
    return endsWithSide(index) || isFullRow(line)
      ? left.replace(FRAME_RIGHT, '')
      : left
  })
}

export function quoteFor(
  selected: string,
  box: Readonly<PromptBox>,
  columns: number | undefined,
): string {
  const lines = unframed(
    selected.replaceAll('\r\n', '\n').split('\n'),
    columns,
  ).map(line => line.trimEnd())
  const first = lines.findIndex(line => line !== '')
  const last = lines.findLastIndex(line => line !== '')
  if (first === -1) {
    return ''
  }
  const quote = lines
    .slice(first, last + 1)
    .map(quotedLine)
    .join('\n')
  return `${isAtLineStart(box) ? '' : '\n'}${quote}\n\n`
}
