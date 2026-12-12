import {CoreError} from './errors.ts'
import {isFiniteNumber, isRecord, isString, isStringArray} from './guards.ts'
import {addressKey, combineBookmarks, isSiteIcon, type Bookmark} from './bookmarks.ts'
import {mergeVisits, pruneHistory, type HistoryItem, type Visit} from './history.ts'
import {
  normalizeRules,
  ruleCoversUrl,
  ruleKey,
  rulesCovering,
  setRulesPaused,
  setRulesPausedFor,
  type MatchMode,
  type Rule
} from './rules.ts'
import {
  keywordsCovering,
  normalizeKeywords,
  normalizeTitleText,
  codePointLength,
  KEYWORD_MIN_LENGTH,
  setKeywordsPaused,
  type KeywordRule
} from './keywords.ts'
import {isTrayKey, type TrayKey} from './crypto/tray.ts'
import {hostOf, isNormalizedHost, normalizeHost} from './url.ts'

export interface VaultSettings {
  /**
   * The user ticked "don't show again" on the notice shown before a save
   * protects something new (that wipes its existing history). Absent means
   * the notice is shown. Added without a payload version bump: it is optional,
   * and builds that don't know it simply drop it (the notice comes back).
   */
  skipSaveNotice?: boolean
  /**
   * The user ticked "don't show again" on the reminder shown after a save
   * (check the address bar yourself). Absent means it is shown. Optional,
   * like `skipSaveNotice`, so no payload version bump.
   */
  skipSaveCheck?: boolean
  /**
   * The user ticked "don't show again" on the explanation shown before the
   * vault list's header toggle turns enhanced mode on. Absent means it is
   * shown. Optional, like `skipSaveNotice`, so no payload version bump.
   */
  skipCoverNotice?: boolean
}

/**
 * Decrypted vault payload. `version` is the payload schema version:
 * 1 — initial; 2 — entries gain `extraHosts`; 3 — entries lose `note` and
 * `tags`; 4 — entries gain an optional `icon`; 5 — entries are split into
 * `rules` (what is protected) and `bookmarks` (what is saved), and the vault
 * gains its own `history` and the tray key; 6 — the vault gains `keywords`
 * (title keyword rules). Optional fields whose loss on an
 * older build only costs a preference (`skipSaveNotice`, `skipSaveCheck`,
 * `skipCoverNotice`) were added without a bump (see
 * packages/core/.claude/rules/storage/versioning.md), and so was an entry's
 * optional `paused` in v4. Settings once had an `openMode`; it was removed
 * without a bump too, and `migrateVaultData` drops it from older payloads.
 */
export interface VaultData {
  version: 6
  rules: Rule[]
  /** Title keyword rules (see `keywords.ts`), normalized by `normalizeKeywords`. */
  keywords: KeywordRule[]
  bookmarks: Bookmark[]
  /** Newest first, pruned to `HISTORY_MAX_AGE_MS` / `HISTORY_MAX_ITEMS`. */
  history: HistoryItem[]
  settings: VaultSettings
  /**
   * The private half of the tray key pair (see `crypto/tray.ts`). Absent in a
   * payload migrated from v4 or older until the popup generates one on
   * unlock; a malformed one is dropped the same way.
   */
  trayKey?: TrayKey
  /**
   * The ids (`trayItemId`) of the tray records the last unlock merged. The
   * popup then asks the background to drop them; while that hasn't landed
   * they are still in the tray, and this keeps the next unlock from merging
   * them again (which would bring back history deleted since). Absent once
   * the tray no longer holds any.
   */
  trayMerged?: string[]
}

export const VAULT_DATA_VERSION = 6

export function emptyVaultData(): VaultData {
  return {version: VAULT_DATA_VERSION, rules: [], keywords: [], bookmarks: [], history: [], settings: {}}
}

export function updateSettings(data: VaultData, patch: Partial<VaultSettings>): VaultData {
  return {...data, settings: {...data.settings, ...patch}}
}

// --- rules ---------------------------------------------------------------

export function addRule(data: VaultData, rule: Rule): VaultData {
  return {...data, rules: normalizeRules([rule, ...data.rules])}
}

/**
 * What deleting rule `key` takes with it: the bookmarks and history items it
 * covers that no other rule does (they would be left protected by nothing).
 * A keyword rule matching a history item's title keeps it; bookmarks only
 * count URL rules.
 */
