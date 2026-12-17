import type { EngineInterface, PluginOptions, Register } from 'claude-code'

import type {
  Bar,
  Direction,
  Jump,
  Row,
  ShownRows,
  Sighting,
  Stop,
  StopAt,
} from './responses'
import {
  barOf,
  joined,
  jumpAfter,
  rowOf,
  sightingAtTop,
  sightingOf,
  stopsOf,
  targetOf,
} from './responses'

const PANE = 'jump'
const NEWEST_ROWS = 4096
const TOAST_MS = 6000
const NO_SCROLLING_VIEW = 'transcript not scrollable here'
const ARROWS: Readonly<Record<Direction, string>> = {
  previous: '◀',
  next: '▶',
}

type Step = 'stop' | 'bottom' | 'none' | { readonly deny: string }

let stopAt: StopAt = 'final'
let rows: Row[] | undefined
let stops: readonly Stop[] = []
let blocks: readonly Stop[] = []
const readFor = new Set<string>()
let bottomSeenAt: number | undefined
let jumped: Jump | undefined
let listFocus: string | undefined
const sightings = new Map<string, Sighting>()

function stopAtOf(options: PluginOptions): StopAt {
  return options['stopAt'] === 'every' ? 'every' : 'final'
}

function forget(): void {
  rows = undefined
  stops = []
  blocks = []
  readFor.clear()
  jumped = undefined
  sightings.clear()
}

function keep($: EngineInterface, read: readonly Row[]): void {
  rows = joined(rows ?? [], read)
  stops = stopsOf(rows, stopAt)
  blocks = stopsOf(rows, 'every')
  $.ui.invalidate('ui.render')
}

async function load($: EngineInterface): Promise<void> {
  const read = await $.session.messages({ last: NEWEST_ROWS })
  if (Array.isArray(read)) {
    keep($, read.map(rowOf))
    return
  }
  $.ui.log(`could not read the conversation: ${read.deny}`, { to: 'debug' })
  keep($, [])
}

async function extend($: EngineInterface): Promise<void> {
  const newest = rows?.findLast(row => row.id !== undefined)?.id
  const read =
    newest === undefined
      ? undefined
      : await $.session.messages({ after: newest })
  if (Array.isArray(read)) {
    keep($, read.map(rowOf))
    return
  }
  await load($)
}

async function scrollTo(
  $: EngineInterface,
  id: string,
): Promise<string | undefined> {
  try {
    const { deny } = await $.ui.scroll({
      to: { requestId: id },
      block: 'start',
    })
    return deny
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    const ownName = `${$.plugin.name}: `
    return reason.startsWith(ownName) ? reason.slice(ownName.length) : reason
  }
}

async function reveal(
  $: EngineInterface,
  stop: Stop,
): Promise<string | undefined> {
  const deny = await scrollTo($, stop.id)
  if (deny === undefined) {
    jumped = { id: stop.id, at: Date.now() }
    sightings.set(stop.id, sightingAtTop(sightings.get(stop.id), jumped.at))
  }
  return deny
}

function refuse($: EngineInterface, deny: string): void {
  $.ui.toast(
    deny.includes(NO_SCROLLING_VIEW)
      ? 'Only the fullscreen view can scroll to a response: run /tui fullscreen.'
      : `Could not go to that response (${deny})`,
    { timeoutMs: TOAST_MS },
  )
}

async function step($: EngineInterface, direction: Direction): Promise<Step> {
  const isAtBottom =
    bottomSeenAt !== undefined && bottomSeenAt > (jumped?.at ?? 0)
  const target = targetOf(stops, { sightings, isAtBottom, jumped }, direction)
  const stop = target.kind === 'stop' ? stops[target.index] : undefined
  if (target.kind !== 'stop' || stop === undefined) {
    return target.kind === 'bottom' ? 'bottom' : 'none'
  }
  const deny = await reveal($, stop)
  return deny === undefined ? 'stop' : { deny }
}

async function move($: EngineInterface, direction: Direction): Promise<Step> {
  if (rows === undefined) {
    await load($)
  }
  const first = await step($, direction)
  if (typeof first === 'string' || first.deny.includes(NO_SCROLLING_VIEW)) {
    return first
  }
  await extend($)
  return step($, direction)
}

async function press(
  $: EngineInterface,
  direction: Direction,
): Promise<'bottom' | 'taken'> {
  const moved = await move($, direction)
  if (moved === 'bottom') {
    return 'bottom'
  }
  if (moved === 'none') {
    $.ui.toast('No earlier response.', { timeoutMs: TOAST_MS })
  } else if (moved !== 'stop') {
    refuse($, moved.deny)
  }
  return 'taken'
}

async function pick($: EngineInterface, stop: Stop): Promise<void> {
  const deny = await reveal($, stop)
  if (deny !== undefined) {
    refuse($, deny)
  }
}

