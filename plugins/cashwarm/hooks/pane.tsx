import type { Elements, RenderElement } from 'claude-code'

import type { Period } from '../types'

import type { Slice } from './art'
import {
  INK,
  dailySvg,
  meterCells,
  ringSvg,
  splitCells,
  splitSvg,
  timelineSvg,
  timelineText,
} from './art'
import { netOf } from './stats'
import type { Totals } from './stats'
import type { Board } from './view'
import {
  PERIOD_NAMES,
  causeWords,
  clock,
  compactTokens,
  counted,
  isLosing,
  ledgerNote,
  lossReason,
  modelName,
  sharesOf,
  signedUsd,
  stopText,
  usd,
} from './view'

export interface PaneActions {
  readonly warmNow: () => void
  readonly warmAll: () => Promise<unknown>
  readonly toggle: () => Promise<unknown>
  readonly setWindow: (hours: number) => Promise<unknown>
  readonly setPeriod: (period: Period) => Promise<unknown>
  readonly reset: () => Promise<unknown>
  readonly close: () => Promise<unknown>
}

type RichKit = Readonly<
  Pick<Elements['desktop'], 'Box' | 'Button' | 'Svg' | 'Text'>
>
type TermKit = Readonly<
  Pick<Elements['terminal'], 'Box' | 'Button' | 'Raster' | 'Text'>
>

const PERIODS: readonly Period[] = ['session', 'week', 'all']
const WINDOW_STEPS: readonly number[] = [4, 8, 12, 24]
const SHORT_WINDOW_HOURS = 4
const SLICE_COLORS = [INK.gain, INK.loss, INK.unneeded, INK.miss] as const
const RICH_WIDTH = 420
const RULE = '─'
const SHORT_LABELS = ['paid off', 'no return', 'not needed', 'miss'] as const

function nextWindow(hours: number): number {
  return WINDOW_STEPS.find(step => step > hours) ?? WINDOW_STEPS[0] ?? hours
}

function nextPeriod(period: Period): Period {
  return PERIODS[(PERIODS.indexOf(period) + 1) % PERIODS.length] ?? 'week'
}

function slicesOf(totals: Totals): Slice[] {
  return sharesOf(totals).map((share, index) => ({
    share: share.share,
    color: SLICE_COLORS[index] ?? INK.rail,
  }))
}

function heatWords(board: Board): string {
  const { glance } = board
  if (glance.heat === 'warm') {
    return 'Cache is warm'
  }
  if (glance.heat === 'cold') {
    return 'Cache is cold'
  }
  return glance.heat === 'waiting'
    ? 'Waiting for the first reply'
    : 'Cache lifetime not known yet'
}

function planWords(board: Board): string {
  const { glance, moment, settings } = board
  const at = (ms: number): string => clock(ms, moment.utcOffsetMinutes)
  if (glance.heat !== 'warm') {
    return glance.heat === 'cold'
      ? `${glance.stop === null || glance.stop === 'off' || glance.stop === 'expired' ? '' : `No refresh was sent in time: ${stopText(glance.stop, settings, board.model)}. `}Your next message re-writes ${compactTokens(glance.prefixTokens)} tokens, about ${usd(glance.coldUsd)} more than a warm one.`
      : 'cashwarm starts after the first reply.'
  }
  if (glance.stop === 'off') {
    return `No refresh is planned. The cache goes cold at ${at(glance.expiresAt)}. After that, your next message costs about ${usd(glance.coldUsd)} more.`
  }
  if (glance.stop !== null) {
    return `No refresh is coming: ${stopText(glance.stop, settings, board.model)}. The cache goes cold at ${at(glance.expiresAt)}.`
  }
  const until = board.warmUntil === null ? '' : at(board.warmUntil)
  const why = board.isCapped
    ? 'the break-even cap'
    : `${String(settings.windowHours)}h after your last message`
  return `${String(board.planned.length)} planned · about ${usd(board.refreshUsd)} each · warm until ${until}, ${why}`
}

