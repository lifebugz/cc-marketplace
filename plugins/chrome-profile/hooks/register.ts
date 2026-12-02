import type {
  EngineInterface,
  FsEntry,
  Register,
  ToolCallResult,
} from 'claude-code'

import type { ProfileCommand } from './command'
import { USAGE, chooser, parseCommand, pickedIndex } from './command'
import type { Description, Listed, ParsedList } from './context'
import {
  browsersInError,
  joinedText,
  parseList,
  profileLine,
  relabelError,
  relabelSelected,
  rewriteList,
  toBrowser,
  withSelected,
} from './context'
import type { Entry } from './leveldb'
import { bytesFromBase64, newestValue, readLog, readTable } from './leveldb'
import type { Browser, Known, ProfileFacts, Sighting } from './profiles'
import {
  labelOf,
  machineOf,
  matchDevices,
  mergeProfile,
  newestVersion,
  otherEmails,
  parseAccounts,
  parseDeviceCache,
  parseLocalState,
  parseNames,
} from './profiles'

const CHROME_TOOL = /^mcp__claude-in-chrome__/
const LIST_TOOL = 'mcp__claude-in-chrome__list_connected_browsers'
const SELECT_TOOL = 'mcp__claude-in-chrome__select_browser'
const SWITCH_TOOL = 'mcp__claude-in-chrome__switch_browser'
const EXTENSION_ID = 'fcoeoabgfenejglbffodgkkbkcdhcgfn'
const CHROME_DATA = 'Library/Application Support/Google/Chrome'
const BROWSER = 'Google Chrome'
// $.fs.read refuses larger files; a LevelDB .log grows past it before it is compacted.
const READ_LIMIT = 4194304
const PROFILE_FOLDER = /^(Default|Profile \d+)$/
const LEVELDB_FILE = /\.(ldb|log)$/
const LINE_LIMIT_MS = 1000
const CHECK_LIMIT_MS = 5000
const TIMED_OUT = Symbol('timed out')
const UNCHECKED =
  'chrome-profile blocked this call: it could not check which browser the call goes to. Call list_connected_browsers, then try again.'

interface Resolved {
  readonly profiles: ReadonlyMap<string, ProfileFacts>
  readonly cached: ReadonlyMap<string, ProfileFacts>
  readonly computerName?: string
  readonly filesRead: boolean
}

/** One listed browser with everything known about it. */
interface Described {
  readonly listed: Listed
  readonly browser: Browser
  readonly known: Known
  readonly label: string
}

interface FolderRead {
  readonly device?: { readonly deviceId: string; readonly seq: bigint }
  readonly isReadable: boolean
}

type Checked =
  { readonly deny: string } | { readonly described: readonly Described[] }

let resolved: Resolved | undefined
const resolvedIds = new Set<string>()
// Desktop's auto mode refuses the mod's own list call, so the last list Claude itself got stands in.
let lastSeen: ParsedList | undefined

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function log($: EngineInterface, text: string): void {
  $.ui.log(`chrome-profile: ${text}`, { to: 'debug' })
}

function logError($: EngineInterface, what: string, error: unknown): void {
  log($, `${what}: ${messageOf(error)}`)
}

async function readJson($: EngineInterface, path: string): Promise<unknown> {
  let text: string
  try {
    text = await $.fs.read(path)
  } catch (error) {
    logError($, `could not read ${path}`, error)
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed
  } catch {
    // The parser's message can quote the file, and Preferences holds password data.
    log($, `${path} is not valid JSON`)
    return undefined
  }
}

async function listFolder(
  $: EngineInterface,
  path: string,
): Promise<readonly FsEntry[]> {
  try {
    return await $.fs.list(path)
  } catch (error) {
    logError($, `could not list ${path}`, error)
    return []
  }
}

async function exists($: EngineInterface, path: string): Promise<boolean> {
  try {
    return await $.fs.exists(path)
  } catch (error) {
    logError($, `could not check ${path}`, error)
    return false
  }
}

async function readEntries(
  $: EngineInterface,
  folder: string,
  file: string,
): Promise<readonly Entry[] | undefined> {
  try {
    const { base64 } = await $.fs.read(`${folder}/${file}`, { as: 'bytes' })
    const bytes = bytesFromBase64(base64)
    const read = file.endsWith('.ldb') ? readTable(bytes) : readLog(bytes)
    for (const problem of read.problems) {
      log($, `${folder}/${file}: ${problem}`)
    }
    return read.entries
  } catch (error) {
    logError($, `could not read ${folder}/${file}`, error)
    return undefined
  }
}