export function removeRuleImpact(data: VaultData, key: string): {bookmarks: Bookmark[]; history: HistoryItem[]} {
  const rule = data.rules.find((r) => ruleKey(r) === key)
  if (!rule) return {bookmarks: [], history: []}
  const rest = data.rules.filter((r) => r !== rule)
  const orphaned = (url: string) => ruleCoversUrl(rule, url) && !rest.some((r) => ruleCoversUrl(r, url))
  return {
    bookmarks: data.bookmarks.filter((b) => orphaned(b.url)),
    history: data.history.filter((h) => orphaned(h.url) && keywordsCovering(data.keywords, h.title).length === 0)
  }
}

/** Deletes rule `key` together with what `removeRuleImpact` lists. */
export function removeRule(data: VaultData, key: string): VaultData {
  const impact = removeRuleImpact(data, key)
  const bookmarks = new Set(impact.bookmarks)
  const history = new Set(impact.history)
  return {
    ...data,
    rules: data.rules.filter((r) => ruleKey(r) !== key),
    bookmarks: data.bookmarks.filter((b) => !bookmarks.has(b)),
    history: data.history.filter((h) => !history.has(h))
  }
}

export function setRulePaused(data: VaultData, key: string, paused: boolean): VaultData {
  return {...data, rules: setRulesPaused(data.rules, new Set([key]), paused)}
}

/** Pauses or resumes every rule covering `url` (the pause button on a bookmark). */
export function setPausedFor(data: VaultData, url: string, paused: boolean): VaultData {
  return {...data, rules: setRulesPausedFor(data.rules, url, paused)}
}

// --- keyword rules -------------------------------------------------------

export function addKeyword(data: VaultData, rule: KeywordRule): VaultData {
  return {...data, keywords: normalizeKeywords([rule, ...data.keywords])}
}

/**
 * What deleting keyword rule `keyword` takes with it: the history items whose
 * title it matches that no other rule (URL or keyword) covers.
 */
export function removeKeywordImpact(data: VaultData, keyword: string): {history: HistoryItem[]} {
  const rule = data.keywords.find((k) => k.keyword === keyword)
  if (!rule) return {history: []}
  const rest = data.keywords.filter((k) => k !== rule)
  return {
    history: data.history.filter(
      (h) =>
        keywordsCovering([rule], h.title).length > 0 &&
        keywordsCovering(rest, h.title).length === 0 &&
        rulesCovering(data.rules, h.url).length === 0
    )
  }
}

/** Deletes keyword rule `keyword` together with what `removeKeywordImpact` lists. */
export function removeKeyword(data: VaultData, keyword: string): VaultData {
  const history = new Set(removeKeywordImpact(data, keyword).history)
  return {
    ...data,
    keywords: data.keywords.filter((k) => k.keyword !== keyword),
    history: data.history.filter((h) => !history.has(h))
  }
}

export function setKeywordPaused(data: VaultData, keyword: string, paused: boolean): VaultData {
  return {...data, keywords: setKeywordsPaused(data.keywords, keyword, paused)}
}

/** Is a visit to `url` titled `title` covered by any rule (paused or not), URL or keyword? */
export function visitCovered(data: VaultData, url: string, title: string): boolean {
  return rulesCovering(data.rules, url).length > 0 || keywordsCovering(data.keywords, title).length > 0
}

/** Is `url` protected by an active rule? */
export function isProtected(data: VaultData, url: string): boolean {
  return rulesCovering(data.rules, url).some((r) => !r.paused)
}

// --- bookmarks -----------------------------------------------------------

export function addBookmark(data: VaultData, bookmark: Bookmark): VaultData {
  return {...data, bookmarks: [bookmark, ...data.bookmarks]}
}

export function replaceBookmark(data: VaultData, bookmark: Bookmark): VaultData {
  return {...data, bookmarks: data.bookmarks.map((b) => (b.id === bookmark.id ? bookmark : b))}
}

export function removeBookmark(data: VaultData, id: string): VaultData {
  return {...data, bookmarks: data.bookmarks.filter((b) => b.id !== id)}
}

export function recordOpen(data: VaultData, id: string, now: number): VaultData {
  return {
    ...data,
    bookmarks: data.bookmarks.map((b) => (b.id === id ? {...b, lastOpenedAt: now, openCount: b.openCount + 1} : b))
  }
}

/** Gives bookmarks (by id) an icon; ids not in the vault and invalid icons are ignored. */
export function setBookmarkIcons(data: VaultData, icons: ReadonlyMap<string, string>): VaultData {
  return {
    ...data,
    bookmarks: data.bookmarks.map((b) => {
      const icon = icons.get(b.id)
      return isSiteIcon(icon) ? {...b, icon} : b
    })
  }
}