function netWord(totals: Totals): string {
  return isLosing(totals) ? 'Loss' : 'Gain'
}

function estimateNote(board: Board): string {
  return `List-price estimate, prices of ${board.pricesAsOf}. On a subscription these dollars stand for plan usage, not a charge.`
}

function offWords(totals: Totals): string[] {
  return [
    `${counted(totals.offCount, 'cold return', 'cold returns')} cost you extra ${usd(totals.offExtraUsd)}`,
    `${counted(totals.offRefreshes, 'refresh', 'refreshes')} would have cost ${usd(totals.offCostUsd)}`,
    `You would be ${totals.offNetUsd < 0 ? 'behind' : 'ahead'} by about ${usd(totals.offNetUsd)}`,
  ]
}

function offLine(totals: Totals): string {
  const side = totals.offNetUsd < 0 ? 'behind' : 'ahead'
  return `ESTIMATE, not counted: ${side} ${usd(totals.offNetUsd)} (${counted(totals.offCount, 'cold return', 'cold returns')} ${usd(totals.offExtraUsd)}, ${counted(totals.offRefreshes, 'refresh', 'refreshes')} ${usd(totals.offCostUsd)})`
}

function noteRow(board: Board, rule: string): string {
  if (board.shown.offCount > 0) {
    return offLine(board.shown)
  }
  return board.coldCauses === null
    ? rule
    : `last cold return after refreshing: ${causeWords(board.coldCauses)}`
}