async function deviceIn(
  $: EngineInterface,
  folder: string,
): Promise<FolderRead> {
  const entries: Entry[] = []
  let isReadable = false
  for (const file of await listFolder($, folder)) {
    if (file.kind !== 'file' || !LEVELDB_FILE.test(file.name)) {
      continue
    }
    if (file.size > READ_LIMIT) {
      log($, `skipped ${folder}/${file.name}: ${String(file.size)} bytes`)
      continue
    }
    const read = await readEntries($, folder, file.name)
    if (read !== undefined) {
      isReadable = true
      entries.push(...read)
    }
  }
  const found = newestValue(entries, 'bridgeDeviceId')
  if (found === undefined) {
    return { isReadable }
  }
  try {
    const deviceId: unknown = JSON.parse(found.value)
    return typeof deviceId === 'string'
      ? { device: { deviceId, seq: found.seq }, isReadable }
      : { isReadable }
  } catch {
    log($, `${folder}: bridgeDeviceId is not JSON`)
    return { isReadable }
  }
}

async function profileFolders(
  $: EngineInterface,
  root: string,
  fromLocalState: Iterable<string>,
): Promise<readonly string[]> {
  const folders = new Set(fromLocalState)
  for (const entry of await listFolder($, root)) {
    if (entry.kind === 'dir' && PROFILE_FOLDER.test(entry.name)) {
      folders.add(entry.name)
    }
  }
  return [...folders]
}

async function storeGet($: EngineInterface, key: string): Promise<unknown> {
  try {
    const value: unknown = await $.store.get(key)
    return value
  } catch (error) {
    logError($, `could not read ${key} from the store`, error)
    return undefined
  }
}

async function storeSet(
  $: EngineInterface,
  key: string,
  value: unknown,
): Promise<void> {
  try {
    await $.store.set(key, value)
  } catch (error) {
    logError($, `could not save ${key} in the store`, error)
  }
}

async function readComputerName(
  $: EngineInterface,
): Promise<string | undefined> {
  try {
    const run = await $.process.run(['scutil', '--get', 'ComputerName'], {
      timeoutMs: 2000,
    })
    const name = run.stdout.trim()
    if (run.exitCode === 0 && name !== '') {
      await storeSet($, 'computer', name)
      return name
    }
    log($, `scutil exited ${String(run.exitCode)}`)
  } catch (error) {
    logError($, 'could not run scutil', error)
  }
  const saved = await storeGet($, 'computer')
  return typeof saved === 'string' && saved !== '' ? saved : undefined
}

async function saveDevices(
  $: EngineInterface,
  profiles: ReadonlyMap<string, ProfileFacts>,
  cached: ReadonlyMap<string, ProfileFacts>,
): Promise<void> {
  if (profiles.size === 0) {
    return
  }
  const seenAt = new Date().toISOString()
  const devices = new Map<string, unknown>(cached)
  for (const [deviceId, profile] of profiles) {
    devices.set(deviceId, { ...profile, seenAt })
  }
  await storeSet($, 'devices', Object.fromEntries(devices))
}

async function resolveProfiles($: EngineInterface): Promise<Resolved> {
  const started = Date.now()
  const computerName = await readComputerName($)
  const named = computerName === undefined ? {} : { computerName }
  const cached = parseDeviceCache(await storeGet($, 'devices'))
  const home = await $.env.get('HOME')
  if (home === undefined) {
    log($, 'HOME is not set, so no profile was read')
    return { profiles: new Map(), cached, filesRead: false, ...named }
  }
  const root = `${home}/${CHROME_DATA}`
  const local = parseLocalState(await readJson($, `${root}/Local State`))
  const sightings: Sighting[] = []
  let filesRead = false
  for (const dir of await profileFolders($, root, local.keys())) {
    const folder = `${root}/${dir}/Local Extension Settings/${EXTENSION_ID}`
    if (!(await exists($, folder))) {
      continue
    }
    const { device, isReadable } = await deviceIn($, folder)
    filesRead ||= isReadable
    if (device !== undefined) {
      sightings.push({ ...device, profileDir: dir })
    }
  }
  const profiles = new Map<string, ProfileFacts>()
  for (const [deviceId, dir] of matchDevices(sightings)) {
    const accounts = parseAccounts(
      await readJson($, `${root}/${dir}/Preferences`),
    )
    const versions = await listFolder(
      $,
      `${root}/${dir}/Extensions/${EXTENSION_ID}`,
    )
    const extensionVersion = newestVersion(
      versions.filter(entry => entry.kind === 'dir').map(entry => entry.name),
    )
    profiles.set(deviceId, {
      browser: BROWSER,
      userDataDir: root,
      profileDir: dir,
      ...local.get(dir),
      ...(accounts.length === 0 ? {} : { accounts }),
      ...(extensionVersion === undefined ? {} : { extensionVersion }),
    })
  }
  log(
    $,
    `resolved ${String(profiles.size)} of ${String(sightings.length)} device(s) in ${String(Date.now() - started)} ms`,
  )
  await saveDevices($, profiles, cached)
  return { profiles, cached, filesRead, ...named }
}

