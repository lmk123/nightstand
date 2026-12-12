/**
 * The plaintext match table the background uses to clean history while the
 * vault is locked.
 *
 * It stores SHA-256(salt ‖ kind ‖ value) for the host of every active `site`
 * rule (`site`) and the address of every active `exact` rule (`exact`), with
 * a random per-device salt.
 *
 * Title keyword rules (`title`) are stored the same way, hashed whole, with
 * the set of their lengths (`titleLengths`) so a title can be checked by
 * hashing each of its slices of those lengths, and a 16-bit non-secret hint
 * per keyword (`titleHints`, see `titleHint`) so that only slices whose hint
 * matches are hashed: SHA-256 for every slice of every title is too slow for
 * a full history scan.
 *
 * Honest limits: this only keeps the list from being readable at a glance by
 * someone browsing extension storage. Anyone who can read the table and the
 * salt can hash a list of candidate domains and compare, so it does not
 * protect against a determined attacker with access to the machine. Keywords
 * are weaker still: their lengths are stored as is, and a short keyword (two
 * CJK characters is a few hundred million candidates) can be found by trying
 * every string of that length. The hints add nothing an attacker needs: the
 * hashes already confirm a guess.
 */
import {CoreError} from './errors.ts'
import {isRecord, isString, isStringArray} from './guards.ts'
import type {Rule} from './rules.ts'
import {codePointLength, normalizeTitleText, type KeywordRule} from './keywords.ts'
import {base64ToBytes, bytesToBase64, bytesToHex, concatBytes, randomBytes, utf8Encode, type Bytes} from './crypto/encoding.ts'
import {exactCandidates, hostCandidates, normalizeExactUrl, parseHttpUrl, normalizeHost} from './url.ts'

export interface MatchTable {
  version: 1
  /** Base64, 16 random bytes, generated once per device. */
  salt: string
  /** Sorted hex hashes; sorting hides insertion order. */
  site: string[]
  exact: string[]
  /**
   * Title keywords: sorted hashes, their lengths in code points (sorted) and
   * their hints (sorted). Absent in a table written before keywords existed,
   * which reads as none.
   */
  title?: string[]
  titleLengths?: number[]
  titleHints?: number[]
}

export type MatchKind = 'site' | 'exact' | 'title'

export function newMatchSalt(): string {
  return bytesToBase64(randomBytes(16))
}

async function hashWith(salt: Bytes, kind: MatchKind, value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', concatBytes(salt, utf8Encode(`${kind}\u0000${value}`)))
  return bytesToHex(new Uint8Array(digest))
}

export async function hashMatchValue(salt: string, kind: MatchKind, value: string): Promise<string> {
  return hashWith(base64ToBytes(salt), kind, value)
}

/**
 * A quick 16-bit check of a slice before hashing it with SHA-256: FNV-1a
 * over the salt and the slice's UTF-16 code units. Not a secret (see the
 * module comment); it only spares most slices the slow hash.
 */
function hintSeed(salt: Bytes): number {
  let h = 0x811c9dc5
  for (const byte of salt) h = Math.imul(h ^ byte, 0x01000193)
  return h
}

function titleHint(seed: number, text: string): number {
  let h = seed
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return (h ^ (h >>> 16)) & 0xffff
}

function sortedNumbers(values: Iterable<number>): number[] {
  return [...values].sort((a, b) => a - b)
}

/**
 * Builds the table from the vault's rules and keyword rules; paused ones are
 * left out. Pass the existing salt to keep it stable across rebuilds.
 */
export async function buildMatchTable(
  rules: readonly Rule[],
  salt: string = newMatchSalt(),
  keywords: readonly KeywordRule[] = []
): Promise<MatchTable> {
  const saltBytes = base64ToBytes(salt)
  const seed = hintSeed(saltBytes)
  const site = new Set<string>()
  const exact = new Set<string>()
  const title = new Set<string>()
  const titleLengths = new Set<number>()
  const titleHints = new Set<number>()
  for (const rule of keywords) {
    if (rule.paused) continue
    // Normalized as titles are, in case a caller passes one that isn't.
    const keyword = normalizeTitleText(rule.keyword)
    title.add(await hashWith(saltBytes, 'title', keyword))
    titleLengths.add(codePointLength(keyword))
    titleHints.add(titleHint(seed, keyword))
  }
  for (const rule of rules) {
    if (rule.paused) continue
    if (rule.mode === 'site') {
      site.add(await hashWith(saltBytes, 'site', rule.host))
    } else {
      const url = normalizeExactUrl(rule.url)
      if (url) exact.add(await hashWith(saltBytes, 'exact', url))
    }
  }
  const table: MatchTable = {version: 1, salt, site: [...site].sort(), exact: [...exact].sort()}
  // Left out when empty, so a vault without keywords keeps the table it had.
  if (title.size > 0) {
    table.title = [...title].sort()
    table.titleLengths = sortedNumbers(titleLengths)
    table.titleHints = sortedNumbers(titleHints)
  }
  return table
}

export interface UrlMatcher {
  /** True when the URL is protected by a `site` or `exact` rule. */
  matches(url: string): Promise<boolean>
  /** True when the host (or a parent domain) is protected by a `site` rule. */
  matchesHost(host: string): Promise<boolean>
  /** True when the title contains an active keyword (see `normalizeTitleText`). */
  matchesTitle(title: string): Promise<boolean>
  /** Are there any keywords to match titles against? */
  readonly hasTitles: boolean
  readonly isEmpty: boolean
}

