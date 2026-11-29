import {CoreError} from './errors.ts'
import {isFiniteNumber, isRecord, isString, isStringArray} from './guards.ts'
import {hostCandidates, hostOf, normalizeExactUrl, normalizeHost, parseHttpUrl, parseUserUrl} from './url.ts'

/** `site`: the whole site including every subdomain (default). `exact`: this one address only. */
export type MatchMode = 'site' | 'exact'

export interface VaultEntry {
  id: string
  url: string
  /** As the user typed it; empty means untitled (see `isUntitled`). */
  title: string
  matchMode: MatchMode
  /**
   * More hosts this entry protects besides its own URL, each with every
   * subdomain (like a `site` entry), whatever `matchMode` is: the video CDN a
   * site plays from, the payment page it hands off to. Normalized hosts.
   */
  extraHosts: string[]
  createdAt: number
  lastOpenedAt?: number
  openCount: number
  /**
   * The site's icon, captured from the browser's local icon cache when the
   * entry was saved (before its history, and with it the cached icon, is
   * deleted). Absent when none was cached or the browser has no such cache;
   * the list then shows a letter. See `isEntryIcon` for what is accepted.
   */
  icon?: string
  /**
   * Set while the user has paused this entry: it stays in the list but
   * protects nothing (no cover, no history cleaning) until resumed, which
   * cleans its history again like a save. Absent means active. Optional and
   * without a payload version bump: an older build drops it, which only
   * resumes the entry (protection widens, never narrows).
   */
  paused?: true
  /**
   * More pages of this site to open besides `url` (where the user left off a
   * long read, say), in the order saved. They decide only what can be opened,
   * never what is protected: each must be covered by the entry itself (see
   * `bookmarkFits`), so opening one is cleaned like the entry. Only `site`
   * entries have any.
   */
  bookmarks: EntryBookmark[]
}

export interface EntryBookmark {
  id: string
  /** A normalized http(s) URL the entry covers. */
  url: string
  /** As the user typed it (or the page's title); empty means untitled. */
  title: string
}

/** Longest icon accepted, in characters (a 32×32 PNG is a few KB). */
export const MAX_ENTRY_ICON_LENGTH = 32_768