// --- history -------------------------------------------------------------

/** Merges visits into the history and prunes it (see `mergeVisits`, `pruneHistory`). */
export function addVisits(data: VaultData, visits: readonly Visit[], now: number): VaultData {
  return {...data, history: pruneHistory(mergeVisits(data.history, visits), now)}
}

/** An opened tray record (see `crypto/tray.ts`) and its `trayItemId`. */
export interface TrayVisit {
  id: string
  visit: Visit
}

/**
 * Merges the records opened from the tray into the history (see `addVisits`)
 * and remembers their ids in `trayMerged`, leaving out the ones an earlier
 * unlock already merged and the ones no rule (URL or title keyword) covers any more (a record
 * sealed after the last unlock read the tray, for a rule deleted since).
 * `records` is every record in the tray that opened. Null when nothing
 * changes.
 */
export function mergeTrayRecords(data: VaultData, records: readonly TrayVisit[], now: number): VaultData | null {
  const merged = new Set(data.trayMerged ?? [])
  const fresh = records.filter((r) => !merged.has(r.id) && visitCovered(data, r.visit.url, r.visit.title))
  if (fresh.length > 0) {
    return {...addVisits(data, fresh.map((r) => r.visit), now), trayMerged: records.map((r) => r.id)}
  }
  if (records.length === 0 && data.trayMerged !== undefined) {
    const next = {...data}
    delete next.trayMerged
    return next
  }
  return null
}

export function removeHistoryItem(data: VaultData, url: string): VaultData {
  const key = addressKey(url)
  return {...data, history: data.history.filter((h) => addressKey(h.url) !== key)}
}

export function clearHistory(data: VaultData): VaultData {
  return {...data, history: []}
}

// --- validation and migration --------------------------------------------

const MATCH_MODES: readonly string[] = ['site', 'exact']

/** A v1–v4 entry, which was a bookmark and a rule at once. */
interface LegacyEntry {
  id: string
  url: string
  title: string
  matchMode: MatchMode
  extraHosts: string[]
  createdAt: number
  lastOpenedAt?: number
  openCount: number
  icon?: string
  paused?: true
}

/** Fields every legacy payload version's entries have, checked without `note` / `tags` / `extraHosts`. */
function hasCommonEntryFields(value: Record<string, unknown>): boolean {
  return (
    isString(value.id) &&
    isString(value.url) &&
    isString(value.title) &&
    isString(value.matchMode) &&
    MATCH_MODES.includes(value.matchMode) &&
    isFiniteNumber(value.createdAt) &&
    (value.lastOpenedAt === undefined || isFiniteNumber(value.lastOpenedAt)) &&
    isFiniteNumber(value.openCount)
  )
}

type CommonEntry = Omit<LegacyEntry, 'extraHosts' | 'icon' | 'paused'>

/** A v1 entry: v3 fields minus `extraHosts`, plus an optional `note` and `tags`. */
function isVaultEntryV1(value: unknown): value is CommonEntry & {note?: string; tags: string[]} {
  return (
    isRecord(value) &&
    hasCommonEntryFields(value) &&
    (value.note === undefined || isString(value.note)) &&
    isStringArray(value.tags)
  )
}

/** A v2 entry: a v1 entry with `extraHosts`. */
function isVaultEntryV2(value: unknown): value is CommonEntry & {extraHosts: string[]} {
  return isVaultEntryV1(value) && isStringArray((value as Record<string, unknown>).extraHosts)
}

/** A v3 entry: v4 fields minus `icon`. */
function isVaultEntryV3(value: unknown): value is CommonEntry & {extraHosts: string[]} {
  return isRecord(value) && hasCommonEntryFields(value) && isStringArray(value.extraHosts)
}

/** A v4 entry. An `icon` that isn't an acceptable `data:` URL doesn't fail the entry; it is dropped. */
function isVaultEntryV4(value: unknown): value is CommonEntry & {extraHosts: string[]; icon?: unknown; paused?: unknown} {
  if (!isVaultEntryV3(value)) return false
  const {icon} = value as {icon?: unknown}
  return icon === undefined || isString(icon)
}