async function barFor(
  $: EngineInterface,
  id: string,
): Promise<Bar | undefined> {
  const known = barOf(blocks, id)
  if (known !== undefined || readFor.has(id)) {
    return known
  }
  readFor.add(id)
  await extend($)
  return barOf(blocks, id)
}

function see(id: string, shown: ShownRows | null): void {
  const at = Date.now()
  const sighting = sightingOf(sightings.get(id), shown, at)
  if (sighting !== undefined) {
    sightings.set(id, sighting)
  }
  jumped = jumpAfter(jumped, id, shown)
}

function directionOf(key: string): Direction {
  return key === 'up' ? 'previous' : 'next'
}

function labelOf(stop: Stop, index: number, columns: number): string {
  const label = `${String(index + 1)}. ${stop.firstLine}`
  return label.length > columns ? `${label.slice(0, columns - 1)}…` : label
}

export const register: Register = (on, options) => {
  stopAt = stopAtOf(options)

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'jump',
      description: "List Claude's responses and go to the one you pick",
      immediate: true,
    })
    await load($)
    return next(e)
  })

  on('session.load', async ($, e, next) => {
    const loaded = await next(e)
    if (loaded.id !== undefined) {
      forget()
      $.ui.invalidate('ui.render')
    }
    return loaded
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      await extend($)
    }
    return next(e)
  })

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.props.onScreen !== undefined) {
      see(e.requestId, e.props.onScreen)
    }
    if (e.surface !== 'terminal' || e.viewport?.isFullscreen !== true) {
      return next(e)
    }
    const bar = await barFor($, e.requestId)
    if (bar === undefined) {
      return next(e)
    }
    const { Box, Button, Text } = $.ui.resolve(e)
    const arrow = (direction: Direction): JSX.Element | null => {
      const stop = bar[direction]
      return stop === undefined ? null : (
        <Button
          key={`${e.requestId}:${direction}`}
          plain
          dimColor
          onPress={async () => {
            await pick($, stop)
          }}
        >
          {ARROWS[direction]}
        </Button>
      )
    }
    return (
      <Box flexDirection="column">
        {await next(e)}
        <Box paddingLeft={2} gap={2}>
          {arrow('previous')}
          <Text
            dimColor
          >{`${String(bar.index + 1)} / ${String(bar.total)}`}</Text>
          {arrow('next')}
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'AbovePrompt' }, async (_$, e, next) => {
    bottomSeenAt =
      e.props.view.isScrolledBack === false ? Date.now() : undefined
    return next(e)
  })

  on(
    'ui.key',
    { component: 'Prompt', key: ['up', 'down'], meta: true },
    async ($, e, next) => {
      if (e.ctrl === true || e.shift === true) {
        return next(e)
      }
      const pressed = await press($, directionOf(e.key))
      return pressed === 'bottom' ? next({ ...e, action: 'scroll:bottom' }) : {}
    },
  )

  on(
    'ui.key',
    { component: 'Pane', requestId: PANE, key: ['up', 'down'] },
    async ($, e, next) => {
      const hasModifier = e.ctrl === true || e.shift === true || e.meta === true
      const beside = hasModifier
        ? undefined
        : barOf(stops, listFocus)?.[directionOf(e.key)]
      if (beside === undefined) {
        return next(e)
      }
      const { deny } = await $.ui.focus({ requestId: PANE, key: beside.id })
      return deny === undefined ? {} : next(e)
    },
  )

  on(
    'ui.focus',
    { component: 'Pane', requestId: PANE },
    async (_$, e, next) => {
      const moved = await next(e)
      if (moved.deny === undefined) {
        listFocus = e.element
      }
      return moved
    },
  )

  on('command.run', { command: 'jump' }, async $ => {
    await extend($)
    if (stops.length === 0) {
      $.ui.toast('No responses yet.', { timeoutMs: TOAST_MS })
      return {}
    }
    const opened = await $.ui.open({
      id: PANE,
      title: 'Responses',
      focus: true,
      closeOnEscape: true,
    })
    if (!opened.isPlaced) {
      $.ui.toast(`Could not open the list (${opened.reason})`, {
        timeoutMs: TOAST_MS,
      })
    }
    return {}
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const newest = stops.length - 1
    return (
      <Box flexDirection="column">
        <Text dimColor>Enter or a click goes to a response. Esc closes.</Text>
        <Box flexDirection="column" overflowY="scroll">
          {stops.map((stop, index) => (
            <Button
              key={stop.id}
              plain
              {...(index === newest ? { autoFocus: true } : {})}
              onPress={async () => {
                await pick($, stop)
              }}
            >
              {labelOf(stop, index, e.props.bodyColumns - 2)}
            </Button>
          ))}
        </Box>
      </Box>
    )
  })
}
