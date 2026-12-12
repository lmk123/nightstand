import {
  addBookmark,
  addVisits,
  createBookmark,
  findBookmark,
  hostOf,
  purgeTargets,
  ruleCoversUrl,
  setBookmarkIcons,
  type Bookmark,
  type KeywordRule,
  type Rule,
  type VaultData,
  type Visit
} from '@nightstand/core'
import {mapConcurrent} from '@/lib/concurrency'
import {findBookmarksFor, removeBookmarks} from '@/platform/bookmarks'
import {withIcon} from '@/platform/favicon'
import {countHistoryFor, countKeywordHistory, historyVisitsFor, keywordVisitsFor} from '@/platform/history'
import {sendToBackground} from '@/platform/messages'

/** Icons captured at the same time (each reads history and renders a few icons). */
const ICON_CONCURRENCY = 6

/**
 * Protecting a site moves what the browser has for it into the vault before
 * deleting it there: its history (into the vault's history) and its
 * bookmarks (into the vault's bookmarks). Gathered before the vault is
 * written, applied in the same commit, deleted from the browser after it.
 * A title keyword moves only history: it protects no bookmarks.
 */
export interface Protection {
  rules: Rule[]
  keywords: KeywordRule[]
  visits: Visit[]
  /** Browser bookmarks to keep in the vault, icons captured (before the purge takes them). */
  bookmarks: Bookmark[]
  /**
   * Icons for the vault's own bookmarks on these sites that had none (by id):
   * a visit since they were saved (while paused, say) may have cached one,
   * and the purge takes it with the history.
   */
  icons: Map<string, string>
  /** Browser bookmark ids to delete once the vault is written. */
  browserIds: string[]
}

/**
 * What protecting `rules` and `keywords` moves out of the browser. `saved`
 * are the vault's bookmarks as the change leaves them. `moveBookmarks` false
 * leaves browser bookmarks alone (the bookmark import has its own choice).
 */
export async function gatherProtection(
  rules: Rule[],
  keywords: KeywordRule[],
  saved: readonly Bookmark[],
  moveBookmarks = true
): Promise<Protection> {
  if (rules.length === 0 && keywords.length === 0) return {rules, keywords, visits: [], bookmarks: [], icons: new Map(), browserIds: []}
  const [ruleVisits, keywordVisits, nodes] = await Promise.all([
    rules.length > 0 ? historyVisitsFor(rules) : [],
    keywordVisitsFor(keywords),
    moveBookmarks && rules.length > 0 ? findBookmarksFor(rules) : []
  ])
  const visits = [...ruleVisits, ...keywordVisits]
  const now = Date.now()
  const fresh: Bookmark[] = []
  for (const node of nodes) {
    if (!node.url || !hostOf(node.url) || findBookmark(fresh, node.url)) continue
    fresh.push(createBookmark({url: node.url, title: node.title}, node.dateAdded ?? now))
  }
  const iconless = saved.filter((b) => !b.icon && rules.some((rule) => ruleCoversUrl(rule, b.url)))
  // Several at once: a big folder would otherwise take long enough that the popup gets closed.
  const [bookmarks, withIcons] = await Promise.all([
    mapConcurrent(fresh, ICON_CONCURRENCY, withIcon),
    mapConcurrent(iconless, ICON_CONCURRENCY, withIcon)
  ])
  const icons = new Map(withIcons.flatMap((b): [string, string][] => (b.icon ? [[b.id, b.icon]] : [])))
  return {rules, keywords, visits, bookmarks, icons, browserIds: nodes.map((n) => n.id)}
}

/** `data` with what `protection` moves in: icons, bookmarks it doesn't have yet (by address), and the history. */
export function applyProtection(data: VaultData, protection: Protection): VaultData {
  let next = protection.icons.size > 0 ? setBookmarkIcons(data, protection.icons) : data
  for (const bookmark of [...protection.bookmarks].reverse()) {
    if (!findBookmark(next.bookmarks, bookmark.url)) next = addBookmark(next, bookmark)
  }
  return protection.visits.length > 0 ? addVisits(next, protection.visits, Date.now()) : next
}

/** After the vault is written: deletes the history (in the background) and the browser bookmarks. */
export async function finishProtection(protection: Protection): Promise<void> {
  const {hosts, urls} = purgeTargets(protection.rules)
  const keywords = protection.keywords.map((k) => k.keyword)
  if (hosts.length || urls.length || keywords.length) sendToBackground({type: 'purge', hosts, urls, keywords}).catch(console.error)
  if (protection.browserIds.length > 0) await removeBookmarks(protection.browserIds).catch(console.error)
}

/** For the save notice: how many history pages and browser bookmarks protecting `rules` moves out. */
export async function protectionCounts(rules: Rule[]): Promise<{history: number; bookmarks: number}> {
  const [history, nodes] = await Promise.all([countHistoryFor(rules), findBookmarksFor(rules)])
  return {history, bookmarks: nodes.length}
}

/** For the save notice: how many history pages protecting `keywords` moves out (no bookmarks). */
export async function keywordProtectionCount(keywords: KeywordRule[]): Promise<number> {
  return countKeywordHistory(keywords)
}
