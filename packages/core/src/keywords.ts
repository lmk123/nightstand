import {CoreError} from './errors.ts'

/**
 * Title keyword rules: a page whose title contains the keyword is protected
 * like a page a URL rule covers (history cleaning, the vault's history, the
 * cover), whatever its address. They never protect bookmarks: a bookmark is
 * protected by the URL rules alone (see `rules.ts`).
 */

export interface KeywordRule {
  /** Normalized (see `normalizeTitleText`), trimmed, at least `KEYWORD_MIN_LENGTH` characters. */
  keyword: string
  createdAt: number
  /** Set while paused: it protects nothing until resumed. Absent means active. */
  paused?: true
}

/** Fewest characters (code points, after normalizing) a keyword may have. */
export const KEYWORD_MIN_LENGTH = 2

/**
 * What titles and keywords are compared as: NFKC (full-width letters and
 * digits become half-width, compatibility forms fold) and lower case.
 */
export function normalizeTitleText(text: string): string {
  return text.normalize('NFKC').toLowerCase()
}

/** Length in code points, the unit keywords are measured and matched in. */
export function codePointLength(text: string): number {
  return [...text].length
}

/** A new keyword rule from user input. Throws `invalid-keyword` (empty) or `keyword-too-short`. */
export function createKeywordRule(input: string, now: number): KeywordRule {
  const keyword = normalizeTitleText(input).trim()
  if (!keyword) throw new CoreError('invalid-keyword')
  if (codePointLength(keyword) < KEYWORD_MIN_LENGTH) throw new CoreError('keyword-too-short')
  return {keyword, createdAt: now}
}

/** Does the title contain this rule's keyword (paused or not)? */
export function keywordCoversTitle(rule: KeywordRule, title: string): boolean {
  return title !== '' && normalizeTitleText(title).includes(rule.keyword)
}

/** The keyword rules (paused or not) whose keyword the title contains. */
export function keywordsCovering(keywords: readonly KeywordRule[], title: string): KeywordRule[] {
  if (!title) return []
  const text = normalizeTitleText(title)
  return keywords.filter((k) => text.includes(k.keyword))
}

/** Does `a` match every title `b` does? (`b`'s keyword contains `a`'s.) */
export function keywordContains(a: KeywordRule, b: KeywordRule): boolean {
  return b.keyword.includes(a.keyword)
}

export function activeKeywords(keywords: readonly KeywordRule[]): KeywordRule[] {
  return keywords.filter((k) => !k.paused)
}

function withPaused(rule: KeywordRule, paused: boolean): KeywordRule {
  const next = {...rule}
  if (paused) next.paused = true
  else delete next.paused
  return next
}

/**
 * Like `normalizeRules`: merges copies of one keyword (paused only if every
 * copy is; the earliest `createdAt`), then drops every keyword a different,
 * active one makes redundant (it contains that one). A keyword under a
 * paused one stays. Order is kept.
 */
export function normalizeKeywords(keywords: readonly KeywordRule[]): KeywordRule[] {
  const byKeyword = new Map<string, KeywordRule>()
  for (const rule of keywords) {
    const seen = byKeyword.get(rule.keyword)
    byKeyword.set(
      rule.keyword,
      seen
        ? withPaused({...seen, createdAt: Math.min(seen.createdAt, rule.createdAt)}, seen.paused === true && rule.paused === true)
        : withPaused(rule, rule.paused === true)
    )
  }
  const merged = [...byKeyword.values()]
  return merged.filter((b) => !merged.some((a) => a !== b && !a.paused && keywordContains(a, b)))
}

/** A keyword `candidate` would duplicate: the same one, or an active one it contains. */
export function findKeywordConflict(
  keywords: readonly KeywordRule[],
  candidate: KeywordRule
): {rule: KeywordRule; same: boolean} | undefined {
  const same = keywords.find((k) => k.keyword === candidate.keyword)
  if (same) return {rule: same, same: true}
  const covering = keywords.find((k) => !k.paused && keywordContains(k, candidate))
  return covering ? {rule: covering, same: false} : undefined
}

/** The active keywords in `after` that match titles no active keyword in `before` did (see `newlyProtectedRules`). */
export function newlyProtectedKeywords(before: readonly KeywordRule[], after: readonly KeywordRule[]): KeywordRule[] {
  const old = activeKeywords(before)
  return activeKeywords(after).filter((rule) => !old.some((k) => keywordContains(k, rule)))
}

/** Pauses (or resumes) the keyword. */
export function setKeywordsPaused(keywords: readonly KeywordRule[], keyword: string, paused: boolean): KeywordRule[] {
  return normalizeKeywords(keywords.map((k) => (k.keyword === keyword ? withPaused(k, paused) : k)))
}
