import { describe, expect, test } from 'claude-code/testing'

import type { Chat, Named } from '../hooks/calls'
import {
  answerKey,
  answerOf,
  answererOf,
  beatOf,
  callOf,
  dirOf,
  isBeating,
  isOpen,
  reportOf,
  resultText,
  summaryOf,
  titleOf,
  titlesIn,
} from '../hooks/calls'

import { START } from './world'

function chat(title: string, folder: string): Chat {
  return { title, dir: `~/work/${folder}` }
}

function unpaid(state: Named['state'], title: string, folder: string): Named {
  return { state, usd: 0, ...chat(title, folder) }
}

function refreshed(usd: number, title: string, folder: string): Named {
  return { state: 'refreshed', usd, ...chat(title, folder) }
}

function titleRow(kind: 'ai' | 'custom', title: string): string {
  return kind === 'ai'
    ? JSON.stringify({ type: 'ai-title', aiTitle: title, sessionId: 's' })
    : JSON.stringify({
        type: 'custom-title',
        customTitle: title,
        sessionId: 's',
      })
}

describe('the one-line summary of a refresh of every open chat', () => {
  test('counts the refreshed chats with their cost, then each reason once, each with its chats', () => {
    const answers = [
      refreshed(0.0684, 'fix the login bug', 'shop'),
      refreshed(0.0642, 'taxes 2026', 'home'),
      refreshed(0.0574, '', 'api'),
      unpaid('fresh', 'notes', 'home'),
      unpaid('cold', 'old plan', 'shop'),
      unpaid('cold', '', 'web'),
      unpaid('busy', 'story', 'books'),
    ]

    expect(summaryOf(answers, [])).toBe(
      'refreshed 3 chats ≈ $0.19 (fix the login bug [shop], taxes 2026 [home], api) · 1 already fresh (notes [home]) · 2 cold (old plan [shop], web) · 1 busy (story [books])',
    )
  })

  test('says one chat, not one chats', () => {
    expect(summaryOf([refreshed(0.0242, 'taxes', 'home')], [])).toBe(
      'refreshed 1 chat ≈ $0.02 (taxes [home])',
    )
  })

  test('says so when no chat was refreshed', () => {
    expect(
      summaryOf(
        [unpaid('cold', 'taxes', 'home'), unpaid('nothing', '', 'web')],
        [],
      ),
    ).toBe('refreshed 0 chats · 1 cold (taxes [home]) · 1 nothing cached (web)')
  })

  test('shows a chat that has not answered in time as still refreshing', () => {
    expect(summaryOf([unpaid('working', 'taxes', 'home')], [])).toBe(
      'refreshed 0 chats · 1 still refreshing (taxes [home])',
    )
  })

  test('gives a refresh that found the cache gone its own cost', () => {
    const answers: Named[] = [
      refreshed(0.07, 'taxes', 'home'),
      { state: 'missed', usd: 1.2, ...chat('api', 'web') },
      { state: 'reset', usd: 0.02, ...chat('', 'old') },
      unpaid('gone', 'a', 'x'),
      unpaid('unfinished', 'b', 'x'),
      unpaid('failed', 'c', 'x'),
      unpaid('unavailable', 'd', 'x'),
    ]

    expect(summaryOf(answers, [])).toBe(
      'refreshed 1 chat ≈ $0.07 (taxes [home]) · 1 found the cache gone ≈ $1.20 (api [web]) · 1 reset during the refresh ≈ $0.02 (old) · 1 failed (c [x]) · 1 not available (d [x]) · 1 cache gone (a [x]) · 1 no finished turn (b [x])',
    )
  })

  test('names the open chats that gave no answer, last', () => {
    expect(
      summaryOf(
        [refreshed(0.07, 'taxes', 'home'), unpaid('cold', 'api', 'web')],
        [chat('notes', 'home'), chat('', 'shop')],
      ),
    ).toBe(
      'refreshed 1 chat ≈ $0.07 (taxes [home]) · 1 cold (api [web]) · 2 did not answer (notes [home], shop)',
    )
    expect(summaryOf([], [chat('notes', 'home')])).toBe(
      'refreshed 0 chats · 1 did not answer (notes [home])',
    )
  })

  test('calls a chat with no title and no folder an unnamed chat', () => {
    expect(summaryOf([], [{ title: '', dir: '' }])).toBe(
      'refreshed 0 chats · 1 did not answer (unnamed chat)',
    )
  })

  test('says so when no chat answered', () => {
    expect(summaryOf([], [])).toBe('no open chat answered')
  })
})

