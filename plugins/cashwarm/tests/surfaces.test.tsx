import type { Engine, MockClock } from 'claude-code/testing'
import { describe, expect, test } from 'claude-code/testing'

import { NO_GAP, totalsFrom } from '../hooks/stats'

import { HOUR, MINUTE, MODEL, SESSION, START, world } from './world'

const PANE = {
  plugin: 'cashwarm',
  component: 'Pane',
  requestId: 'cashwarm',
  props: {
    title: 'cashwarm',
    isFocused: false,
    bodyColumns: 100,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

const BAND = {
  plugin: 'cashwarm',
  component: 'AbovePrompt',
  requestId: 'above-prompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const LOSSES = {
  [`s:other`]: {
    version: 1,
    updatedAt: START - HOUR,
    gaps: [
      {
        ...NO_GAP,
        startedAt: START - 3 * HOUR,
        at: START - HOUR,
        outcome: 'none',
        refreshes: 4,
        spentUsd: 0.28,
      },
    ],
  },
}

const COLD_RETURN = {
  [`s:${SESSION}`]: {
    version: 1,
    updatedAt: START - HOUR,
    gaps: [
      {
        ...NO_GAP,
        startedAt: START - 3 * HOUR,
        at: START - HOUR,
        outcome: 'cold',
        refreshes: 2,
        spentUsd: 0.14,
        causes: ['system_prompt_changed'],
      },
    ],
  },
}

function rowsOf(drawn: unknown): number {
  const children: unknown =
    typeof drawn === 'object' && drawn !== null
      ? Reflect.get(drawn, 'children')
      : undefined
  return Array.isArray(children) ? children.length : 0
}

async function live($: Engine, clock: MockClock | null): Promise<void> {
  await $.session.start({
    cwd: '/work',
    surface: 'terminal',
    isInteractive: true,
  })
  const stream = $.turn.step({
    turnId: 'turn-1',
    index: 0,
    model: MODEL,
    messageCount: 3,
  })
  let step = await stream.next()
  while (step.done !== true) {
    step = await stream.next()
  }
  await $.turn.complete({
    turnId: 'turn-1',
    answer: 'ok',
    durationMs: 1000,
    isAborted: false,
    reason: 'answer',
  })
  await clock?.advance(18 * MINUTE)
}

async function secondTurn($: Engine, clock: MockClock | null): Promise<void> {
  const stream = $.turn.step({
    turnId: 'turn-2',
    index: 0,
    model: MODEL,
    messageCount: 5,
  })
  let step = await stream.next()
  while (step.done !== true) {
    step = await stream.next()
  }
  await $.turn.complete({
    turnId: 'turn-2',
    answer: 'ok',
    durationMs: 1000,
    isAborted: false,
    reason: 'answer',
  })
  await clock?.advance(2 * MINUTE)
}

describe('the pane', () => {
  test('shows the cache state, the plan and the money on every surface that draws', async ($, on) => {
    const seen = world(on)
    await live($, seen.clock)

    for (const surface of ['terminal', 'desktop', 'vscode'] as const) {
      const ui = await $.ui.mount({ ...PANE, surface })
      expect(await ui.find({ text: /42m left/ })).toBeDefined()
      expect(await ui.find({ text: /12 planned/ })).toBeDefined()
      expect(await ui.find({ text: /spent \$0\.00|Spent/ })).toBeDefined()
      expect(await ui.find({ text: /[Ll]ist-price estimate/ })).toBeDefined()
      await ui.unmount()
    }
  })

  test('draws its pictures as Svg on desktop and as colored cells in the terminal', async ($, on) => {
    const seen = world(on)
    await live($, seen.clock)

    const desktop = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect((await desktop.findAll({ type: 'Svg' })).length).toBeGreaterThan(1)
    await desktop.unmount()
    const terminal = await $.ui.mount({ ...PANE, surface: 'terminal' })
    expect((await terminal.findAll({ type: 'Raster' })).length).toBe(2)
    await terminal.unmount()
  })

  test('turns refreshing off through the setting, from its button', async ($, on) => {
    const seen = world(on)
    await live($, seen.clock)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'toggle' })

    expect(seen.configured).toEqual([{ key: 'cashwarm.enabled', value: false }])
    await ui.unmount()
  })

  test('keeps a change in its own store where there is no settings menu, and applies it at once', async ($, on) => {
    const seen = world(on, { hasNoMenu: true })
    await live($, seen.clock)
    const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
    await ui.press({ key: 'toggle' })

    expect(seen.stored.get('overrides')).toEqual({
      enabled: { value: false, over: true },
    })
    expect(await ui.find({ text: /No refresh is planned/ })).toBeDefined()
    expect(seen.toasts).toEqual([])
    await ui.unmount()
  })

  test('keeps a change another session kept in the store meanwhile', async ($, on) => {
    const seen = world(on, {
      hasNoMenu: true,
      othersWrite: { overrides: { windowHours: { value: 4, over: 12 } } },
    })
    await live($, seen.clock)
    const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
    await ui.press({ key: 'toggle' })

    expect(seen.stored.get('overrides')).toEqual({
      enabled: { value: false, over: true },
      windowHours: { value: 4, over: 12 },
    })
    expect((await ui.find({ key: 'window' }))?.props['label']).toBe(
      'Window: 4h',
    )
    await ui.unmount()
  })

  test('says so when the store refuses the change', async ($, on) => {
    const seen = world(on, { hasNoMenu: true, deniedWrites: ['overrides'] })
    await live($, seen.clock)
    const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
    await ui.press({ key: 'toggle' })

    expect(seen.toasts).toEqual([
      'That setting could not be saved: cashwarm: $.store.set: the disk is full',
    ])
    expect(await ui.find({ text: /12 planned/ })).toBeDefined()
    await ui.unmount()
  })

  test('says why the last refreshed conversation still came back cold', async ($, on) => {
    const seen = world(on, { store: COLD_RETURN })
    await live($, seen.clock)

    const desktop = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(
      await desktop.find({
        text: 'Last cold return after refreshing: the system prompt changed.',
      }),
    ).toBeDefined()
    await desktop.unmount()
    const terminal = await $.ui.mount({ ...PANE, surface: 'terminal' })
    expect(
      await terminal.find({
        text: 'last cold return after refreshing: the system prompt changed',
      }),
    ).toBeDefined()
    await terminal.unmount()
  })

  test('starts from a change kept in its own store', async ($, on) => {
    const seen = world(on, {
      store: { overrides: { windowHours: { value: 4, over: 12 } } },
    })
    await live($, seen.clock)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

    expect((await ui.find({ key: 'window' }))?.props['label']).toBe(
      'Window: 4h',
    )
    await ui.unmount()
  })

  test(
    'drops its own kept value once the setting itself has changed',
    { options: { windowHours: 8 } },
    async ($, on) => {
      const seen = world(on, {
        store: { overrides: { windowHours: { value: 4, over: 12 } } },
      })
      await live($, seen.clock)
      const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

      expect((await ui.find({ key: 'window' }))?.props['label']).toBe(
        'Window: 8h',
      )
      expect(seen.stored.get('overrides')).toEqual({})
      await ui.unmount()
    },
  )

  test('drops its own kept value when the settings menu takes the change', async ($, on) => {
    const seen = world(on, {
      store: { overrides: { windowHours: { value: 4, over: 12 } } },
    })
    await live($, seen.clock)
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    await ui.press({ key: 'window' })

    expect(seen.configured).toEqual([{ key: 'cashwarm.windowHours', value: 8 }])
    expect(seen.stored.get('overrides')).toEqual({})
    await ui.unmount()
  })

  test('steps the window through 4, 8, 12 and 24 hours', async ($, on) => {
    const seen = world(on)
    await live($, seen.clock)
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    await ui.press({ key: 'window' })

    expect(seen.configured).toEqual([
      { key: 'cashwarm.windowHours', value: 24 },
    ])
    await ui.unmount()
  })

  test('switches the money period', async ($, on) => {
    const seen = world(on, { store: LOSSES })
    await live($, seen.clock)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(
      await ui.find({ type: 'Text', text: /^4 refreshes ·/ }),
    ).toBeDefined()

    await ui.press({ key: 'period-session' })
    expect(
      await ui.find({ type: 'Text', text: /^4 refreshes ·/ }),
    ).toBeUndefined()
    expect(
      await ui.find({ type: 'Text', text: /^0 refreshes ·/ }),
    ).toBeDefined()
    await ui.unmount()
  })

  test('shows the loss, its main reason and the two ways out when the week is negative', async ($, on) => {
    const seen = world(on, { store: LOSSES })
    await live($, seen.clock)

    for (const surface of ['terminal', 'desktop'] as const) {
      const ui = await $.ui.mount({ ...PANE, surface })
      expect(
        await ui.find({ text: /cost you \$0\.28 more than it saved/ }),
      ).toBeDefined()
      expect(
        await ui.find({
          text: /\$0\.28 went on 4 refreshes for sessions you never came back to/,
        }),
      ).toBeDefined()
      await ui.press({ key: 'loss-window' })
      await ui.unmount()
    }
    expect(seen.configured).toEqual([
      { key: 'cashwarm.windowHours', value: 4 },
      { key: 'cashwarm.windowHours', value: 4 },
    ])
  })

  test('fits the terminal in 12 rows, gaining or losing', async ($, on) => {
    const seen = world(on, { store: LOSSES })
    await live($, seen.clock)
    const losing = await $.ui.mount({ ...PANE, surface: 'terminal' })
    expect(rowsOf(await losing.drawn())).toBe(12)

    await losing.press({ key: 'reset' })
    await losing.press({ key: 'reset' })
    expect(rowsOf(await losing.drawn())).toBe(12)
    await losing.unmount()
  })

  test('stays within 12 rows with a missed-while-off estimate, gaining or losing', async ($, on) => {
    const off = {
      ...NO_GAP,
      startedAt: START - 2 * HOUR,
      at: START - HOUR,
      outcome: 'off',
      offExtraUsd: 2.5,
      offRefreshes: 2,
      offCostUsd: 0.14,
      offNetUsd: 2.36,
    }
    const seen = world(on, {
      store: {
        's:off': { version: 1, updatedAt: START, gaps: [off] },
        ...LOSSES,
      },
    })
    await live($, seen.clock)
    const losing = await $.ui.mount({ ...PANE, surface: 'terminal' })
    expect(
      await losing.find({
        type: 'Text',
        text: 'ESTIMATE, not counted: ahead $2.36 (1 cold return $2.50, 2 refreshes $0.14)',
      }),
    ).toBeDefined()
    expect(rowsOf(await losing.drawn())).toBe(12)
    await losing.unmount()
  })

  test('shows the missed-while-off estimate beside the plan without a thirteenth row', async ($, on) => {
    const off = {
      ...NO_GAP,
      startedAt: START - 2 * HOUR,
      at: START - HOUR,
      outcome: 'off',
      offExtraUsd: 2.5,
      offRefreshes: 2,
      offCostUsd: 0.14,
      offNetUsd: 2.36,
    }
    const seen = world(on, {
      store: { 's:off': { version: 1, updatedAt: START, gaps: [off] } },
    })
    await live($, seen.clock)
    const gaining = await $.ui.mount({ ...PANE, surface: 'terminal' })
    expect(
      await gaining.find({ text: /ESTIMATE, not counted: ahead \$2\.36/ }),
    ).toBeDefined()
    expect(rowsOf(await gaining.drawn())).toBe(12)
    await gaining.unmount()

    const rich = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await rich.find({ text: /This did not happen/ })).toBeDefined()
    await rich.unmount()
  })

  test('folds a session untouched for 90 days into one total that all time still counts', async ($, on) => {
    const day = 24 * HOUR
    const old = {
      version: 1,
      updatedAt: START - 91 * day,
      gaps: [
        {
          ...NO_GAP,
          startedAt: START - 92 * day,
          at: START - 91 * day,
          outcome: 'paid',
          refreshes: 2,
          spentUsd: 0.5,
          savedUsd: 3,
          savedTokens: 1000,
        },
      ],
    }
    const seen = world(on, { store: { 's:old': old } })
    await live($, seen.clock)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

    expect(seen.stored.has('s:old')).toBe(false)
    expect(totalsFrom(seen.stored.get('archive'))?.spentUsd).toBe(0.5)
    expect(totalsFrom(seen.stored.get('archive'))?.savedUsd).toBe(3)
    expect(
      await ui.find({ type: 'Text', text: /^0 refreshes ·/ }),
    ).toBeDefined()

    await ui.press({ key: 'period-all' })
    expect(
      await ui.find({ type: 'Text', text: /^2 refreshes ·/ }),
    ).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '+$2.50' })).toBeDefined()
    await ui.unmount()
  })

  test('deletes the stats only on a second press of reset', async ($, on) => {
    const seen = world(on, { store: LOSSES })
    await live($, seen.clock)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    await ui.press({ key: 'reset' })
    expect(seen.stored.has('s:other')).toBe(true)
    expect(
      await ui.find({ text: /Press again to delete all stats/ }),
    ).toBeDefined()

    await ui.press({ key: 'reset' })
    expect(seen.stored.has('s:other')).toBe(false)
    expect(await ui.find({ text: /cost you/ })).toBeUndefined()
    await ui.unmount()
  })

  test('refreshes this chat from its button, in the terminal and outside it', async ($, on) => {
    const seen = world(on)
    await live($, seen.clock)
    await secondTurn($, seen.clock)

    for (const surface of ['terminal', 'desktop', 'vscode'] as const) {
      const ui = await $.ui.mount({ ...PANE, surface })
      await ui.press({ key: 'now' })
      await seen.clock?.advance(2 * MINUTE)
      expect(seen.barToasts.at(-1)?.text).toMatch(
        /^refreshed ≈ \$0\.\d\d · warm until \d\d:\d\d$/,
      )
      await ui.unmount()
    }
    expect(seen.prompts).toHaveLength(3)
  })

  test('asks every open chat from its button, and shows the summary 12 seconds later', async ($, on) => {
    const seen = world(on)
    await live($, seen.clock)
    await secondTurn($, seen.clock)

    for (const surface of ['terminal', 'vscode'] as const) {
      const ui = await $.ui.mount({ ...PANE, surface })
      await ui.press({ key: 'all' })
      await seen.clock?.advance(12 * 1000)
      await ui.unmount()
    }
    expect(seen.prompts).toHaveLength(1)
    expect(seen.barToasts.map(toast => toast.text)).toEqual([
      'asked every open chat to refresh · summary in 12s',
      expect.stringMatching(/^refreshed 1 chat ≈ \$0\.\d\d \(shop\)$/),
      'asked every open chat to refresh · summary in 12s',
      'refreshed 0 chats · 1 already fresh (shop)',
    ])
  })

  test('gives the terminal a key for each of the two refreshes', async ($, on) => {
    const seen = world(on)
    await live($, seen.clock)
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

    expect((await ui.find({ key: 'now' }))?.props['hotkey']).toBe('n')
    expect((await ui.find({ key: 'all' }))?.props['hotkey']).toBe('a')
    await ui.unmount()
  })

  test('closes from its button', async ($, on) => {
    const seen = world(on)
    await live($, seen.clock)
    const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
    await ui.press({ key: 'close' })

    expect(seen.closed).toEqual(['cashwarm'])
    await ui.unmount()
  })
})

