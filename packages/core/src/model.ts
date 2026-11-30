import {CoreError} from './errors.ts'
import {isFiniteNumber, isRecord, isString, isStringArray} from './guards.ts'
import {hostCandidates, hostOf, normalizeExactUrl, normalizeHost, parseUserUrl} from './url.ts'

/** `site`: the whole site including every subdomain (default). `exact`: this one address only. */
export type MatchMode = 'site' | 'exact'

/**
 * One saved address: a bookmark the list shows and opens, and the rule that
 * decides what its history cleaning and cover protect (its whole site, or
 * just this address). Several entries may share a site; each is its own
 * bookmark. A `rule` entry only protects and is hidden from the list by
 * default (a video CDN, a payment page the site hands off to).
 */
export interface VaultEntry {
  id: string
  url: string
  /** As the user typed it; empty means untitled (see `isUntitled`). */
  title: string
  matchMode: MatchMode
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
   * Set while the user has paused this entry's site: it stays in the list but
   * protects nothing (no cover, no history cleaning) until resumed, which
   * cleans its history again like a save. Absent means active. The UI pauses
   * and resumes a whole site group at once (see `setGroupPaused`). Optional:
   * an older build that drops it only resumes the entry (protection widens,
   * never narrows).
   */
  paused?: true
  /**
   * A rule-only entry: it protects its whole site like any `site` entry but
   * is not meant as a bookmark, so the list hides it unless the user shows
   * rules. Only ever set with `matchMode: 'site'`.
   */
  rule?: true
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
  /**
   * How the vault list shows entries: `flat` (default) or grouped by site
   * (see `siteGroups`). Kept in the encrypted payload rather than plaintext
   * prefs: whether the user looks at rule entries says something about the
   * vault. Optional: losing it only resets the view.
   */
  listView?: ListView
  /** The list also shows rule-only entries. Absent means they're hidden. Optional like `listView`. */
  showRules?: boolean
}

export type ListView = 'flat' | 'site'


/**
 * Decrypted vault payload. `version` is the payload schema version:
 * 1 — initial; 2 — entries gain `extraHosts`; 3 — entries lose `note` and
 * `tags`; 4 — entries gain an optional `icon`; 5 — entries lose
 * `extraHosts` (each extra host becomes its own `rule` entry) and gain an
 * optional `rule`. Optional fields whose loss on an older build only costs a
 * preference (`skipSaveNotice`, `skipSaveCheck`, `skipCoverNotice`,
 * `listView`, `showRules`) were added without a bump (see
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
  /** A rule-only entry; forces `matchMode: 'site'`. */
  rule?: boolean
}