describe('the report a shell gets', () => {
  test('is the counts on one line, then one line for each chat with its title and its folder', () => {
    const answers: Named[] = [
      refreshed(0.0684, 'fix the login bug', 'shop'),
      refreshed(0.00089638, '', 'api'),
      unpaid('cold', 'old plan', 'shop'),
    ]

    expect(reportOf(answers, [chat('taxes 2026', 'home')])).toBe(
      [
        'refreshed 2 chats ≈ $0.07 · 1 cold · 1 did not answer',
        '  refreshed ≈ $0.07    fix the login bug  ~/work/shop',
        '  refreshed ≈ $0.0009  -                  ~/work/api',
        '  cold                 old plan           ~/work/shop',
        '  did not answer       taxes 2026         ~/work/home',
      ].join('\n'),
    )
  })

  test('says so when no chat answered', () => {
    expect(reportOf([], [])).toBe('no open chat answered')
  })
})

describe('the line for one chat', () => {
  test('gives the cost and the new expiry of a refresh', () => {
    expect(resultText({ state: 'refreshed', usd: 0.0684 }, '19:12')).toBe(
      'refreshed ≈ $0.07 · warm until 19:12',
    )
  })

  test('shows a cost under one cent with four decimals, never as $0.00', () => {
    expect(resultText({ state: 'refreshed', usd: 0.00089638 }, '19:12')).toBe(
      'refreshed ≈ $0.0009 · warm until 19:12',
    )
    expect(resultText({ state: 'refreshed', usd: 0 }, '19:12')).toBe(
      'refreshed ≈ $0.00 · warm until 19:12',
    )
  })

  test('gives the cost of a refresh that the conversation did not keep', () => {
    expect(resultText({ state: 'missed', usd: 1.2 }, '19:12')).toBe(
      'the refresh found the cache gone and re-wrote the conversation ≈ $1.20',
    )
    expect(resultText({ state: 'reset', usd: 0.0208 }, '19:12')).toBe(
      'the conversation was reset during the refresh ≈ $0.02',
    )
  })

  test('gives the reason when no refresh was sent', () => {
    expect(resultText({ state: 'cold', usd: 0 }, '19:12')).toBe(
      'not refreshed: the cache is cold, a refresh would re-write the whole conversation',
    )
  })
})

describe('the title of a chat', () => {
  test('is the last title Claude Code generated, when the person gave none', () => {
    const rows = [
      titleRow('ai', 'Reading big.txt'),
      titleRow('ai', 'Fix the login bug'),
    ].join('\n')

    expect(titlesIn(rows)).toEqual({ generated: 'Fix the login bug' })
    expect(titleOf(titlesIn(rows))).toBe('Fix the login bug')
  })

  test('is the last title the person gave, whatever was generated after it', () => {
    const rows = [
      titleRow('ai', 'Reading big.txt'),
      titleRow('custom', 'taxes'),
      titleRow('custom', 'taxes 2026'),
      titleRow('ai', 'Something newer'),
    ].join('\n')

    expect(titleOf(titlesIn(rows))).toBe('taxes 2026')
  })

  test('keeps quotes and other escaped letters of a title', () => {
    expect(titleOf(titlesIn(titleRow('custom', 'the "big" plan \\ ü')))).toBe(
      'the "big" plan \\ ü',
    )
  })

  test('is empty where the file holds no title row', () => {
    const rows = [
      '',
      '{"type":"user","message":{"content":"{\\"type\\":\\"ai-title\\",\\"aiTitle\\":\\"quoted\\"}"}}',
      ' {"type":"ai-title","aiTitle":"indented"}',
      titleRow('ai', '   '),
    ].join('\n')

    expect(titlesIn(rows)).toEqual({})
    expect(titleOf({})).toBe('')
  })

  test('is cut to 32 characters', () => {
    const cut = titleOf({ custom: 'a'.repeat(40) })

    expect(cut).toBe(`${'a'.repeat(31)}…`)
    expect(cut).toHaveLength(32)
  })
})

