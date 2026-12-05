import type { EngineInterface, ModelEffort, Register } from 'claude-code'

import type { EffortMeter, ModelName } from './chip'
import {
  LONGEST_LEVEL,
  METER_CELLS,
  effortMeter,
  familyColor,
  modelName,
} from './chip'

const CHIP_MARK = '◆ '
const GAP = '  '
const METER_MIN_COLUMNS = 70

interface Running {
  readonly model: string
  readonly effort: ModelEffort | number | undefined
}

interface RowFacts {
  readonly model?: string
  readonly effort?: ModelEffort | number
  readonly lastRequest?: {
    readonly model: string
    readonly effort?: ModelEffort | number
  }
}

interface EffortCells {
  readonly filled: string
  readonly empty: string
  readonly rest: string
}

function runningOf(facts: RowFacts): Running | undefined {
  if (facts.lastRequest !== undefined) {
    return { model: facts.lastRequest.model, effort: facts.lastRequest.effort }
  }
  return facts.model === undefined
    ? undefined
    : { model: facts.model, effort: facts.effort }
}

async function chipWidth($: EngineInterface, own: ModelName): Promise<number> {
  const agents = await $.agent.list()
  const lengths = agents.flatMap(agent => {
    const running = agent.hasRow ? runningOf(agent) : undefined
    return running === undefined ? [] : [modelName(running.model).label.length]
  })
  return CHIP_MARK.length + Math.max(own.label.length, ...lengths)
}

function effortCells(
  meter: EffortMeter | undefined,
  isWide: boolean,
): EffortCells {
  const word = (meter?.word ?? '').padEnd(LONGEST_LEVEL)
  if (!isWide) {
    return { filled: '', empty: '', rest: word }
  }
  const filled = meter?.filled ?? ''
  const empty = meter?.empty ?? ''
  const blank = ' '.repeat(METER_CELLS - filled.length - empty.length)
  return { filled, empty, rest: `${blank} ${word}` }
}

function oneLineLabel(running: Running, label: string): string {
  const meter = effortMeter(running.effort)
  const parts = [modelName(running.model).label]
  if (meter !== undefined) {
    parts.push(meter.word)
  }
  parts.push(label)
  return parts.join(' · ')
}

export const register: Register = on => {
  on('ui.render', { component: 'AgentRow' }, async ($, e, next) => {
    const running = runningOf(e.props)
    if (running === undefined) {
      return next(e)
    }
    if (e.surface !== 'terminal') {
      return next({
        ...e,
        props: { ...e.props, label: oneLineLabel(running, e.props.label) },
      })
    }
    const { Box, Text } = $.ui.resolve(e)
    const name = modelName(running.model)
    const color = familyColor(name.family)
    const isWide = (e.props.columns ?? Infinity) >= METER_MIN_COLUMNS
    const cells = effortCells(effortMeter(running.effort), isWide)
    const width = await chipWidth($, name)
    const row = await next(e)
    return (
      <Box flexDirection="row">
        <Box flexDirection="row" flexShrink={0}>
          <Text color={color}>{`${CHIP_MARK}${name.label}`.padEnd(width)}</Text>
          <Text>{GAP}</Text>
          {cells.filled === '' ? null : (
            <Text color={color}>{cells.filled}</Text>
          )}
          {cells.empty === '' ? null : (
            <Text color="subtle">{cells.empty}</Text>
          )}
          <Text>{cells.rest}</Text>
          <Text>{GAP}</Text>
        </Box>
        {row}
      </Box>
    )
  })
}
