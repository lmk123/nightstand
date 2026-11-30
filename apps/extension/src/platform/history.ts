import {addressVariants, hostOf, purgeTargets, ruleCoversUrl, ruleHost, type Rule, type Visit} from '@nightstand/core'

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

/**
 * What the browser's history holds for these rules — what protecting them is
 * about to delete. Mirrors the background purge: a search by each rule's
 * host, plus the addresses it deletes directly (each site root or the exact
 * URL, and the scheme / `www.` variants of everything found).
 *
 * `visits`: the pages a search finds, to keep in the vault's own history
 * before they go. `count`: how many addresses will be deleted, including
 * redirect hops that no search returns (those have no title worth keeping).
 */
export async function collectHistoryFor(rules: readonly Rule[]): Promise<{visits: Visit[]; count: number}> {
  const covered = (url: string) => rules.some((rule) => ruleCoversUrl(rule, url))
  const found = new Map<string, chrome.history.HistoryItem>()
  const terms = new Set(rules.map(ruleHost).filter((h): h is string => h !== null))
  for (const term of terms) {
    for await (const item of historySince(0, term)) {
      if (item.url && covered(item.url)) found.set(item.url, item)
    }
  }
  const {hosts, urls} = purgeTargets(rules)
  const direct = new Set([...hosts.map((h) => `https://${h}/`), ...urls].flatMap(addressVariants))
  for (const url of found.keys()) for (const variant of addressVariants(url)) direct.add(variant)
  let count = found.size
  for (const url of direct) {
    if (!found.has(url) && (await chrome.history.getVisits({url})).length > 0) count++
  }
  const visits = [...found.values()].flatMap((item): Visit[] =>
    item.url && hostOf(item.url)
      ? [{url: item.url, title: item.title ?? '', at: item.lastVisitTime ?? 0, count: item.visitCount ?? 1}]
      : []
  )
  return {visits, count}
}
