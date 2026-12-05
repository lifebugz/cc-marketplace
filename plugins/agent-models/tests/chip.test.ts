import { describe, expect, test } from 'claude-code/testing'

import { effortMeter, familyColor, modelName } from '../hooks/chip'

describe('the model name', () => {
  const NAMES = [
    ['claude-opus-5-5', 'opus', 'Opus 5.5'],
    ['claude-fable-5-2[1m]', 'fable', 'Fable 5.2 1M'],
    ['claude-haiku-4-5-20251001', 'haiku', 'Haiku 4.5'],
    ['us.anthropic.claude-sonnet-5-5', 'sonnet', 'Sonnet 5.5'],
    ['claude-opus-5', 'opus', 'Opus 5'],
  ] as const
  for (const [id, family, label] of NAMES) {
    test(`${id} is ${family}, drawn ${label}`, () => {
      expect(modelName(id)).toEqual({ family, label })
    })
  }

  for (const id of ['gpt-5', 'claude-mystery-1-0', 'opus']) {
    test(`an id it cannot read, ${id}, is drawn as it is`, () => {
      expect(modelName(id)).toEqual({ family: undefined, label: id })
    })
  }
})

describe('the family color', () => {
  test('each family has its own color, and an unknown one the text color', () => {
    expect([
      familyColor('fable'),
      familyColor('opus'),
      familyColor('sonnet'),
      familyColor('haiku'),
      familyColor(undefined),
    ]).toEqual(['claude', 'merged', 'permission', 'success', 'text'])
  })
})

describe('the effort meter', () => {
  const METERS = [
    ['low', '▰', '▱▱▱▱'],
    ['medium', '▰▰', '▱▱▱'],
    ['high', '▰▰▰', '▱▱'],
    ['xhigh', '▰▰▰▰', '▱'],
    ['max', '▰▰▰▰▰', ''],
  ] as const
  for (const [effort, filled, empty] of METERS) {
    test(`${effort} fills ${filled}`, () => {
      expect(effortMeter(effort)).toEqual({ filled, empty, word: effort })
    })
  }

  test('a number is drawn as the number alone', () => {
    expect(effortMeter(32)).toEqual({ filled: '', empty: '', word: '32' })
  })

  test('no effort draws no meter', () => {
    expect(effortMeter(undefined)).toBeUndefined()
  })
})