describe('the band', () => {
  test('is one row with the state, the net and the pane button in VS Code and Desktop', async ($, on) => {
    const seen = world(on)
    await live($, seen.clock)

    for (const surface of ['desktop', 'vscode'] as const) {
      const ui = await $.ui.mount({ ...BAND, surface })
      expect(
        await ui.find({ text: /Warm · 42m left · next refresh/ }),
      ).toBeDefined()
      expect(await ui.find({ text: /\+\$0\.00 \(7 days\)/ })).toBeDefined()
      await ui.press({ key: 'open' })
      await ui.unmount()
    }
    expect(seen.opened).toEqual(['cashwarm', 'cashwarm'])
  })

  test('puts the loss first and offers to see why', async ($, on) => {
    const seen = world(on, { store: LOSSES })
    await live($, seen.clock)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

    expect(await ui.find({ text: /Losing −\$0\.28 \(7 days\)/ })).toBeDefined()
    expect((await ui.find({ key: 'open' }))?.props['label']).toBe('See why ▸')
    await ui.unmount()
  })

  test('draws nothing in the terminal, where the status line shows the state', async ($, on) => {
    const seen = world(on)
    await live($, seen.clock)
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

    expect(await ui.find({ type: 'Text' })).toBeUndefined()
    await ui.unmount()
  })
})

describe('the /cashwarm command', () => {
  test('opens and closes the pane, with one replacing line on the notification bar and no text for the conversation', async ($, on) => {
    const seen = world(on)
    await live($, seen.clock)
    const run = {
      command: 'cashwarm',
      args: '',
      origin: { kind: 'composer' },
      presentation: { isFullscreen: true, columns: 120 },
    } as const

    expect(await $.command.run(run)).toEqual({})
    expect(seen.opened).toEqual(['cashwarm'])
    expect(await $.command.run(run)).toEqual({})
    expect(seen.closed).toEqual(['cashwarm'])
    expect(seen.barToasts).toEqual([
      { text: 'pane opened', key: 'cashwarm' },
      { text: 'pane closed', key: 'cashwarm' },
    ])
  })
})