/** Copies only the legacy fields still used, so removed ones (`note`, `tags`) don't linger. */
function pickEntry(e: CommonEntry, extraHosts: string[], icon?: unknown, paused?: unknown): LegacyEntry {
  const entry: LegacyEntry = {
    id: e.id,
    url: e.url,
    title: e.title,
    matchMode: e.matchMode,
    extraHosts,
    createdAt: e.createdAt,
    openCount: e.openCount
  }
  if (e.lastOpenedAt !== undefined) entry.lastOpenedAt = e.lastOpenedAt
  if (isSiteIcon(icon)) entry.icon = icon
  // Anything but `true` reads as active: a malformed value must not stop protection.
  if (paused === true) entry.paused = true
  return entry
}

function legacyEntries(raw: Record<string, unknown>): LegacyEntry[] {
  const entries = raw.entries
  switch (raw.version) {
    case 1:
      // v1 → v2: entries gain `extraHosts`; v2 → v3: `note` and `tags` are dropped.
      if (!Array.isArray(entries) || !entries.every(isVaultEntryV1)) throw new CoreError('invalid-data', 'bad entries')
      return entries.map((e) => pickEntry(e, []))
    case 2:
      // v2 → v3: `note` and `tags` are dropped.
      if (!Array.isArray(entries) || !entries.every(isVaultEntryV2)) throw new CoreError('invalid-data', 'bad entries')
      return entries.map((e) => pickEntry(e, [...e.extraHosts]))
    case 3:
      // v3 → v4: entries gain an optional `icon` (none yet).
      if (!Array.isArray(entries) || !entries.every(isVaultEntryV3)) throw new CoreError('invalid-data', 'bad entries')
      return entries.map((e) => pickEntry(e, [...e.extraHosts]))
    case 4:
      if (!Array.isArray(entries) || !entries.every(isVaultEntryV4)) throw new CoreError('invalid-data', 'bad entries')
      return entries.map((e) => pickEntry(e, [...e.extraHosts], e.icon, e.paused))
    default:
      throw new CoreError('unsupported-version', `payload version ${String(raw.version)}`)
  }
}

/**
 * v4 → v5: each entry becomes a bookmark and a rule (its site, or its exact
 * URL), and each of its extra hosts a site rule of its own; every rule keeps
 * the entry's pause. Then duplicates merge: bookmarks of the same address
 * (a site entry and an exact entry could share one) and rules with the same
 * scope (paused only if every copy was), and rules another one makes
 * redundant are dropped (`normalizeRules`). Nothing protected before stops
 * being protected.
 */
function splitEntries(entries: readonly LegacyEntry[]): {rules: Rule[]; bookmarks: Bookmark[]} {
  const rules: Rule[] = []
  const bookmarks = new Map<string, Bookmark>()
  for (const e of entries) {
    const bookmark: Bookmark = {id: e.id, url: e.url, title: e.title, createdAt: e.createdAt, openCount: e.openCount}
    if (e.lastOpenedAt !== undefined) bookmark.lastOpenedAt = e.lastOpenedAt
    if (e.icon !== undefined) bookmark.icon = e.icon
    const key = addressKey(e.url)
    const seen = bookmarks.get(key)
    bookmarks.set(key, seen ? combineBookmarks(seen, bookmark) : bookmark)
    const paused = e.paused ? ({paused: true} as const) : {}
    const host = hostOf(e.url)
    // No host (not http(s)): nothing could ever match it, and `parseRule` would reject the rule.
    if (host) rules.push(e.matchMode === 'exact' ? {mode: 'exact', url: e.url, createdAt: e.createdAt, ...paused} : {mode: 'site', host, createdAt: e.createdAt, ...paused})
    for (const extra of e.extraHosts) {
      // Stored normalized: normalizing again would drop another leading `www.` (see `parseRule`).
      const h = isNormalizedHost(extra) ? extra : normalizeHost(extra)
      if (h) rules.push({mode: 'site', host: h, createdAt: e.createdAt, ...paused})
    }
  }
  return {rules: normalizeRules(rules), bookmarks: [...bookmarks.values()]}
}

function pausedFlag(value: Record<string, unknown>): {paused?: true} {
  // Anything but `true` reads as active: a malformed value must not stop protection.
  return value.paused === true ? {paused: true} : {}
}

function parseRule(value: unknown): Rule {
  if (!isRecord(value) || !isFiniteNumber(value.createdAt)) throw new CoreError('invalid-data', 'bad rule')
  if (value.mode === 'site' && isString(value.host)) {
    // Kept as stored when already normalized: normalizing again would drop another
    // leading `www.` (`www.www.example.com` is stored as `www.example.com`) and widen the rule.
    const host = isNormalizedHost(value.host) ? value.host : normalizeHost(value.host)
    if (host) return {mode: 'site', host, createdAt: value.createdAt, ...pausedFlag(value)}
  }
  if (value.mode === 'exact' && isString(value.url) && hostOf(value.url)) {
    return {mode: 'exact', url: value.url, createdAt: value.createdAt, ...pausedFlag(value)}
  }
  throw new CoreError('invalid-data', 'bad rule')
}