/**
 * Most host candidates whose answer a matcher remembers. A full history scan
 * sees the same few thousand hosts (and far fewer parent domains) over and
 * over; the bound only keeps a long-lived matcher from growing without limit.
 */
const MAX_REMEMBERED_HOSTS = 10_000

/** Precomputes lookup sets for repeated matching (background listeners). */
export function createMatcher(table: MatchTable): UrlMatcher {
  const salt = base64ToBytes(table.salt)
  const site = new Set(table.site)
  const exact = new Set(table.exact)
  // The table never changes for this matcher, so each candidate's answer
  // can be kept instead of hashing it again for every history item.
  const siteAnswers = new Map<string, boolean>()
  const title = new Set(table.title ?? [])
  const titleLengths = table.titleLengths ?? []
  const titleHints = new Set(table.titleHints ?? [])
  const seed = hintSeed(salt)
  const titleAnswers = new Map<string, boolean>()

  async function isKeyword(slice: string): Promise<boolean> {
    if (!titleHints.has(titleHint(seed, slice))) return false
    let answer = titleAnswers.get(slice)
    if (answer === undefined) {
      answer = title.has(await hashWith(salt, 'title', slice))
      if (titleAnswers.size >= MAX_REMEMBERED_HOSTS) titleAnswers.clear()
      titleAnswers.set(slice, answer)
    }
    return answer
  }

  async function matchesTitle(rawTitle: string): Promise<boolean> {
    if (title.size === 0 || !rawTitle) return false
    const chars = [...normalizeTitleText(rawTitle)]
    for (const length of titleLengths) {
      for (let i = 0; i + length <= chars.length; i++) {
        if (await isKeyword(chars.slice(i, i + length).join(''))) return true
      }
    }
    return false
  }

  async function isProtectedSite(candidate: string): Promise<boolean> {
    let answer = siteAnswers.get(candidate)
    if (answer === undefined) {
      answer = site.has(await hashWith(salt, 'site', candidate))
      if (siteAnswers.size >= MAX_REMEMBERED_HOSTS) siteAnswers.clear()
      siteAnswers.set(candidate, answer)
    }
    return answer
  }

  async function matchesHost(rawHost: string): Promise<boolean> {
    if (site.size === 0) return false
    const host = normalizeHost(rawHost)
    if (!host) return false
    for (const candidate of hostCandidates(host)) {
      if (await isProtectedSite(candidate)) return true
    }
    return false
  }

  return {
    isEmpty: site.size === 0 && exact.size === 0 && title.size === 0,
    hasTitles: title.size > 0,
    matchesHost,
    matchesTitle,
    async matches(url: string): Promise<boolean> {
      const parsed = parseHttpUrl(url)
      if (!parsed) return false
      if (await matchesHost(parsed.hostname)) return true
      if (exact.size === 0) return false
      for (const candidate of exactCandidates(url)) {
        if (exact.has(await hashWith(salt, 'exact', candidate))) return true
      }
      return false
    }
  }
}

/** Same salt and same hashes: writing `b` over `a` would change nothing. */
export function sameMatchTable(a: MatchTable, b: MatchTable): boolean {
  const same = (x: readonly string[], y: readonly string[]) => x.length === y.length && x.every((v, i) => v === y[i])
  const nums = (x: readonly number[] | undefined, y: readonly number[] | undefined) => same((x ?? []).map(String), (y ?? []).map(String))
  return (
    a.version === b.version &&
    a.salt === b.salt &&
    same(a.site, b.site) &&
    same(a.exact, b.exact) &&
    same(a.title ?? [], b.title ?? []) &&
    nums(a.titleLengths, b.titleLengths) &&
    nums(a.titleHints, b.titleHints)
  )
}

export function emptyMatchTable(salt: string = newMatchSalt()): MatchTable {
  return {version: 1, salt, site: [], exact: []}
}

/** A base64 salt `hashWith` can decode (anything else would make every lookup throw). */
function isSalt(value: unknown): value is string {
  if (!isString(value)) return false
  try {
    return base64ToBytes(value).length > 0
  } catch {
    return false
  }
}

function isCountList(value: unknown, max: number): value is number[] {
  return Array.isArray(value) && value.every((v) => Number.isInteger(v) && v >= 0 && v <= max)
}

export function parseMatchTable(raw: unknown): MatchTable {
  if (
    isRecord(raw) &&
    raw.version === 1 &&
    isSalt(raw.salt) &&
    isStringArray(raw.site) &&
    isStringArray(raw.exact)
  ) {
    const table: MatchTable = {version: 1, salt: raw.salt, site: [...raw.site], exact: [...raw.exact]}
    if (raw.title === undefined && raw.titleLengths === undefined && raw.titleHints === undefined) return table
    if (isStringArray(raw.title) && isCountList(raw.titleLengths, Number.MAX_SAFE_INTEGER) && isCountList(raw.titleHints, 0xffff)) {
      return {...table, title: [...raw.title], titleLengths: [...raw.titleLengths], titleHints: [...raw.titleHints]}
    }
  }
  throw new CoreError('invalid-data', 'malformed match table')
}