export function richPane(
  kit: RichKit,
  board: Board,
  actions: PaneActions,
): RenderElement {
  const { Box, Button, Svg, Text } = kit
  const { glance, moment, settings, shown } = board
  const at = (ms: number): string => clock(ms, moment.utcOffsetMinutes)
  const isLost = isLosing(board.week)
  const heatColor = glance.heat === 'cold' ? INK.cold : INK.warm
  const note = ledgerNote(shown)
  return (
    <Box flexDirection="column" gap={1} padding={1}>
      <Box justifyContent="space-between" alignItems="center">
        <Text size="heading" weight="semibold">
          cashwarm
        </Text>
        <Button
          key="toggle"
          label={
            settings.isEnabled ? 'Refresh on · turn off' : 'Turn refresh on'
          }
          variant={settings.isEnabled ? 'secondary' : 'primary'}
          onPress={actions.toggle}
        />
      </Box>

      {isLost && (
        <Box
          flexDirection="column"
          gap={1}
          padding={1}
          borderStyle="round"
          borderColor="error"
        >
          <Text color="error" weight="semibold">
            {'⚠'} cashwarm is losing money
          </Text>
          <Text size="title" weight="semibold">
            {signedUsd(netOf(board.week))} in the last 7 days
          </Text>
          <Text>
            It has cost you {usd(-netOf(board.week))} more than it saved: it
            spent {usd(board.week.spentUsd)} on refreshes and saved{' '}
            {usd(board.week.savedUsd)}. Main reason: {lossReason(board.week)}
          </Text>
          <Box gap={1}>
            {settings.isEnabled && (
              <Button
                key="loss-off"
                label="Turn off"
                variant="primary"
                onPress={actions.toggle}
              />
            )}
            {settings.windowHours > SHORT_WINDOW_HOURS && (
              <Button
                key="loss-window"
                label={`Shorten window to ${String(SHORT_WINDOW_HOURS)}h`}
                onPress={async () => actions.setWindow(SHORT_WINDOW_HOURS)}
              />
            )}
          </Box>
        </Box>
      )}

      <Box gap={2} alignItems="center" padding={1} borderStyle="round">
        <Svg
          source={ringSvg(glance.shareLeft, heatColor)}
          alt={`${String(glance.minutesLeft)} minutes left`}
          width={120}
          height={120}
        />
        <Box flexDirection="column">
          <Text size="title" weight="semibold">
            {glance.heat === 'warm'
              ? `${String(glance.minutesLeft)}m left`
              : '—'}
          </Text>
          <Text
            weight="semibold"
            color={glance.heat === 'cold' ? 'suggestion' : 'warning'}
          >
            {glance.heat === 'warm' ? '●' : '○'} {heatWords(board)}
          </Text>
          {glance.heat !== 'waiting' && glance.heat !== 'unknown' && (
            <Text>
              {glance.heat === 'warm' ? 'Expires at' : 'Cold since'}{' '}
              {at(glance.expiresAt)}
            </Text>
          )}
          <Text dimColor>
            {compactTokens(glance.prefixTokens)} tokens ·{' '}
            {modelName(board.model)} · {board.ttl ?? '?'} cache
          </Text>
          {glance.heat === 'warm' && (
            <Text dimColor>Going cold would cost ≈ {usd(glance.coldUsd)}</Text>
          )}
        </Box>
      </Box>

      <Box flexDirection="column" padding={1} borderStyle="round">
        <Text weight="semibold">Refresh plan</Text>
        <Text dimColor>{planWords(board)}</Text>
        <Box gap={1}>
          <Button key="now" label="Refresh now" onPress={actions.warmNow} />
          <Button
            key="all"
            label="Refresh all open chats"
            onPress={actions.warmAll}
          />
        </Box>
        {board.planned.length > 0 && board.warmUntil !== null && (
          <Svg
            source={timelineSvg(
              moment.now,
              board.warmUntil,
              board.planned,
              RICH_WIDTH,
            )}
            alt={`${String(board.planned.length)} refreshes planned, the first at ${at(board.planned[0] ?? moment.now)}, warm until ${at(board.warmUntil)}`}
            width={RICH_WIDTH}
            height={20}
          />
        )}
        {board.planned.length > 0 && board.warmUntil !== null && (
          <Box justifyContent="space-between">
            <Text dimColor>Now {at(moment.now)}</Text>
            <Text color="warning">
              Next {at(board.planned[0] ?? moment.now)}
            </Text>
            <Text dimColor>Warm until {at(board.warmUntil)}</Text>
          </Box>
        )}
      </Box>

      {shown.offCount > 0 && (
        <Box flexDirection="column" padding={1} borderStyle="dashed">
          <Text weight="semibold">Missed while off · Estimate</Text>
          {offWords(shown).map(line => (
            <Text>{line}</Text>
          ))}
          <Text dimColor>
            This did not happen, so it is not part of the real numbers below.
          </Text>
        </Box>
      )}

      <Box flexDirection="column" gap={1} padding={1} borderStyle="round">
        <Box justifyContent="space-between" alignItems="center">
          <Text weight="semibold">Money · real</Text>
          <Box gap={1}>
            {PERIODS.map(period => (
              <Button
                key={`period-${period}`}
                label={PERIOD_NAMES[period]}
                variant={period === board.period ? 'primary' : 'secondary'}
                onPress={async () => actions.setPeriod(period)}
              />
            ))}
          </Box>
        </Box>
        <Box gap={3}>
          <Box flexDirection="column">
            <Text dimColor>Spent</Text>
            <Text size="heading">{usd(shown.spentUsd)}</Text>
            <Text dimColor>
              {counted(shown.refreshes, 'refresh', 'refreshes')} ·{' '}
              {compactTokens(shown.refreshTokens)} tokens
            </Text>
          </Box>
          <Box flexDirection="column">
            <Text dimColor>Saved</Text>
            <Text size="heading">{usd(shown.savedUsd)}</Text>
            <Text dimColor>
              {counted(shown.warmReturns, 'warm return', 'warm returns')} ·{' '}
              {compactTokens(shown.savedTokens)} tokens
            </Text>
          </Box>
          <Box flexDirection="column">
            <Text dimColor>Net</Text>
            <Text
              size="heading"
              weight="semibold"
              color={isLosing(shown) ? 'error' : 'success'}
            >
              {signedUsd(netOf(shown))}
            </Text>
            <Text
              weight="semibold"
              color={isLosing(shown) ? 'error' : 'success'}
            >
              {netWord(shown)}
            </Text>
          </Box>
        </Box>
        {note !== null && <Text color="warning">{note}</Text>}
        <Text dimColor>Where the {usd(shown.spentUsd)} went</Text>
        {shown.spentUsd > 0 && (
          <Svg
            source={splitSvg(slicesOf(shown), RICH_WIDTH)}
            alt={sharesOf(shown)
              .map(
                share =>
                  `${share.label} ${String(Math.round(share.share * 100))} percent`,
              )
              .join(', ')}
            width={RICH_WIDTH}
            height={12}
          />
        )}
        {sharesOf(shown).map(share => (
          <Box justifyContent="space-between">
            <Text>
              {share.label} <Text dimColor>· {share.hint}</Text>
            </Text>
            <Text>{usd(share.usd)}</Text>
          </Box>
        ))}
        {board.coldCauses !== null && (
          <Text dimColor>
            Last cold return after refreshing: {causeWords(board.coldCauses)}.
          </Text>
        )}
        <Text dimColor>Net per day, last 7 days</Text>
        <Svg
          source={dailySvg(
            board.daily.map(day => day.netUsd),
            RICH_WIDTH,
          )}
          alt={`Net per day: ${board.daily.map(day => signedUsd(day.netUsd)).join(', ')}`}
          width={RICH_WIDTH}
          height={52}
        />
        <Box justifyContent="space-between">
          {board.daily.map(day => (
            <Text
              size="caption"
              color={Math.round(day.netUsd * 100) < 0 ? 'error' : 'success'}
            >
              {signedUsd(day.netUsd).replace('$', '')}
            </Text>
          ))}
        </Box>
      </Box>

      <Box gap={1}>
        <Button
          key="window"
          label={`Window: ${String(settings.windowHours)}h`}
          onPress={async () =>
            actions.setWindow(nextWindow(settings.windowHours))
          }
        />
        <Button
          key="reset"
          label={
            board.isResetArmed
              ? 'Press again to delete all stats'
              : 'Reset stats'
          }
          onPress={actions.reset}
        />
        <Button
          key="close"
          label="Close"
          role="dismiss"
          onPress={actions.close}
        />
      </Box>
      <Text dimColor size="caption">
        {estimateNote(board)}
      </Text>
    </Box>
  )
}