/** Validates and normalizes user input into a new entry. Throws `invalid-url`. */
export function createEntry(
  input: EntryInput,
  now: number,
  id: string = crypto.randomUUID()
): VaultEntry {
  const parsed = parseUserUrl(input.url)
  if (!parsed) throw new CoreError('invalid-url')
  // No domain as a fallback: some are revealing on their own, and the title
  // is what the list shows. The UI names untitled entries.
  const title = input.title?.trim() ?? ''
  const entry: VaultEntry = {
    id,
    url: parsed.href,
    title,
    matchMode: input.rule ? 'site' : (input.matchMode ?? 'site'),
    createdAt: now,
    openCount: 0
  }
  if (input.rule) entry.rule = true
  return entry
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
 * Applies an edit; the URL is re-validated. Throws `invalid-url`. The icon is
 * kept while the entry stays on the same host; a new host drops it (the
 * caller may capture a new one).
 */
export function editEntry(entry: VaultEntry, patch: EntryInput): VaultEntry {
  const updated = createEntry(
    {
      url: patch.url,
      title: patch.title,
      matchMode: patch.matchMode ?? entry.matchMode,
      rule: patch.rule ?? entry.rule === true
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
 * Identity used to detect duplicates: a bookmark is its normalized address
 * (`url:<normalized url>`, whatever its match mode), a rule entry its host
 * (`rule:<host>`). A rule and a bookmark are never duplicates of each other.
 * Null for an entry whose URL is not http(s).
 */
export function entryKey(entry: Pick<VaultEntry, 'url' | 'rule'>): string | null {
  if (entry.rule) {
    const host = hostOf(entry.url)
    return host ? `rule:${host}` : null
  }
  const url = normalizeExactUrl(entry.url)
  return url ? `url:${url}` : null
}

/** What decides which URLs an entry covers. */
export type EntryScope = Pick<VaultEntry, 'url' | 'matchMode'>

/**
 * Does saving `after` (over `before`, or as a new entry when `before` is
 * undefined) protect anything that `before` didn't: a new site or URL? A
 * title change, or a narrower scope that `before` already covered (the whole
 * site → one of its URLs or subdomains) is not.
 */
export function widensScope(before: EntryScope | undefined, after: EntryScope): boolean {
  if (!before) return true
  const old = entrySiteHosts(before)
  const coveredSite = (host: string) => hostCandidates(host).some((h) => old.includes(h))
  if (!entrySiteHosts(after).every(coveredSite)) return true
  return after.matchMode === 'exact' && !entryCoversUrl(before, after.url)
}

/** The host an entry protects with all its subdomains: its own, in `site` mode; none in `exact` mode. */
export function entrySiteHosts(entry: EntryScope): string[] {
  const own = entry.matchMode === 'site' ? hostOf(entry.url) : null
  return own ? [own] : []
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
    return target !== null && normalizeExactUrl(url) === target
  }
  const candidates = hostCandidates(host)
  return entrySiteHosts(entry).some((h) => candidates.includes(h))
}

/**
 * Would entry `id`'s scope still be protected without it: does another entry
 * on its own cover everything it does? For a paused entry any other entry
 * counts (its site comes back as a whole on resume); for an active one only
 * active entries do, as a paused one protects nothing until resumed.
 * Checked against one entry at a time (see `widensScope`), so a scope only
 * several entries cover together counts as not covered.
 */
export function coveredByOtherEntries(entries: readonly VaultEntry[], id: string): boolean {
  const target = entries.find((e) => e.id === id)
  if (!target) return true
  return entries.some((e) => e.id !== id && (target.paused || !e.paused) && !widensScope(e, target))
}

/**
 * Does saving `after` (as an edit of `before`, or as a new entry) protect
 * anything the vault didn't already: is its scope wider than `before`'s, and
 * than every other active entry's on its own? A second bookmark on a site the
 * vault already protects is not, so it needs no delete notice or address-bar
 * check.
 */
export function protectsNew(entries: readonly VaultEntry[], after: EntryScope, before?: VaultEntry): boolean {
  if (before && !widensScope(before, after)) return false
  return !entries.some((e) => e.id !== before?.id && !e.paused && !widensScope(e, after))
}

/** Is `url` protected by any active entry? */
export function activeEntriesCoverUrl(entries: readonly VaultEntry[], url: string): boolean {
  return entries.some((e) => !e.paused && entryCoversUrl(e, url))
}

export function findDuplicate(
  entries: readonly VaultEntry[],
  candidate: Pick<VaultEntry, 'url' | 'rule'>,
  ignoreId?: string
): VaultEntry | undefined {
  const key = entryKey(candidate)
  if (!key) return undefined
  return entries.find((e) => e.id !== ignoreId && entryKey(e) === key)
}

/**
 * Site groups. Without a public-suffix list core can't tell which part of a
 * host is the registrable domain, so groups come from the vault itself: an
 * entry belongs to the shortest of its host and its parent domains (see
 * `hostCandidates`) that is some entry's host. With entries on `ex.com` and
 * `m.ex.com` both join `ex.com`; with only `a.ex.com` and `b.ex.com` they
 * stay two groups. Entries that protect any URL in common always end up in
 * the same group, so pausing a group pauses everything that overlaps.
 */
export interface SiteGroup {
  /** The group's host, as the UI names it. */
  key: string
  entries: VaultEntry[]
}

function groupKeyIn(hosts: ReadonlySet<string>, url: string): string {
  const host = hostOf(url)
  if (!host) return url
  return hostCandidates(host).findLast((h) => hosts.has(h)) ?? host
}

function hostSet(entries: readonly Pick<VaultEntry, 'url'>[]): Set<string> {
  const hosts = new Set<string>()
  for (const e of entries) {
    const host = hostOf(e.url)
    if (host) hosts.add(host)
  }
  return hosts
}

/**
 * Groups `entries` by site (see `SiteGroup`), groups ordered by their first
 * entry, entries kept in order. Pass `among` (the whole vault) to group a
 * filtered list the same way the whole vault is grouped.
 */
export function siteGroups(
  entries: readonly VaultEntry[],
  among: readonly VaultEntry[] = entries
): SiteGroup[] {
  const hosts = hostSet(among)
  const groups = new Map<string, SiteGroup>()
  for (const entry of entries) {
    const key = groupKeyIn(hosts, entry.url)
    let group = groups.get(key)
    if (!group) {
      group = {key, entries: []}
      groups.set(key, group)
    }
    group.entries.push(entry)
  }
  return [...groups.values()]
}

/** The entries in entry `id`'s site group, itself included; empty when `id` is unknown. */
export function groupOf(entries: readonly VaultEntry[], id: string): VaultEntry[] {
  const target = entries.find((e) => e.id === id)
  if (!target) return []
  const hosts = hostSet(entries)
  const key = groupKeyIn(hosts, target.url)
  return entries.filter((e) => groupKeyIn(hosts, e.url) === key)
}

/**
 * Is entry `id`'s site paused: every entry in its group? A group where only
 * some are (a backup merge can leave one) counts as active.
 */
export function isGroupPaused(entries: readonly VaultEntry[], id: string): boolean {
  const group = groupOf(entries, id)
  return group.length > 0 && group.every((e) => e.paused)
}

/**
 * Would a new entry at `url` join a paused site: is there a group it joins,
 * and is every entry in it paused? A new entry can merge groups (`ex.com`
 * joins `a.ex.com` and `b.ex.com`); then all of them must be paused. Pass
 * `ignoreId` for an entry being moved to `url`, so it doesn't count itself.
 */
export function joinsPausedGroup(entries: readonly VaultEntry[], url: string, ignoreId?: string): boolean {
  if (ignoreId !== undefined) entries = entries.filter((e) => e.id !== ignoreId)
  const hosts = hostSet(entries)
  const host = hostOf(url)
  if (!host) return false
  hosts.add(host)
  const key = groupKeyIn(hosts, url)
  const group = entries.filter((e) => groupKeyIn(hosts, e.url) === key)
  return group.length > 0 && group.every((e) => e.paused)
}

export function addEntry(data: VaultData, entry: VaultEntry): VaultData {
  return {...data, entries: [entry, ...data.entries]}
}

/**
 * Replaces an entry by id, keeping whether it is paused as `data` has it:
 * only `setGroupPaused` changes that, so a form opened before a pause or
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

/** Pauses or resumes entry `id`'s whole site group (see `VaultEntry.paused`). */
export function setGroupPaused(data: VaultData, id: string, paused: boolean): VaultData {
  const ids = new Set(groupOf(data.entries, id).map((e) => e.id))
  return {
    ...data,
    entries: data.entries.map((e) => {
      if (!ids.has(e.id)) return e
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

/**
 * The entries the list shows: rule entries only when `showRules`, except a
 * paused rule whose site has no bookmark to resume it from (a rule alone on
 * its site, or a bookmark kept as a rule while paused). Hidden, it would stay
 * unprotected unnoticed.
 */
export function visibleEntries(entries: readonly VaultEntry[], showRules: boolean): VaultEntry[] {
  if (showRules) return [...entries]
  return entries.filter((e) => !e.rule || (e.paused && groupOf(entries, e.id).every((g) => g.rule)))
}

/**
 * An icon another entry on the same host already has, or else one on the
 * nearest parent domain (`m.ex.com` falls back to `ex.com`). A new entry on
 * a site the vault protects can't capture one: the history that held the
 * cached icon was deleted with the first entry's save.
 */
export function sameSiteIcon(entries: readonly VaultEntry[], url: string): string | undefined {
  const host = hostOf(url)
  if (!host) return undefined
  for (const candidate of hostCandidates(host)) {
    const icon = entries.find((e) => e.icon !== undefined && hostOf(e.url) === candidate)?.icon
    if (icon !== undefined) return icon
  }
  return undefined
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

/** Case-insensitive search over title and URL; every whitespace-separated term must match. */
export function searchEntries(entries: readonly VaultEntry[], query: string): VaultEntry[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (terms.length === 0) return [...entries]
  return entries.filter((e) => {
    const haystack = `${e.title}\n${e.url}`.toLowerCase()
    return terms.every((term) => haystack.includes(term))
  })
}

const MATCH_MODES: readonly string[] = ['site', 'exact']
const LIST_VIEWS: readonly string[] = ['flat', 'site']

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

/** Fields shared by entries of every version, as `pickEntry` copies them. */
type EntryCommon = Pick<VaultEntry, 'id' | 'url' | 'title' | 'matchMode' | 'createdAt' | 'lastOpenedAt' | 'openCount'>

/** A v1 entry: common fields plus an optional `note` and `tags`. */
type EntryV1 = EntryCommon & {note?: string; tags: string[]}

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

/** A v3 entry: common fields plus `extraHosts`. */
function isVaultEntryV3(value: unknown): value is EntryCommon & {extraHosts: string[]} {
  return isRecord(value) && hasCommonEntryFields(value) && isStringArray(value.extraHosts)
}

/** A v4 entry: a v3 entry with an optional `icon` and `paused`. */
function isVaultEntryV4(
  value: unknown
): value is EntryCommon & {extraHosts: string[]; icon?: unknown; paused?: unknown} {
  if (!isVaultEntryV3(value)) return false
  const {icon} = value as {icon?: unknown}
  return icon === undefined || isString(icon)
}

/**
 * A current entry. An `icon` that isn't an acceptable `data:` URL, or a
 * `paused` / `rule` that isn't `true`, doesn't fail the entry;
 * `migrateVaultData` drops it instead.
 */
export function isVaultEntry(value: unknown): value is VaultEntry {
  if (!isRecord(value) || !hasCommonEntryFields(value)) return false
  return value.icon === undefined || isString(value.icon)
}

/** Copies only the current entry fields, so removed ones (`note`, `tags`, `extraHosts`) don't linger. */
function pickEntry(e: EntryCommon, icon?: unknown, paused?: unknown, rule?: unknown): VaultEntry {
  const entry: VaultEntry = {
    id: e.id,
    url: e.url,
    title: e.title,
    matchMode: e.matchMode,
    createdAt: e.createdAt,
    openCount: e.openCount
  }
  if (e.lastOpenedAt !== undefined) entry.lastOpenedAt = e.lastOpenedAt
  if (isEntryIcon(icon)) entry.icon = icon
  // Anything but `true` reads as active: a malformed value must not stop protection.
  if (paused === true) entry.paused = true
  // A rule must be a `site` entry; otherwise it is kept as a bookmark, so
  // its protection never narrows and the list still shows it.
  if (rule === true && e.matchMode === 'site') entry.rule = true
  return entry
}

/**
 * v4 → v5: an entry's extra hosts become rule entries right after it, with
 * its title and creation time. Ids are derived from the entry's, so opening
 * the same old payload twice gives the same vault. A host the entry itself
 * already protects is skipped.
 *
 * Rules take their entry's `paused`; `resumeLoneRules` then resumes those
 * that ended up outside a paused bookmark's site.
 */
function withExtraHostRules(e: EntryCommon & {extraHosts: readonly string[]}, main: VaultEntry): VaultEntry[] {
  const out = [main]
  const own = main.matchMode === 'site' ? hostOf(main.url) : null
  for (const raw of e.extraHosts) {
    const host = normalizeHost(raw)
    if (!host || host === own) continue
    out.push({
      id: `${e.id}~${host}`,
      url: `https://${host}/`,
      title: e.title,
      matchMode: 'site',
      createdAt: e.createdAt,
      openCount: 0,
      rule: true,
      ...(main.paused ? {paused: true as const} : {})
    })
  }
  return out
}

/**
 * A paused rule stays paused only when its site group also has a paused
 * bookmark: resuming that site from the list resumes the rule with it. Any
 * other (an extra host on another domain becomes its own group) starts
 * active, so it isn't left paused with no row the user would resume it
 * from. Like a dropped `paused`, this only widens protection.
 */
function resumeLoneRules(entries: VaultEntry[]): VaultEntry[] {
  return entries.map((e) => {
    if (!e.rule || !e.paused) return e
    if (groupOf(entries, e.id).some((g) => !g.rule && g.paused)) return e
    const next = {...e}
    delete next.paused
    return next
  })
}

/**
 * Before v5 a whole-site and a one-address entry at the same URL had
 * different keys, and several entries could share an extra host; under
 * `entryKey` they are duplicates now, which the form would refuse to save.
 * Each set merges into its first entry without narrowing protection: the
 * whole site if either was, paused only if both were.
 */
function mergeDuplicates(entries: readonly VaultEntry[]): VaultEntry[] {
  const out: VaultEntry[] = []
  const at = new Map<string, number>()
  for (const entry of entries) {
    const key = entryKey(entry)
    const index = key === null ? undefined : at.get(key)
    if (index === undefined) {
      if (key !== null) at.set(key, out.length)
      out.push(entry)
      continue
    }
    const kept = out[index]!
    const next: VaultEntry = {
      ...kept,
      title: isUntitled(kept) && !isUntitled(entry) ? entry.title : kept.title,
      matchMode: kept.matchMode === 'site' || entry.matchMode === 'site' ? 'site' : 'exact',
      createdAt: Math.min(kept.createdAt, entry.createdAt),
      openCount: kept.openCount + entry.openCount
    }
    const lastOpenedAt = Math.max(kept.lastOpenedAt ?? 0, entry.lastOpenedAt ?? 0)
    if (lastOpenedAt > 0) next.lastOpenedAt = lastOpenedAt
    const icon = kept.icon ?? entry.icon
    if (icon !== undefined) next.icon = icon
    if (!(kept.paused && entry.paused)) delete next.paused
    out[index] = next
  }
  return out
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
      entries = mergeDuplicates(raw.entries.map((e) => pickEntry(e)))
      break
    case 2:
      // v2 → v3: `note` and `tags` are dropped; v4 → v5: extra hosts become rules.
      if (!Array.isArray(raw.entries) || !raw.entries.every(isVaultEntryV2)) {
        throw new CoreError('invalid-data', 'bad entries')
      }
      entries = mergeDuplicates(raw.entries.flatMap((e) => withExtraHostRules(e, pickEntry(e))))
      break
    case 3:
      // v3 → v4: entries gain an optional `icon` (none yet); v4 → v5: extra hosts become rules.
      if (!Array.isArray(raw.entries) || !raw.entries.every(isVaultEntryV3)) {
        throw new CoreError('invalid-data', 'bad entries')
      }
      entries = mergeDuplicates(raw.entries.flatMap((e) => withExtraHostRules(e, pickEntry(e))))
      break
    case 4:
      // v4 → v5: extra hosts become rules.
      if (!Array.isArray(raw.entries) || !raw.entries.every(isVaultEntryV4)) {
        throw new CoreError('invalid-data', 'bad entries')
      }
      entries = resumeLoneRules(
        mergeDuplicates(raw.entries.flatMap((e) => withExtraHostRules(e, pickEntry(e, e.icon, e.paused))))
      )
      break
    case 5:
      if (!Array.isArray(raw.entries) || !raw.entries.every(isVaultEntry)) {
        throw new CoreError('invalid-data', 'bad entries')
      }
      entries = raw.entries.map((e) => {
        const {icon, paused, rule} = e as {icon?: unknown; paused?: unknown; rule?: unknown}
        return pickEntry(e, icon, paused, rule)
      })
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
  if (isString(settings.listView) && LIST_VIEWS.includes(settings.listView)) {
    out.listView = settings.listView as ListView
  }
  if (typeof settings.showRules === 'boolean') out.showRules = settings.showRules
  return {version: VAULT_DATA_VERSION, entries, settings: out}
}