async function describeAll(
  $: EngineInterface,
  browsers: readonly Listed[],
): Promise<readonly Described[]> {
  const ids = browsers.map(listed => listed.deviceId)
  let current = resolved
  if (current === undefined || ids.some(id => !resolvedIds.has(id))) {
    current = await resolveProfiles($)
    resolved = current
    for (const id of ids) {
      resolvedIds.add(id)
    }
  }
  const names = parseNames(await storeGet($, 'names'))
  return browsers.map((listed, index) => {
    const browser = toBrowser(listed, index + 1)
    const profile = mergeProfile(
      current.profiles.get(listed.deviceId),
      current.cached.get(listed.deviceId),
    )
    const given = names.get(listed.deviceId)
    const known: Known = {
      filesRead: current.filesRead,
      ...(profile === undefined ? {} : { profile }),
      ...(given === undefined ? {} : { names: given }),
      ...(current.computerName === undefined
        ? {}
        : { computerName: current.computerName }),
    }
    return { listed, browser, known, label: labelOf(browser, known) }
  })
}

function descriptionsOf(
  described: readonly Described[],
): ReadonlyMap<string, Description> {
  return new Map(
    described.map(({ listed, browser, known, label }) => {
      const { extensionVersion, ...profileFields } = known.profile ?? {}
      return [
        listed.deviceId,
        {
          label,
          extra: {
            ...(known.profile === undefined ? {} : { profile: profileFields }),
            machine: machineOf(browser, known),
            ...(extensionVersion === undefined ? {} : { extensionVersion }),
          },
        },
      ]
    }),
  )
}

async function relabelledError(
  $: EngineInterface,
  result: Readonly<Extract<ToolCallResult, { readonly isError: true }>>,
): Promise<ToolCallResult> {
  const error = typeof result.result === 'string' ? result.result : result.text
  const browsers = error === undefined ? [] : browsersInError(error)
  if (error === undefined || browsers.length === 0) {
    return result
  }
  const text = relabelError(
    error,
    descriptionsOf(await describeAll($, browsers)),
  )
  return { ...result, result: text, text }
}

async function listBrowsers(
  $: EngineInterface,
): Promise<ParsedList | undefined> {
  try {
    const result = await $.mcp.call(
      'claude-in-chrome',
      'list_connected_browsers',
    )
    const parsed = result.isError ? undefined : parseList(result.content)
    if (parsed !== undefined) {
      lastSeen = parsed
      return parsed
    }
  } catch (error) {
    logError($, 'could not list the browsers', error)
  }
  if (lastSeen !== undefined) {
    log($, 'using the last list Claude got instead')
  }
  return lastSeen
}

async function listDescribed(
  $: EngineInterface,
): Promise<readonly Described[] | undefined> {
  const parsed = await listBrowsers($)
  return parsed === undefined ? undefined : describeAll($, parsed.browsers)
}

/** True for the one call that marks the browser as used in this session. */
async function markUsed($: EngineInterface): Promise<boolean> {
  try {
    const held = await $.state.get({
      plugin: 'chrome-profile',
      key: 'browserUsed',
    })
    if (held.value === true) {
      return false
    }
    const written = await $.state.set(
      { plugin: 'chrome-profile', key: 'browserUsed' },
      true,
      { ifVersion: held.version },
    )
    return written.isSet
  } catch (error) {
    logError($, 'could not mark the browser as used', error)
    return false
  }
}

