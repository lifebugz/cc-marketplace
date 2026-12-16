import type {
  ClientModule,
  ClientSurface,
  Color,
  RenderElement,
  TextProps,
} from 'claude-code'

import type { ToolState } from '../types'
import type { Item, Thread } from './layout'
import { itemsOf } from './layout'
import type { Span, Tone } from './markdown'
import { cellsOf } from './markdown'

export type ThreadProps = Readonly<
  Thread & {
    wheel: number
    pin: number
  }
>

interface ThreadState {
  readonly offset: number
  readonly isPinned: boolean
  readonly wheel: number
  readonly pin: number
  readonly unfolded: readonly string[]
  readonly frame: number
}

interface Live {
  isAnimating: boolean
}

const TICK_MS = 100
const TICKS_PER_BLINK = 5
const SPINNER = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
const STILL_SPINNER = '•'
const CARET = '▍'
const TONES: Readonly<Record<Tone, Color>> = {
  accent: 'claude',
  code: 'permission',
  link: 'suggestion',
  success: 'success',
  error: 'error',
}
const MARKS: Readonly<Record<Exclude<ToolState, 'runs'>, Span>> = {
  done: { text: '✓', tone: 'success' },
  failed: { text: '✗', tone: 'error' },
  refused: { text: '·', dim: true },
  stopped: { text: '·', dim: true },
}

const lives = new WeakMap<ClientSurface<ThreadState>, Live>()

function textPropsOf(span: Span): TextProps {
  return {
    ...(span.bold === true ? { weight: 'bold' } : {}),
    ...(span.italic === true ? { italic: true } : {}),
    ...(span.dim === true ? { dimColor: true } : {}),
    ...(span.underline === true ? { underline: true } : {}),
    ...(span.tone === undefined ? {} : { color: TONES[span.tone] }),
  }
}

function spinnerOf(frame: number, isStill: boolean): string {
  return isStill ? STILL_SPINNER : (SPINNER[frame % SPINNER.length] ?? '')
}

function ruleOf(
  width: number,
  shown: number,
  total: number,
  end: number,
): string {
  if (total <= shown) {
    return '─'.repeat(width)
  }
  const label = ` ${String(Math.round((end / total) * 100))}% `
  return `${'─'.repeat(Math.max(0, width - cellsOf(label) - 2))}${label}──`
}

function isAnimated(thread: Thread): boolean {
  return (
    thread.isRunning ||
    thread.rows.some(row => row.kind === 'tool' && row.state === 'runs')
  )
}

function settled(
  props: ThreadProps,
  known: ThreadState | undefined,
  last: number,
): ThreadState {
  const now = known ?? {
    offset: 0,
    isPinned: true,
    wheel: props.wheel,
    pin: props.pin,
    unfolded: [],
    frame: 0,
  }
  if (props.pin !== now.pin) {
    return { ...now, wheel: props.wheel, pin: props.pin, isPinned: true }
  }
  if (props.wheel === now.wheel) {
    return now
  }
  const from = now.isPinned ? last : Math.min(now.offset, last)
  const offset = Math.max(0, Math.min(last, from + props.wheel - now.wheel))
  return { ...now, wheel: props.wheel, offset, isPinned: offset >= last }
}

const ThreadView: ClientModule<ThreadProps, ThreadState> = (props, surface) => {
  const { Box, Button, Text } = surface.elements
  const width = surface.columns
  const shown = Math.max(1, surface.rows - 1)
  const before = surface.state
  const items = itemsOf(props, width, before?.unfolded ?? [])
  const last = Math.max(0, items.length - shown)
  const state = settled(props, before, last)
  if (state !== before) {
    surface.setState(state)
  }
  let live = lives.get(surface)
  if (live === undefined) {
    const created: Live = { isAnimating: false }
    live = created
    lives.set(surface, created)
    surface.every(TICK_MS, () => {
      const now = surface.state
      if (
        created.isAnimating &&
        now !== undefined &&
        !surface.isMotionReduced &&
        surface.isWindowFocused
      ) {
        surface.setState({ ...now, frame: now.frame + 1 })
      }
    })
  }
  live.isAnimating = isAnimated(props)
  if (width < 1) {
    return <Box />
  }

  const isStill = surface.isMotionReduced
  const isCaretOn =
    isStill || Math.floor(state.frame / TICKS_PER_BLINK) % 2 === 0
  const offset = state.isPinned ? last : Math.min(state.offset, last)
  const toggle = (id: string): void => {
    const now = surface.state ?? state
    surface.setState({
      ...now,
      unfolded: now.unfolded.includes(id)
        ? now.unfolded.filter(one => one !== id)
        : [...now.unfolded, id],
    })
  }
  const spansOf = (spans: readonly Span[]): RenderElement[] =>
    spans.map(span => <Text {...textPropsOf(span)}>{span.text}</Text>)
  const drawn = (item: Item): RenderElement => {
    if (item.kind === 'tool') {
      const mark: Span =
        item.state === 'runs'
          ? { text: spinnerOf(state.frame, isStill), tone: 'accent' }
          : MARKS[item.state]
      const row = [
        ...spansOf([mark]),
        <Text dimColor>{` ${item.text}`}</Text>,
        ...(item.fold === 'none'
          ? []
          : [<Text dimColor>{item.fold === 'open' ? ' ▾' : ' ▸'}</Text>]),
      ]
      return item.fold === 'none' ? (
        <Text wrap="truncate-end">{row}</Text>
      ) : (
        <Button
          key={`tool-${item.id}`}
          plain
          onPress={() => {
            toggle(item.id)
          }}
        >
          {row}
        </Button>
      )
    }
    if (item.kind === 'copy') {
      return (
        <Box flexDirection="row" justifyContent="flex-end">
          <Button
            key={`copy-${String(item.row)}`}
            plain
            dimColor
            onPress={() => {
              surface.post({ copy: item.row })
            }}
          >
            copy
          </Button>
        </Box>
      )
    }
    if (item.kind === 'working') {
      return (
        <Text>
          <Text color="claude">{spinnerOf(state.frame, isStill)}</Text>
          <Text dimColor> thinking</Text>
        </Text>
      )
    }
    return (
      <Text wrap="truncate-end">
        {item.spans.length === 0 && item.hasCaret !== true ? ' ' : ''}
        {spansOf(item.spans)}
        {item.hasCaret === true && (
          <Text color="claude">{isCaretOn ? CARET : ' '}</Text>
        )}
      </Text>
    )
  }

  return (
    <Box flexDirection="column" width={width} height={surface.rows}>
      {items.slice(offset, offset + shown).map(drawn)}
      <Box flexGrow={1} />
      <Text dimColor>{ruleOf(width, shown, items.length, offset + shown)}</Text>
    </Box>
  )
}

export default ThreadView