export function terminalPane(
  kit: TermKit,
  board: Board,
  actions: PaneActions,
  columns: number,
): RenderElement {
  const { Box, Button, Raster, Text } = kit
  const { glance, moment, settings, shown } = board
  const at = (ms: number): string => clock(ms, moment.utcOffsetMinutes)
  const isLost = isLosing(board.week)
  const wide = Math.max(20, Math.min(columns, 100))
  const bar = Math.min(24, wide - 10)
  const rule = RULE.repeat(wide)
  return (
    <Box flexDirection="column">
      <Box gap={2}>
        <Text weight="semibold">cashwarm</Text>
        <Text>refresh {settings.isEnabled ? 'ON' : 'OFF'}</Text>
        <Button
          key="toggle"
          hotkey="r"
          label={settings.isEnabled ? 'turn off' : 'turn on'}
          onPress={actions.toggle}
        />
        <Button
          key="now"
          hotkey="n"
          label="refresh now"
          onPress={actions.warmNow}
        />
        <Button
          key="all"
          hotkey="a"
          label="refresh all"
          onPress={actions.warmAll}
        />
      </Box>
      {isLost && (
        <Text color="error" weight="semibold" wrap="truncate">
          {'▲'} LOSING cashwarm has cost you {usd(-netOf(board.week))} more than
          it saved in the last 7 days
        </Text>
      )}
      {isLost && (
        <Box gap={2}>
          <Text wrap="truncate">Why: {lossReason(board.week)}</Text>
          {settings.windowHours > SHORT_WINDOW_HOURS && (
            <Button
              key="loss-window"
              hotkey="4"
              label={`window ${String(SHORT_WINDOW_HOURS)}h`}
              onPress={async () => actions.setWindow(SHORT_WINDOW_HOURS)}
            />
          )}
        </Box>
      )}
      <Box gap={2}>
        <Text
          weight="semibold"
          color={glance.heat === 'cold' ? 'suggestion' : 'warning'}
        >
          {glance.heat === 'warm'
            ? '● WARM'
            : `○ ${heatWords(board).toUpperCase()}`}
        </Text>
        {glance.heat === 'warm' && (
          <Text>{String(glance.minutesLeft)}m left</Text>
        )}
        {glance.heat === 'warm' && (
          <Raster
            key="meter"
            columns={bar}
            rows={1}
            cells={meterCells(bar, glance.shareLeft, INK.warm)}
          />
        )}
        {glance.heat === 'warm' && <Text>expires {at(glance.expiresAt)}</Text>}
        {glance.heat === 'cold' && <Text>since {at(glance.expiresAt)}</Text>}
        {isLost && glance.nextRefreshAt !== null && (
          <Text>next refresh {at(glance.nextRefreshAt)}</Text>
        )}
      </Box>
      {!isLost && (
        <Text dimColor wrap="truncate">
          {planWords(board)}
        </Text>
      )}
      {!isLost && board.planned.length > 0 && board.warmUntil !== null && (
        <Text color="warning" wrap="truncate">
          {at(moment.now)}{' '}
          {timelineText(
            moment.now,
            board.warmUntil,
            board.planned,
            Math.max(10, wide - 14),
          )}{' '}
          {at(board.warmUntil)}
        </Text>
      )}
      <Text dimColor wrap="truncate">
        {noteRow(board, rule)}
      </Text>
      <Box gap={3}>
        <Text weight="semibold">
          {PERIOD_NAMES[board.period].toUpperCase()}
        </Text>
        <Text>spent {usd(shown.spentUsd)}</Text>
        <Text>saved {usd(shown.savedUsd)}</Text>
        <Text weight="semibold" color={isLosing(shown) ? 'error' : 'success'}>
          net {signedUsd(netOf(shown))} {netWord(shown).toUpperCase()}
        </Text>
      </Box>
      <Box gap={2}>
        <Raster
          key="split"
          columns={Math.min(40, wide - 30)}
          rows={1}
          cells={splitCells(Math.min(40, wide - 30), slicesOf(shown))}
        />
        <Text dimColor>where the {usd(shown.spentUsd)} went</Text>
      </Box>
      <Box gap={2}>
        {sharesOf(shown).map((share, index) => (
          <Text wrap="truncate">
            <Text color={SLICE_COLORS[index] ?? INK.rail}>■</Text>{' '}
            {SHORT_LABELS[index] ?? share.label} {usd(share.usd)}
          </Text>
        ))}
      </Box>
      <Text wrap="truncate">
        per day{' '}
        {board.daily
          .map(day => signedUsd(day.netUsd).replace('$', ''))
          .join('  ')}
      </Text>
      <Text wrap="truncate">
        all time spent {usd(board.all.spentUsd)} · saved{' '}
        {usd(board.all.savedUsd)} · net {signedUsd(netOf(board.all))}
      </Text>
      <Text dimColor wrap="truncate">
        {ledgerNote(shown) ??
          `list-price estimate · prices of ${board.pricesAsOf} · on a subscription: plan usage`}
      </Text>
      <Box gap={2}>
        <Button
          key="period"
          hotkey="p"
          label={PERIOD_NAMES[nextPeriod(board.period)].toLowerCase()}
          onPress={async () => actions.setPeriod(nextPeriod(board.period))}
        />
        <Button
          key="window"
          hotkey="w"
          label={`window ${String(settings.windowHours)}h`}
          onPress={async () =>
            actions.setWindow(nextWindow(settings.windowHours))
          }
        />
        <Button
          key="reset"
          hotkey="x"
          label={
            board.isResetArmed
              ? 'press again to delete all stats'
              : 'reset stats'
          }
          onPress={actions.reset}
        />
        <Button
          key="close"
          hotkey="q"
          label="close"
          role="dismiss"
          onPress={actions.close}
        />
      </Box>
    </Box>
  )
}
