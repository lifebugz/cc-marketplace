import type { ModelEffort, ThemeKey } from 'claude-code'

export type Family = 'fable' | 'opus' | 'sonnet' | 'haiku'

export interface ModelName {
  readonly family: Family | undefined
  readonly label: string
}

export interface EffortMeter {
  readonly filled: string
  readonly empty: string
  readonly word: string
}

const FAMILIES: readonly Family[] = ['fable', 'opus', 'sonnet', 'haiku']

const LEVELS: readonly ModelEffort[] = ['low', 'medium', 'high', 'xhigh', 'max']

const FAMILY_COLORS: Readonly<Record<Family, ThemeKey>> = {
  fable: 'claude',
  opus: 'merged',
  sonnet: 'permission',
  haiku: 'success',
}

const CLAUDE_ID =
  /^(?:[a-z]+\.)*claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(\[1m\])?$/

function isFamily(name: string): name is Family {
  return FAMILIES.some(family => family === name)
}

function capitalized(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1)
}

export function modelName(id: string): ModelName {
  const match = CLAUDE_ID.exec(id)
  const [, name, major, minor, oneMillion] = match ?? []
  if (name === undefined || major === undefined || !isFamily(name)) {
    return { family: undefined, label: id }
  }
  const version = minor === undefined ? major : `${major}.${minor}`
  const window = oneMillion === undefined ? '' : ' 1M'

  return { family: name, label: `${capitalized(name)} ${version}${window}` }
}

export function familyColor(family: Family | undefined): ThemeKey {
  return family === undefined ? 'text' : FAMILY_COLORS[family]
}

export function effortMeter(
  effort: ModelEffort | number | undefined,
): EffortMeter | undefined {
  if (effort === undefined) {
    return undefined
  }
  if (typeof effort === 'number') {
    return { filled: '', empty: '', word: String(effort) }
  }
  const cells = LEVELS.indexOf(effort) + 1

  return {
    filled: '▰'.repeat(cells),
    empty: '▱'.repeat(LEVELS.length - cells),
    word: effort,
  }
}

export const METER_CELLS = LEVELS.length

export const LONGEST_LEVEL = Math.max(...LEVELS.map(level => level.length))