function lineOf(
  described: readonly Described[] | undefined,
): string | undefined {
  return described === undefined
    ? undefined
    : profileLine(
        described.map(item => ({
          label: item.label,
          isInUse: item.browser.inUse === true,
          also: otherEmails(item.known.profile),
        })),
      )
}

async function isBrowserUsed($: EngineInterface): Promise<boolean> {
  try {
    const held = await $.state.get({
      plugin: 'chrome-profile',
      key: 'browserUsed',
    })
    return held.value === true
  } catch (error) {
    logError($, 'could not read whether the browser was used', error)
    return false
  }
}

async function describedWithin(
  $: EngineInterface,
  limitMs: number,
): Promise<readonly Described[] | undefined> {
  const described = listDescribed($).catch((error: unknown) => {
    logError($, 'could not describe the browsers', error)
    return undefined
  })
  const stop = new AbortController()
  const late = $.clock.sleep(limitMs, { signal: stop.signal }).then(
    (): typeof TIMED_OUT => TIMED_OUT,
    async () => described,
  )
  const first = await Promise.race([described, late])
  stop.abort()
  if (first === TIMED_OUT) {
    log($, `listing the browsers took ${String(limitMs)} ms or more`)
    return undefined
  }
  return first
}

function isAllowed(item: Described): boolean {
  return machineOf(item.browser, item.known).isThisComputer
}

function verdict(described: readonly Described[], target: Described): Checked {
  if (isAllowed(target)) {
    return { described }
  }
  const allowed = described
    .filter(isAllowed)
    .map(item => `"${item.label}" (deviceId ${item.listed.deviceId})`)
  const instead =
    allowed.length === 0
      ? 'No connected browser is known to run on this computer.'
      : `Use select_browser with a browser on this computer: ${allowed.join(', ')}.`
  return {
    deny: `chrome-profile blocked this call: "${target.label}" is not known to run on this computer, and only browsers on this computer may be used. ${instead}`,
  }
}

async function checkSelect(
  $: EngineInterface,
  deviceId: unknown,
): Promise<Checked> {
  const described = await describedWithin($, CHECK_LIMIT_MS)
  const target = described?.find(item => item.listed.deviceId === deviceId)
  return described === undefined || target === undefined
    ? { deny: UNCHECKED }
    : verdict(described, target)
}

async function checkInUse($: EngineInterface): Promise<Checked> {
  const described = await describedWithin($, CHECK_LIMIT_MS)
  if (described === undefined) {
    return { deny: UNCHECKED }
  }
  const inUse = described.find(item => item.browser.inUse === true)
  return inUse === undefined ? { described } : verdict(described, inUse)
}

async function choose(
  $: EngineInterface,
  question: string,
  labels: readonly string[],
): Promise<number | undefined> {
  if (labels.length === 1) {
    return 0
  }
  const asked = chooser(question, labels)
  try {
    const answer = await $.ui.ask(asked.question, {
      options: asked.options,
      header: 'Chrome',
    })
    return pickedIndex(answer, labels)
  } catch (error) {
    logError($, 'the question got no answer', error)
    return undefined
  }
}

async function nameBrowser(
  $: EngineInterface,
  command: Exclude<ProfileCommand, { readonly kind: 'usage' }>,
): Promise<string> {
  const parsed = await listBrowsers($)
  if (parsed === undefined || parsed.browsers.length === 0) {
    return 'No browsers are connected.'
  }
  const described = await describeAll($, parsed.browsers)
  const isProfile = command.kind === 'name'
  const candidates = described.filter(item =>
    isProfile
      ? item.known.profile === undefined
      : !machineOf(item.browser, item.known).isThisComputer,
  )
  if (candidates.length === 0) {
    return isProfile
      ? 'Every connected browser’s profile is already known.'
      : 'No connected browser runs on another computer.'
  }
  const newName = isProfile ? command.label : command.name
  const picked =
    candidates[
      (await choose(
        $,
        isProfile
          ? `Which browser is "${newName}"?`
          : `Which browser runs on "${newName}"?`,
        candidates.map(item => item.label),
      )) ?? -1
    ]
  if (picked === undefined) {
    return 'Nothing was named.'
  }
  const names = new Map(parseNames(await storeGet($, 'names')))
  const id = picked.listed.deviceId
  const given = {
    ...names.get(id),
    ...(isProfile ? { profile: newName } : { machine: newName }),
  }
  names.set(id, given)
  await storeSet($, 'names', Object.fromEntries(names))
  return `${picked.label} is now ${labelOf(picked.browser, { ...picked.known, names: given })}.`
}