const ENTRY_ICON_PATTERN = /^data:image\/(?:png|webp|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/

/**
 * Only an inline base64 PNG / WebP / JPEG `data:` URL of bounded size: it is
 * rendered as an `<img src>`, and anything else (an `http:` URL from an
 * edited backup, say) would make the popup send a request.
 */
export function isEntryIcon(value: unknown): value is string {
  return isString(value) && value.length <= MAX_ENTRY_ICON_LENGTH && ENTRY_ICON_PATTERN.test(value)
}

export interface VaultSettings {
  /**
   * The user ticked "don't show again" on the notice shown before saving an
   * entry (saving wipes that site's / URL's existing history). Absent means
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
 * `tags`; 4 — entries gain an optional `icon`; 5 — entries gain `bookmarks`
 * (a v4 build re-saving would drop them, so it must refuse the payload). Optional fields whose loss
 * on an older build only costs a preference (`skipSaveNotice`,
 * `skipSaveCheck`, `skipCoverNotice`) were added without a bump (see
 * packages/core/.claude/rules/storage/versioning.md), and so was an entry's
 * optional `paused`, whose loss only resumes the entry. Settings once had an
 * `openMode` (current tab / new tab / incognito); entries now always open in
 * a new tab. It was removed without a bump too, as that rule allows: older
 * builds read its absence as their default, a new tab, which is the current
 * behaviour. `migrateVaultData` drops it from older payloads.
 */
export interface VaultData {
  version: 5
  entries: VaultEntry[]
  settings: VaultSettings
}

export const VAULT_DATA_VERSION = 5

export function emptyVaultData(): VaultData {
  return {version: VAULT_DATA_VERSION, entries: [], settings: {}}
}

export interface EntryInput {
  url: string
  title?: string
  matchMode?: MatchMode
  /** Hosts or URLs as typed; see `parseExtraHosts`. */
  extraHosts?: readonly string[]
  /** Each must fit the entry (`bookmarkFits`); see `createEntry`. */
  bookmarks?: readonly EntryBookmark[]
}

export interface ParsedExtraHosts {
  /** Normalized, de-duplicated, in input order. */
  hosts: string[]
  /** Pieces that are not a host or http(s) URL, as typed. */
  invalid: string[]
}

/**
 * Splits user input (one host per line; spaces and commas also separate)
 * into normalized hosts. A full URL contributes its host, and a leading
 * `*.` is dropped since subdomains are always covered.
 */
export function parseExtraHosts(input: string | readonly string[]): ParsedExtraHosts {
  const pieces = (typeof input === 'string' ? [input] : input).flatMap((s) => s.split(/[\s,，、]+/))
  const hosts = new Set<string>()
  const invalid: string[] = []
  for (const piece of pieces) {
    if (!piece) continue
    const parsed = parseUserUrl(piece.replace(/^\*\./, ''))
    const host = parsed ? normalizeHost(parsed.hostname) : null
    if (host) hosts.add(host)
    else invalid.push(piece)
  }
  return {hosts: [...hosts], invalid}
}

/**
 * Validates and normalizes user input into a new entry. Throws `invalid-url`,
 * `invalid-host` when an extra host doesn't parse (check with
 * `parseExtraHosts` first to show which), or `bookmark-out-of-scope` when a
 * bookmark isn't covered by the entry (check with `bookmarksOutOfScope`).
 * Bookmarks that repeat the entry's URL or an earlier bookmark are dropped.
 */
export function createEntry(
  input: EntryInput,
  now: number,
  id: string = crypto.randomUUID()
): VaultEntry {
  const parsed = parseUserUrl(input.url)
  if (!parsed) throw new CoreError('invalid-url')
  const url = parsed.href
  // No domain as a fallback: some are revealing on their own, and the title
  // is what the list shows. The UI names untitled entries.
  const title = input.title?.trim() ?? ''
  const matchMode = input.matchMode ?? 'site'
  const extra = parseExtraHosts(input.extraHosts ?? [])
  if (extra.invalid.length > 0) throw new CoreError('invalid-host', extra.invalid.join(' '))
  // The entry's own host is already covered in `site` mode.
  const ownHost = matchMode === 'site' ? hostOf(url) : null
  const extraHosts = extra.hosts.filter((h) => h !== ownHost)
  const outside = bookmarksOutOfScope({url, matchMode, extraHosts}, input.bookmarks ?? [])
  if (outside.length > 0) throw new CoreError('bookmark-out-of-scope', String(outside.length))
  return {
    id,
    url,
    title,
    matchMode,
    extraHosts,
    createdAt: now,
    openCount: 0,
    bookmarks: dedupeBookmarks(url, input.bookmarks ?? [])
  }
}

/**
 * Can `url` be one of this entry's bookmarks: is it an http(s) URL the entry
 * covers (so opening it is cleaned too)? Only `site` entries take bookmarks:
 * an `exact` entry is about one address.
 */
export function bookmarkFits(entry: EntryScope, url: string): boolean {
  return entry.matchMode === 'site' && entryCoversUrl(entry, url)
}

/** The bookmarks `entry` would not cover (see `bookmarkFits`). */
export function bookmarksOutOfScope<T extends Pick<EntryBookmark, 'url'>>(entry: EntryScope, bookmarks: readonly T[]): T[] {
  return bookmarks.filter((b) => !bookmarkFits(entry, b.url))
}

/** Normalized bookmarks without the entry's own URL or repeats (same address as `exact` matching sees it). */
function dedupeBookmarks(entryUrl: string, bookmarks: readonly EntryBookmark[]): EntryBookmark[] {
  const seen = new Set([normalizeExactUrl(entryUrl)])
  const out: EntryBookmark[] = []
  for (const b of bookmarks) {
    const parsed = parseHttpUrl(b.url)
    const key = parsed ? normalizeExactUrl(parsed.href) : null
    if (!parsed || !key || seen.has(key)) continue
    seen.add(key)
    out.push({id: b.id, url: parsed.href, title: b.title.trim()})
  }
  return out
}

/**
 * Whether the UI should show its neutral "untitled" name instead of `title`.
 * Entries saved before titles stopped defaulting to the domain carry the
 * host (or the URL) as their title; those count as untitled too, so the list
 * never shows a domain without needing a stored-data migration.
 */
export function isUntitled(entry: Pick<VaultEntry, 'url' | 'title'>): boolean {
  const title = entry.title.trim()
  return title === '' || title === entry.url || title === hostOf(entry.url)
}

/**
 * Applies an edit; the URL is re-validated. Throws `invalid-url`, or
 * `bookmark-out-of-scope` when the edit leaves a bookmark uncovered. The icon is
 * kept while the entry stays on the same host; a new host drops it (the
 * caller may capture a new one).
 */
export function editEntry(entry: VaultEntry, patch: EntryInput): VaultEntry {
  const updated = createEntry(
    {
      url: patch.url,
      title: patch.title,
      matchMode: patch.matchMode ?? entry.matchMode,
      extraHosts: patch.extraHosts ?? entry.extraHosts,
      bookmarks: patch.bookmarks ?? entry.bookmarks
    },
    entry.createdAt,
    entry.id
  )
  updated.openCount = entry.openCount
  if (entry.lastOpenedAt !== undefined) updated.lastOpenedAt = entry.lastOpenedAt
  if (entry.icon !== undefined && hostOf(updated.url) === hostOf(entry.url)) updated.icon = entry.icon
  if (entry.paused) updated.paused = true
  return updated
}

/**
 * The entries a URL being added belongs to, so it is saved into one of them
 * instead of as a new entry: `site` entries that cover it (see
 * `bookmarkFits`). Active entries when any covers it, else paused ones; more
 * than one means the user picks.
 */
export function bookmarkTargets(entries: readonly VaultEntry[], url: string): VaultEntry[] {
  const fitting = entries.filter((e) => bookmarkFits(e, url))
  const active = activeEntries(fitting)
  return active.length > 0 ? active : fitting
}

/**
 * Adds a bookmark to an entry that covers it. Throws `invalid-url` or
 * `bookmark-out-of-scope`. A URL the entry already opens (its own or a
 * bookmark's) adds nothing; a repeated bookmark takes the new title.
 */
export function addBookmark(
  entry: VaultEntry,
  input: {url: string; title?: string},
  id: string = crypto.randomUUID()
): VaultEntry {
  const parsed = parseUserUrl(input.url)
  if (!parsed) throw new CoreError('invalid-url')
  if (!bookmarkFits(entry, parsed.href)) throw new CoreError('bookmark-out-of-scope', '1')
  const key = normalizeExactUrl(parsed.href)
  if (key === normalizeExactUrl(entry.url)) return entry
  const title = input.title?.trim() ?? ''
  const at = entry.bookmarks.findIndex((b) => normalizeExactUrl(b.url) === key)
  const bookmarks =
    at === -1 ? [...entry.bookmarks, {id, url: parsed.href, title}] : entry.bookmarks.map((b, i) => (i === at ? {...b, title} : b))
  return {...entry, bookmarks}
}

export interface UrlImport {
  /** New entries, in input order. */
  added: VaultEntry[]
  /** Entries already in the vault that gained bookmarks, as updated. */
  updated: VaultEntry[]
  /** Input index → the paused entry that item duplicates (it adds nothing). */
  pausedDuplicates: Map<number, string>
}

/**
 * Sorts URLs being imported (browser bookmarks) the way adding one by one
 * would: in `site` mode, a URL an active entry (already there or added by
 * this import) covers becomes that entry's bookmark; anything else is a new
 * entry unless it duplicates one (`findDuplicate`). Items that aren't
 * http(s) URLs are skipped.
 */
export function importUrls(
  entries: readonly VaultEntry[],
  items: readonly {url: string; title: string}[],
  matchMode: MatchMode,
  now: number
): UrlImport {
  const added: VaultEntry[] = []
  const updated = new Map<string, VaultEntry>()
  const pausedDuplicates = new Map<number, string>()
  const current = () => [...entries.map((e) => updated.get(e.id) ?? e), ...added]
  items.forEach((item, index) => {
    let entry: VaultEntry
    try {
      entry = createEntry({url: item.url, title: item.title, matchMode}, now)
    } catch {
      return
    }
    if (matchMode === 'site') {
      const target = activeEntries(bookmarkTargets(current(), entry.url))[0]
      if (target) {
        const next = addBookmark(target, {url: entry.url, title: item.title})
        if (next === target) return
        const at = added.indexOf(target)
        if (at === -1) updated.set(target.id, next)
        else added[at] = next
        return
      }
    }
    const existing = findDuplicate(entries, entry)
    if (existing?.paused) pausedDuplicates.set(index, existing.id)
    if (existing || findDuplicate(added, entry)) return
    added.push(entry)
  })
  return {added, updated: [...updated.values()], pausedDuplicates}
}

/**
 * Points an entry at another page it covers (where the user left off), title
 * and protection unchanged. Throws `invalid-url` or `bookmark-out-of-scope`.
 * When the new page is on another host (a subdomain, an extra host), the old
 * host becomes an extra host, so nothing the entry protected drops out. A
 * bookmark of that very page is dropped, as the entry now opens it.
 */
export function moveEntryUrl(entry: VaultEntry, url: string): VaultEntry {
  const parsed = parseUserUrl(url)
  if (!parsed) throw new CoreError('invalid-url')
  if (!bookmarkFits(entry, parsed.href)) throw new CoreError('bookmark-out-of-scope', '1')
  const oldHost = hostOf(entry.url)
  return editEntry(entry, {
    url: parsed.href,
    // An old entry titled with its URL or domain would otherwise show that
    // address once the URL changes (see `isUntitled`).
    title: isUntitled(entry) ? '' : entry.title,
    extraHosts: oldHost ? [...entry.extraHosts, oldHost] : entry.extraHosts
  })
}

/**
 * Identity used to detect duplicates: `site:<host>` or `exact:<normalized url>`.
 * Null for an entry whose URL is not http(s).
 */
export function entryKey(entry: Pick<VaultEntry, 'url' | 'matchMode'>): string | null {
  const value = entry.matchMode === 'site' ? hostOf(entry.url) : normalizeExactUrl(entry.url)
  return value ? `${entry.matchMode}:${value}` : null
}

/** What decides which URLs an entry covers. */
export type EntryScope = Pick<VaultEntry, 'url' | 'matchMode'> & {extraHosts?: readonly string[]}

/**
 * Does saving `after` (over `before`, or as a new entry when `before` is
 * undefined) protect anything that wasn't protected yet: a new site / URL or
 * a new extra host? A title change, dropped hosts, or a narrower scope that
 * `before` already covered (the whole site → one of its URLs or subdomains)
 * is not.
 */
export function widensScope(before: EntryScope | undefined, after: EntryScope): boolean {
  if (!before) return true
  // Each host `after` protects with its subdomains must already be one of
  // `before`'s, or under one.
  const old = entrySiteHosts(before)
  const coveredSite = (host: string) => hostCandidates(host).some((h) => old.includes(h))
  if (!entrySiteHosts(after).every(coveredSite)) return true
  return after.matchMode === 'exact' && !entryCoversUrl(before, after.url)
}

/** Every host an entry protects with all its subdomains: its own (in `site` mode) and its extra hosts. */
export function entrySiteHosts(entry: EntryScope): string[] {
  const own = entry.matchMode === 'site' ? hostOf(entry.url) : null
  const extra = entry.extraHosts ?? []
  return own ? [own, ...extra.filter((h) => h !== own)] : [...extra]
}

/**
 * Plaintext check (popup only, where the vault is unlocked): is `url` covered
 * by this entry? Same rules as the hashed match table.
 */
export function entryCoversUrl(entry: EntryScope, url: string): boolean {
  const host = hostOf(url)
  if (!host) return false
  if (entry.matchMode === 'exact') {
    const target = normalizeExactUrl(entry.url)
    if (target !== null && normalizeExactUrl(url) === target) return true
  }
  const candidates = hostCandidates(host)
  return entrySiteHosts(entry).some((h) => candidates.includes(h))
}

/** Do two entries protect any URL in common? Same rules as `entryCoversUrl`. */
export function scopesOverlap(a: EntryScope, b: EntryScope): boolean {
  const aHosts = entrySiteHosts(a)
  const bHosts = entrySiteHosts(b)
  // Two hosts protected with their subdomains overlap when one is under the other.
  const under = (host: string, hosts: string[]) => hostCandidates(host).some((h) => hosts.includes(h))
  if (aHosts.some((h) => under(h, bHosts)) || bHosts.some((h) => under(h, aHosts))) return true
  return (a.matchMode === 'exact' && entryCoversUrl(b, a.url)) || (b.matchMode === 'exact' && entryCoversUrl(a, b.url))
}

/**
 * The active entries other than `id` that still protect part of what entry
 * `id` does, so pausing it alone leaves that part covered and cleaned.
 */
export function overlappingActiveEntries(entries: readonly VaultEntry[], id: string): VaultEntry[] {
  const target = entries.find((e) => e.id === id)
  if (!target) return []
  return entries.filter((e) => e.id !== id && !e.paused && scopesOverlap(e, target))
}

/**
 * Does resuming entry `id` protect anything no other active entry already
 * does? Checked against one entry at a time (see `widensScope`), so a scope
 * only several entries cover together still counts as new.
 */
export function resumeWidensScope(entries: readonly VaultEntry[], id: string): boolean {
  const target = entries.find((e) => e.id === id)
  if (!target) return false
  return !entries.some((e) => e.id !== id && !e.paused && !widensScope(e, target))
}

/** Is `url` protected by any active entry? */
export function activeEntriesCoverUrl(entries: readonly VaultEntry[], url: string): boolean {
  return entries.some((e) => !e.paused && entryCoversUrl(e, url))
}

export function findDuplicate(
  entries: readonly VaultEntry[],
  candidate: Pick<VaultEntry, 'url' | 'matchMode'>,
  ignoreId?: string
): VaultEntry | undefined {
  const key = entryKey(candidate)
  if (!key) return undefined
  return entries.find((e) => e.id !== ignoreId && entryKey(e) === key)
}

export function addEntry(data: VaultData, entry: VaultEntry): VaultData {
  return {...data, entries: [entry, ...data.entries]}
}

/**
 * Replaces an entry by id, keeping whether it is paused as `data` has it:
 * only `setEntryPaused` changes that, so a form opened before a pause or
 * resume landed can't undo it.
 */
export function replaceEntry(data: VaultData, entry: VaultEntry): VaultData {
  return {
    ...data,
    entries: data.entries.map((e) => {
      if (e.id !== entry.id) return e
      const next = {...entry}
      if (e.paused) next.paused = true
      else delete next.paused
      return next
    })
  }
}

export function removeEntry(data: VaultData, id: string): VaultData {
  return {...data, entries: data.entries.filter((e) => e.id !== id)}
}

/** Pauses or resumes one entry (see `VaultEntry.paused`). */
export function setEntryPaused(data: VaultData, id: string, paused: boolean): VaultData {
  return {
    ...data,
    entries: data.entries.map((e) => {
      if (e.id !== id) return e
      const next = {...e}
      if (paused) next.paused = true
      else delete next.paused
      return next
    })
  }
}

/** Entries that currently protect their sites: every one that isn't paused. */
export function activeEntries<T extends {paused?: boolean}>(entries: readonly T[]): T[] {
  return entries.filter((e) => !e.paused)
}

/** Gives entries (by id) an icon; ids not in the vault and invalid icons are ignored. */
export function setEntryIcons(data: VaultData, icons: ReadonlyMap<string, string>): VaultData {
  return {
    ...data,
    entries: data.entries.map((e) => {
      const icon = icons.get(e.id)
      return isEntryIcon(icon) ? {...e, icon} : e
    })
  }
}

export function recordOpen(data: VaultData, id: string, now: number): VaultData {
  return {
    ...data,
    entries: data.entries.map((e) =>
      e.id === id ? {...e, lastOpenedAt: now, openCount: e.openCount + 1} : e
    )
  }
}

export function updateSettings(data: VaultData, patch: Partial<VaultSettings>): VaultData {
  return {...data, settings: {...data.settings, ...patch}}
}

/**
 * Case-insensitive search over title, URL, extra hosts and bookmarks (titles
 * and URLs); every whitespace-separated term must match.
 */
export function searchEntries(entries: readonly VaultEntry[], query: string): VaultEntry[] {
  return entries.filter((e) => textMatches([e.title, e.url, ...e.extraHosts, ...e.bookmarks.flatMap((b) => [b.title, b.url])], query))
}

/** Does every whitespace-separated term of `query` occur in `texts` (case-insensitive)? True for a blank query. */
export function textMatches(texts: readonly string[], query: string): boolean {
  const haystack = texts.join('\n').toLowerCase()
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((term) => haystack.includes(term))
}

const MATCH_MODES: readonly string[] = ['site', 'exact']

/** Fields every payload version's entries have, checked without `note` / `tags` / `extraHosts`. */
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

/** A v1 entry: v3 fields minus `extraHosts`, plus an optional `note` and `tags`. */
type EntryV1 = Omit<VaultEntry, 'extraHosts'> & {note?: string; tags: string[]}

function isVaultEntryV1(value: unknown): value is EntryV1 {
  return (
    isRecord(value) &&
    hasCommonEntryFields(value) &&
    (value.note === undefined || isString(value.note)) &&
    isStringArray(value.tags)
  )
}

/** A v2 entry: a v1 entry with `extraHosts`. */
function isVaultEntryV2(value: unknown): value is EntryV1 & {extraHosts: string[]} {
  return isVaultEntryV1(value) && isStringArray((value as Record<string, unknown>).extraHosts)
}

/** A v3 entry: v4 fields minus `icon`. */
function isVaultEntryV3(value: unknown): value is Omit<VaultEntry, 'icon' | 'bookmarks'> {
  return isRecord(value) && hasCommonEntryFields(value) && isStringArray(value.extraHosts)
}

/** A v4 entry: v5 fields minus `bookmarks`. */
function isVaultEntryV4(value: unknown): value is Omit<VaultEntry, 'bookmarks'> {
  if (!isVaultEntryV3(value)) return false
  const {icon} = value as {icon?: unknown}
  return icon === undefined || isString(icon)
}

function isEntryBookmark(value: unknown): value is EntryBookmark {
  return isRecord(value) && isString(value.id) && isString(value.url) && isString(value.title)
}

/**
 * A current entry. An `icon` that isn't an acceptable `data:` URL, or a
 * bookmark that is malformed or not covered by the entry, doesn't fail the
 * entry; `migrateVaultData` drops it instead.
 */
export function isVaultEntry(value: unknown): value is VaultEntry {
  return isVaultEntryV4(value) && Array.isArray((value as {bookmarks?: unknown}).bookmarks)
}

/**
 * Copies only the current entry fields, so removed ones (`note`, `tags`)
 * don't linger. Bookmarks that are malformed or that the entry doesn't cover
 * (an edited backup) are dropped: opening one would not be cleaned.
 */
function pickEntry(
  e: Omit<VaultEntry, 'extraHosts' | 'icon' | 'paused' | 'bookmarks'>,
  extraHosts: string[],
  icon?: unknown,
  paused?: unknown,
  bookmarks: readonly unknown[] = []
): VaultEntry {
  const entry: VaultEntry = {
    id: e.id,
    url: e.url,
    title: e.title,
    matchMode: e.matchMode,
    extraHosts,
    createdAt: e.createdAt,
    openCount: e.openCount,
    bookmarks: []
  }
  if (e.lastOpenedAt !== undefined) entry.lastOpenedAt = e.lastOpenedAt
  if (isEntryIcon(icon)) entry.icon = icon
  // Anything but `true` reads as active: a malformed value must not stop protection.
  if (paused === true) entry.paused = true
  const valid = bookmarks.filter(isEntryBookmark).map((b) => ({id: b.id, url: b.url, title: b.title}))
  entry.bookmarks = dedupeBookmarks(entry.url, valid).filter((b) => bookmarkFits(entry, b.url))
  return entry
}

/**
 * Validates a decrypted payload and upgrades older payload versions.
 * Unknown settings fall back to defaults instead of failing, so a payload
 * written by a newer build with extra settings still opens.
 */
export function migrateVaultData(raw: unknown): VaultData {
  if (!isRecord(raw)) throw new CoreError('invalid-data', 'payload is not an object')
  let entries: VaultEntry[]
  switch (raw.version) {
    case 1:
      // v1 → v2: entries gain `extraHosts`; v2 → v3: `note` and `tags` are dropped.
      if (!Array.isArray(raw.entries) || !raw.entries.every(isVaultEntryV1)) {
        throw new CoreError('invalid-data', 'bad entries')
      }
      entries = raw.entries.map((e) => pickEntry(e, []))
      break
    case 2:
      // v2 → v3: `note` and `tags` are dropped.
      if (!Array.isArray(raw.entries) || !raw.entries.every(isVaultEntryV2)) {
        throw new CoreError('invalid-data', 'bad entries')
      }
      entries = raw.entries.map((e) => pickEntry(e, [...e.extraHosts]))
      break
    case 3:
      // v3 → v4: entries gain an optional `icon` (none yet).
      if (!Array.isArray(raw.entries) || !raw.entries.every(isVaultEntryV3)) {
        throw new CoreError('invalid-data', 'bad entries')
      }
      entries = raw.entries.map((e) => pickEntry(e, [...e.extraHosts]))
      break
    case 4:
      // v4 → v5: entries gain `bookmarks` (none yet).
      if (!Array.isArray(raw.entries) || !raw.entries.every(isVaultEntryV4)) {
        throw new CoreError('invalid-data', 'bad entries')
      }
      entries = raw.entries.map((e) => pickEntry(e, [...e.extraHosts], e.icon, (e as {paused?: unknown}).paused))
      break
    case 5:
      if (!Array.isArray(raw.entries) || !raw.entries.every(isVaultEntry)) {
        throw new CoreError('invalid-data', 'bad entries')
      }
      entries = raw.entries.map((e) =>
        pickEntry(e, [...e.extraHosts], e.icon, (e as {paused?: unknown}).paused, e.bookmarks as readonly unknown[])
      )
      break
    default:
      throw new CoreError('unsupported-version', `payload version ${String(raw.version)}`)
  }
  const settings = isRecord(raw.settings) ? raw.settings : {}
  // Only known settings are copied, so the retired `openMode` is dropped.
  const out: VaultSettings = {}
  if (typeof settings.skipSaveNotice === 'boolean') out.skipSaveNotice = settings.skipSaveNotice
  if (typeof settings.skipSaveCheck === 'boolean') out.skipSaveCheck = settings.skipSaveCheck
  if (typeof settings.skipCoverNotice === 'boolean') out.skipCoverNotice = settings.skipCoverNotice
  return {version: VAULT_DATA_VERSION, entries, settings: out}
}