function parseKeyword(value: unknown): KeywordRule {
  if (!isRecord(value) || !isString(value.keyword) || !isFiniteNumber(value.createdAt)) {
    throw new CoreError('invalid-data', 'bad keyword')
  }
  // Normalized again (a no-op for what this build wrote); one too short can't be told apart from damage.
  const keyword = normalizeTitleText(value.keyword).trim()
  if (codePointLength(keyword) < KEYWORD_MIN_LENGTH) throw new CoreError('invalid-data', 'bad keyword')
  return {keyword, createdAt: value.createdAt, ...pausedFlag(value)}
}

function parseBookmark(value: unknown): Bookmark {
  if (
    !isRecord(value) ||
    !isString(value.id) ||
    !isString(value.url) ||
    !isString(value.title) ||
    !isFiniteNumber(value.createdAt) ||
    !isFiniteNumber(value.openCount) ||
    (value.lastOpenedAt !== undefined && !isFiniteNumber(value.lastOpenedAt)) ||
    (value.icon !== undefined && !isString(value.icon))
  ) {
    throw new CoreError('invalid-data', 'bad bookmark')
  }
  const bookmark: Bookmark = {id: value.id, url: value.url, title: value.title, createdAt: value.createdAt, openCount: value.openCount}
  if (value.lastOpenedAt !== undefined) bookmark.lastOpenedAt = value.lastOpenedAt
  // A bad icon is dropped instead of failing the vault.
  if (isSiteIcon(value.icon)) bookmark.icon = value.icon
  return bookmark
}

function parseHistoryItem(value: unknown): HistoryItem {
  if (
    !isRecord(value) ||
    !isString(value.url) ||
    !isString(value.title) ||
    !isFiniteNumber(value.lastVisitedAt) ||
    !isFiniteNumber(value.visitCount)
  ) {
    throw new CoreError('invalid-data', 'bad history item')
  }
  return {url: value.url, title: value.title, lastVisitedAt: value.lastVisitedAt, visitCount: value.visitCount}
}

function parseList<T>(value: unknown, parse: (item: unknown) => T): T[] {
  if (!Array.isArray(value)) throw new CoreError('invalid-data', 'not a list')
  return value.map(parse)
}

/**
 * Validates a decrypted payload and upgrades older payload versions.
 * Unknown settings fall back to defaults instead of failing, so a payload
 * written by a newer build with extra settings still opens.
 */
export function migrateVaultData(raw: unknown): VaultData {
  if (!isRecord(raw)) throw new CoreError('invalid-data', 'payload is not an object')
  let data: VaultData
  if (raw.version === VAULT_DATA_VERSION || raw.version === 5) {
    // v5 → v6: the vault gains `keywords` (none yet).
    data = {
      version: VAULT_DATA_VERSION,
      rules: normalizeRules(parseList(raw.rules, parseRule)),
      keywords: raw.version === 5 ? [] : normalizeKeywords(parseList(raw.keywords, parseKeyword)),
      bookmarks: parseList(raw.bookmarks, parseBookmark),
      history: parseList(raw.history, parseHistoryItem),
      settings: {}
    }
    if (isTrayKey(raw.trayKey)) data.trayKey = {x: raw.trayKey.x, y: raw.trayKey.y, d: raw.trayKey.d}
    // Malformed: dropped. At worst the next unlock merges a record twice.
    if (isStringArray(raw.trayMerged)) data.trayMerged = [...raw.trayMerged]
  } else {
    data = {version: VAULT_DATA_VERSION, ...splitEntries(legacyEntries(raw)), keywords: [], history: [], settings: {}}
  }
  const settings = isRecord(raw.settings) ? raw.settings : {}
  // Only known settings are copied, so the retired `openMode` is dropped.
  if (typeof settings.skipSaveNotice === 'boolean') data.settings.skipSaveNotice = settings.skipSaveNotice
  if (typeof settings.skipSaveCheck === 'boolean') data.settings.skipSaveCheck = settings.skipSaveCheck
  if (typeof settings.skipCoverNotice === 'boolean') data.settings.skipCoverNotice = settings.skipCoverNotice
  return data
}