describe('the folder of a chat', () => {
  test('is shown from the home folder where it lies under it', () => {
    expect(dirOf('/Users/sam/work/shop', '/Users/sam')).toBe('~/work/shop')
    expect(dirOf('/Users/samantha/shop', '/Users/sam')).toBe(
      '/Users/samantha/shop',
    )
    expect(dirOf('/srv/shop', '/Users/sam')).toBe('/srv/shop')
    expect(dirOf('/Users/sam', '/Users/sam')).toBe('~')
    expect(dirOf('/srv/shop', undefined)).toBe('/srv/shop')
    expect(dirOf('/srv/shop', '')).toBe('/srv/shop')
  })
})

describe('what the store holds', () => {
  test('keeps each answer under its call and its session', () => {
    const key = answerKey({ id: 'asker:7', at: START }, 'session-two')

    expect(key).toBe('answer:asker:7/session-two')
    expect(answererOf(key)).toBe('session-two')
  })

  test('reads a call and an answer back', () => {
    const answer = {
      id: 'a',
      at: START,
      state: 'refreshed',
      usd: 0.07,
      title: 'taxes',
      dir: '~/work/home',
    }

    expect(callOf({ id: 'a', at: START })).toEqual({ id: 'a', at: START })
    expect(answerOf(answer)).toEqual(answer)
  })

  test('reads an answer or an open chat with no title and folder as empty ones', () => {
    expect(answerOf({ id: 'a', at: START, state: 'cold', usd: 0 })).toEqual({
      id: 'a',
      at: START,
      state: 'cold',
      usd: 0,
      title: '',
      dir: '',
    })
    expect(beatOf({ at: START })).toEqual({ at: START, title: '', dir: '' })
  })

  test('takes nothing from a value of another shape', () => {
    for (const stored of [
      undefined,
      null,
      'call',
      7,
      [],
      {},
      { id: 1, at: START },
      { id: 'a', at: '12:00' },
    ]) {
      expect(callOf(stored)).toBeUndefined()
      expect(answerOf(stored)).toBeUndefined()
    }
    expect(answerOf({ id: 'a', at: START })).toBeUndefined()
    expect(
      answerOf({ id: 'a', at: START, state: 'melted', usd: 0 }),
    ).toBeUndefined()
    expect(
      answerOf({ id: 'a', at: START, state: 'cold', usd: '0' }),
    ).toBeUndefined()
    expect(beatOf('open')).toBeUndefined()
    expect(beatOf({ at: '12:00' })).toBeUndefined()
  })

  test('takes a chat as open for 3 minutes after it last said so', () => {
    const open = { at: START, ...chat('taxes', 'home') }

    expect(beatOf(open)).toEqual(open)
    expect(isBeating(open, START + 179_999)).toBe(true)
    expect(isBeating(open, START + 180_000)).toBe(false)
    expect(isBeating(undefined, START)).toBe(false)
  })

  test('holds a call open for 30 seconds', () => {
    const call = { id: 'a', at: START }

    expect(isOpen(call, START + 29_999)).toBe(true)
    expect(isOpen(call, START + 30_000)).toBe(false)
  })
})