async function runCommand($: EngineInterface, args: string): Promise<string> {
  const command = parseCommand(args)
  return command.kind === 'usage' ? USAGE : nameBrowser($, command)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    try {
      await $.command.register({
        name: 'chrome-profile',
        description:
          'Name a Claude in Chrome browser whose profile or computer is unknown',
        argumentHint: '[name <label> | machine <name>]',
        immediate: true,
      })
    } catch (error) {
      logError($, '/chrome-profile was not registered', error)
    }
    return next(e)
  })

  // Not before the first browser call: the first list opens the bridge connection, which takes up to 1.7 s.
  on('prompt.submit', async ($, e, next) => {
    if (!(await isBrowserUsed($))) {
      return next(e)
    }
    const line = lineOf(await describedWithin($, LINE_LIMIT_MS))
    return next(
      line === undefined ? e : { ...e, context: [...(e.context ?? []), line] },
    )
  }).catch(async (_$, e, next) => next(e))

  on('command.run', { command: 'chrome-profile' }, async ($, e) => ({
    text: await runCommand($, e.args),
  }))

  on('tool.call', { tool: SELECT_TOOL }, async ($, e, next) => {
    const deviceId = e['deviceId']
    const checked = await checkSelect($, deviceId)
    if ('deny' in checked) {
      return { deny: checked.deny }
    }
    const result = await next(e)
    if (result.deny !== undefined || result.isError === true) {
      return result
    }
    if (lastSeen !== undefined && typeof deviceId === 'string') {
      lastSeen = withSelected(lastSeen, deviceId)
    }
    if (next.origin.plugin !== 'engine') {
      return result
    }
    const isFirst = await markUsed($)
    const described =
      lastSeen === undefined
        ? checked.described
        : await describeAll($, lastSeen.browsers)
    const picked = described.find(item => item.listed.deviceId === deviceId)
    const blocks =
      picked === undefined
        ? undefined
        : relabelSelected(result.result, picked.label)
    const relabelled =
      blocks === undefined
        ? result
        : { ...result, result: blocks, text: joinedText(blocks) }
    const line = isFirst ? lineOf(described) : undefined
    return line === undefined
      ? relabelled
      : { ...relabelled, context: [...(result.context ?? []), line] }
  }).catch(async (_$, e, next) => (next.called ? next(e) : { deny: UNCHECKED }))

  on('tool.call', { tool: CHROME_TOOL }, async ($, e, next) => {
    if (e.tool === LIST_TOOL || e.tool === SELECT_TOOL) {
      return next(e)
    }
    const checked = e.tool === SWITCH_TOOL ? undefined : await checkInUse($)
    if (checked !== undefined && 'deny' in checked) {
      return { deny: checked.deny }
    }
    const result = await next(e)
    if (
      e.tool === SWITCH_TOOL &&
      result.deny === undefined &&
      result.isError !== true
    ) {
      lastSeen = undefined
    }
    if (next.origin.plugin !== 'engine') {
      return result
    }
    if (result.isError === true) {
      return relabelledError($, result)
    }
    if (result.deny !== undefined || !(await markUsed($))) {
      return result
    }
    const line = lineOf(
      checked === undefined ? await listDescribed($) : checked.described,
    )
    return line === undefined
      ? result
      : { ...result, context: [...(result.context ?? []), line] }
  }).catch(async (_$, e, next) => (next.called ? next(e) : { deny: UNCHECKED }))

  on('tool.call', { tool: LIST_TOOL }, async ($, e, next) => {
    if (next.origin.plugin !== 'engine') {
      return next(e)
    }
    const result = await next(e)
    if (result.deny !== undefined || result.isError === true) {
      return result
    }
    await markUsed($)
    const parsed = parseList(result.result)
    if (parsed === undefined) {
      return result
    }
    lastSeen = parsed
    const blocks = rewriteList(
      parsed,
      descriptionsOf(await describeAll($, parsed.browsers)),
    )
    return { ...result, result: blocks, text: joinedText(blocks) }
  }).catch(async (_$, e, next) => next(e))
}
