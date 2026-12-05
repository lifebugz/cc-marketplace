import type { AgentInfo, ModelEffort, On, RenderSurface } from 'claude-code'
import type { Engine, Mounted } from 'claude-code/testing'
import { describe, expect, test } from 'claude-code/testing'

interface Agent {
  readonly id: string
  readonly model?: string
  readonly effort?: ModelEffort | number
  readonly lastRequest?: {
    readonly at: number
    readonly model: string
    readonly effort?: ModelEffort | number
  }
  readonly hasRow?: boolean
}

const OPUS: Agent = { id: 'a1', model: 'claude-opus-5-5' }

function infoOf(agent: Agent): AgentInfo {
  return {
    description: 'Build tracker item B01',
    type: 'general-purpose',
    status: 'running',
    name: `builder-${agent.id}`,
    kind: 'local_agent',
    taskStatus: 'running',
    label: 'Build tracker item B01',
    startTime: 0,
    cwd: '/work',
    tokenCount: 0,
    tokenSamples: [],
    hasRow: true,
    ...agent,
  }
}

function listing(on: On, agents: readonly Agent[]): void {
  on('agent.list', () => ({ value: agents.map(infoOf) }))
}

async function mount(
  $: Engine,
  surface: RenderSurface,
  agent: Agent,
  columns = 120,
): Promise<Mounted<RenderSurface, 'AgentRow'>> {
  return $.ui.mount({
    plugin: 'agent-models',
    surface,
    component: 'AgentRow',
    requestId: agent.id,
    props: { ...infoOf(agent), rowIds: [agent.id], columns, isHidden: false },
  })
}

describe('the terminal row', () => {
  test('the last request names the model and its effort', async ($, on) => {
    const agent: Agent = {
      ...OPUS,
      effort: 'low',
      lastRequest: { at: 0, model: 'claude-opus-5-5', effort: 'high' },
    }
    listing(on, [agent])
    const ui = await mount($, 'terminal', agent)

    expect(
      (await ui.find({ type: 'Text', text: /Opus 5\.5/ }))?.props['color'],
    ).toBe('merged')
    expect((await ui.find({ type: 'Text', text: '▰▰▰' }))?.props['color']).toBe(
      'merged',
    )
    expect((await ui.find({ type: 'Text', text: '▱▱' }))?.props['color']).toBe(
      'subtle',
    )
    expect(await ui.find({ type: 'Text', text: /high/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /low/ })).toBeUndefined()
    expect(await ui.keepsBeneath()).toBe(true)
    await ui.unmount()
  })

  test('a request that sent no effort draws no meter', async ($, on) => {
    const agent: Agent = {
      ...OPUS,
      effort: 'high',
      lastRequest: { at: 0, model: 'claude-haiku-4-5-20251001' },
    }
    listing(on, [agent])
    const ui = await mount($, 'terminal', agent)

    expect(
      (await ui.find({ type: 'Text', text: /Haiku 4\.5/ }))?.props['color'],
    ).toBe('success')
    expect(await ui.find({ type: 'Text', text: /[▰▱]/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /high/ })).toBeUndefined()
    await ui.unmount()
  })

  test('before its first request the row shows the model it was given', async ($, on) => {
    const agent: Agent = {
      id: 'a2',
      model: 'claude-sonnet-5-5',
      effort: 'medium',
    }
    listing(on, [agent])
    const ui = await mount($, 'terminal', agent)

    expect(await ui.find({ type: 'Text', text: /Sonnet 5\.5/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '▰▰' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /medium/ })).toBeDefined()
    await ui.unmount()
  })

  test('the chip is as wide as the widest model in the list', async ($, on) => {
    const fable: Agent = { id: 'a3', model: 'claude-fable-5-2[1m]' }
    const rowless: Agent = {
      id: 'a4',
      model: 'some-very-long-model-name-nobody-draws',
      hasRow: false,
    }
    listing(on, [OPUS, fable, rowless])
    const ui = await mount($, 'terminal', OPUS)

    expect((await ui.find({ type: 'Text', text: /Opus 5\.5/ }))?.text).toBe(
      '◆ Opus 5.5'.padEnd('◆ Fable 5.2 1M'.length),
    )
    await ui.unmount()
  })

  test('a narrow row keeps the word and drops the meter', async ($, on) => {
    const agent: Agent = { ...OPUS, effort: 'xhigh' }
    listing(on, [agent])
    const ui = await mount($, 'terminal', agent, 60)

    expect(await ui.find({ type: 'Text', text: /[▰▱]/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /xhigh/ })).toBeDefined()
    await ui.unmount()
  })

  test('a teammate in a pane of its own keeps the engine row', async ($, on) => {
    const teammate: Agent = { id: 'a5' }
    listing(on, [teammate])
    const ui = await mount($, 'terminal', teammate)

    expect(await ui.find({ type: 'Text', text: /◆/ })).toBeUndefined()
    expect(await ui.keepsBeneath()).toBe(true)
    await ui.unmount()
  })
})

describe('the one-line surfaces', () => {
  for (const surface of ['desktop', 'vscode', 'mobile'] as const) {
    test(`${surface} gets the model and effort in the label`, async ($, on) => {
      const labels: string[] = []
      on('ui.render', { component: 'AgentRow' }, async (_, e, next) => {
        labels.push(e.props.label)
        return next(e)
      })
      const agent: Agent = { ...OPUS, effort: 'high' }
      const ui = await mount($, surface, agent)

      expect(labels).toEqual(['Opus 5.5 · high · Build tracker item B01'])
      await ui.unmount()
    })
  }
})
