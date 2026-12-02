export type JsonRecord = Readonly<Record<string, unknown>>

export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isList(value: unknown): value is readonly unknown[] {
  return Array.isArray(value)
}

export function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`${what} is not JSON: ${text.slice(0, 200)}`)
  }
}

export function readRecord(value: unknown, path: string): JsonRecord {
  if (!isRecord(value)) {
    throw new Error(`${path} is not an object`)
  }
  return value
}

export function readList(value: unknown, path: string): readonly unknown[] {
  if (!isList(value)) {
    throw new Error(`${path} is not a list`)
  }
  return value
}

export function readText(value: unknown, path: string): string {
  if (typeof value !== 'string') {
    throw new Error(`${path} is not a string`)
  }
  return value
}

export function readNumber(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${path} is not a number`)
  }
  return value
}

export function readOptionalText(
  value: unknown,
  path: string,
): string | undefined {
  return value === undefined ? undefined : readText(value, path)
}

export function readOptionalNumber(
  value: unknown,
  path: string,
): number | undefined {
  return value === undefined ? undefined : readNumber(value, path)
}

export function readOptionalList(
  value: unknown,
  path: string,
): readonly unknown[] {
  return value === undefined ? [] : readList(value, path)
}
