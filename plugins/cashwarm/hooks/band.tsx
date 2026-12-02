import type { Elements, RenderElement } from 'claude-code'

import { INK, meterSvg } from './art'
import type { Board } from './view'
import {
  clock,
  compactTokens,
  isLosing,
  signedUsd,
  stopText,
  usd,
} from './view'

const METER_WIDTH = 120

export interface BandActions {
  readonly open: () => Promise<unknown>
  readonly toggle: () => Promise<unknown>
}

type BandKit = Readonly<
  Pick<Elements['desktop'], 'Box' | 'Button' | 'Svg' | 'Text'>
>

function stateOf(board: Board): string {
  const { glance, moment, settings } = board
  const at = (ms: number): string => clock(ms, moment.utcOffsetMinutes)
  if (glance.heat === 'waiting') {
    return 'Waiting for the first reply'
  }
  if (glance.heat === 'unknown') {
    return glance.prefixTokens === 0
      ? 'Nothing cached'
      : 'Cache lifetime not known yet'
  }
  if (glance.heat === 'cold') {
    return `Cold since ${at(glance.expiresAt)} · next message re-writes ${compactTokens(glance.prefixTokens)} ≈ ${usd(glance.coldUsd)}`
  }
  if (glance.isRefreshing) {
    return 'Refreshing…'
  }
  const left = `Warm · ${String(glance.minutesLeft)}m left`
  if (glance.stop !== null) {
    return `${left} · ${stopText(glance.stop, settings, board.model)}`
  }
  return glance.nextRefreshAt === null
    ? left
    : `${left} · next refresh ${at(glance.nextRefreshAt)}`
}

export function bandRow(
  kit: BandKit,
  board: Board,
  actions: BandActions,
): RenderElement {
  const { Box, Button, Svg, Text } = kit
  const { glance } = board
  const isLost = isLosing(board.week)
  const isOffAndCold = glance.stop === 'off' || glance.heat === 'cold'
  return (
    <Box gap={1} alignItems="center">
      {isLost && (
        <Text color="error" weight="semibold">
          {'⚠'} Losing {signedUsd(glance.weekNetUsd)} (7 days)
        </Text>
      )}
      <Text color={glance.heat === 'cold' ? 'suggestion' : 'warning'}>
        {glance.heat === 'warm' ? '●' : '○'}
      </Text>
      <Text>{stateOf(board)}</Text>
      {glance.heat === 'warm' && (
        <Svg
          source={meterSvg(glance.shareLeft, INK.warm, METER_WIDTH)}
          alt={`${String(glance.minutesLeft)} minutes of cache time left`}
          width={METER_WIDTH}
          height={6}
        />
      )}
      {!isLost && (
        <Text color="success">{signedUsd(glance.weekNetUsd)} (7 days)</Text>
      )}
      {!board.settings.isEnabled && isOffAndCold && (
        <Button key="on" label="Turn on" onPress={actions.toggle} />
      )}
      <Button
        key="open"
        label={isLost ? 'See why ▸' : 'cashwarm ▸'}
        onPress={actions.open}
      />
    </Box>
  )
}
