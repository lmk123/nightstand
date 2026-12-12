import {
  addressVariants,
  hostOf,
  keywordsCovering,
  purgeTargets,
  ruleCoversUrl,
  ruleHost,
  type KeywordRule,
  type Rule,
  type Visit
} from '@nightstand/core'
import {mapConcurrent} from '@/lib/concurrency'

const SEARCH_PAGE = 1000

/**
 * Every history item visited in [startTime, now], newest first, paging
 * backwards through `endTime` because `history.search` caps each call.
 */
export async function* historySince(startTime: number, text = ''): AsyncGenerator<chrome.history.HistoryItem> {
  const seen = new Set<string>()
  let endTime = Date.now() + 1
  for (;;) {
    const page = await chrome.history.search({text, startTime, endTime, maxResults: SEARCH_PAGE})
    let fresh = 0
    let oldest = endTime
    for (const item of page) {
      oldest = Math.min(oldest, item.lastVisitTime ?? oldest)
      if (seen.has(item.id)) continue
      seen.add(item.id)
      fresh++
      yield item
    }
    if (page.length < SEARCH_PAGE || fresh === 0) return
    // Items sharing the boundary timestamp are de-duplicated by id above.
    endTime = oldest + 1
  }
}

/** What a search finds in the browser's history for these rules, by address. */
async function searchHistoryFor(rules: readonly Rule[]): Promise<Map<string, chrome.history.HistoryItem>> {
  const covered = (url: string) => rules.some((rule) => ruleCoversUrl(rule, url))
  const found = new Map<string, chrome.history.HistoryItem>()
  const terms = new Set(rules.map(ruleHost).filter((h): h is string => h !== null))
  for (const term of terms) {
    for await (const item of historySince(0, term)) {
      if (item.url && covered(item.url)) found.set(item.url, item)
    }
  }
  return found
}

/**
 * The http(s) pages in the browser's history whose title contains one of these
 * keywords, by address. Every item is looked at: a search for the keyword
 * would depend on how the browser splits a title into words.
 */
async function searchHistoryForKeywords(keywords: readonly KeywordRule[]): Promise<Map<string, chrome.history.HistoryItem>> {
  const found = new Map<string, chrome.history.HistoryItem>()
  if (keywords.length === 0) return found
  for await (const item of historySince(0)) {
    if (item.url && hostOf(item.url) && keywordsCovering(keywords, item.title ?? '').length > 0) found.set(item.url, item)
  }
  return found
}

function asVisits(found: Map<string, chrome.history.HistoryItem>): Visit[] {
  return [...found.values()].flatMap((item): Visit[] =>
    item.url && hostOf(item.url)
      ? [{url: item.url, title: item.title ?? '', at: item.lastVisitTime ?? 0, count: item.visitCount ?? 1}]
      : []
  )
}

/** The pages whose title contains one of these keywords, to keep in the vault's history before they are deleted. */
export async function keywordVisitsFor(keywords: readonly KeywordRule[]): Promise<Visit[]> {
  return asVisits(await searchHistoryForKeywords(keywords))
}

/** How many addresses protecting these keywords deletes from the browser's history (for the save notice). */
export async function countKeywordHistory(keywords: readonly KeywordRule[]): Promise<number> {
  return (await searchHistoryForKeywords(keywords)).size
}

/**
 * The pages of these rules a search finds in the browser's history, to keep
 * in the vault's own history before protecting them deletes them. Redirect
 * hops no search returns are left out: they have no title worth keeping.
 */
export async function historyVisitsFor(rules: readonly Rule[]): Promise<Visit[]> {
  return asVisits(await searchHistoryFor(rules))
}

/** Addresses checked for visits at the same time. */
const VISITS_CONCURRENCY = 8

/**
 * How many addresses protecting these rules deletes from the browser's
 * history (for the save notice). Mirrors the background purge: a search by
 * each rule's host, plus the addresses it deletes directly (each site root
 * or the exact URL, and the scheme / `www.` variants of everything found),
 * counted when they have visits: redirect hops that no search returns. One
 * lookup per address, so only the notice pays for it, not the save.
 */
export async function countHistoryFor(rules: readonly Rule[]): Promise<number> {
  const found = await searchHistoryFor(rules)
  const {hosts, urls} = purgeTargets(rules)
  const direct = new Set([...hosts.map((h) => `https://${h}/`), ...urls].flatMap(addressVariants))
  for (const url of found.keys()) for (const variant of addressVariants(url)) direct.add(variant)
  const unseen = [...direct].filter((url) => !found.has(url))
  const visited = await mapConcurrent(unseen, VISITS_CONCURRENCY, async (url) => (await chrome.history.getVisits({url})).length > 0)
  return found.size + visited.filter(Boolean).length
}
