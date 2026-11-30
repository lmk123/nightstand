import {
  addBookmark,
  addVisits,
  createBookmark,
  findBookmark,
  hostOf,
  purgeTargets,
  type Bookmark,
  type Rule,
  type VaultData,
  type Visit
} from '@nightstand/core'
import {mapConcurrent} from '@/lib/concurrency'
import {findBookmarksFor, removeBookmarks} from '@/platform/bookmarks'
import {withIcon} from '@/platform/favicon'
import {countHistoryFor, historyVisitsFor} from '@/platform/history'
import {sendToBackground} from '@/platform/messages'

/** Icons captured at the same time (each reads history and renders a few icons). */
const ICON_CONCURRENCY = 6

/**
 * Protecting a site moves what the browser has for it into the vault before
 * deleting it there: its history (into the vault's history) and its
 * bookmarks (into the vault's bookmarks). Gathered before the vault is
 * written, applied in the same commit, deleted from the browser after it.
 */
export interface Protection {
  rules: Rule[]
  visits: Visit[]
  /** Browser bookmarks to keep in the vault, icons captured (before the purge takes them). */
  bookmarks: Bookmark[]
  /** Browser bookmark ids to delete once the vault is written. */
  browserIds: string[]
}

/**
 * What protecting `rules` moves out of the browser. `moveBookmarks` false
 * leaves browser bookmarks alone (the bookmark import has its own choice).
 */
export async function gatherProtection(rules: Rule[], moveBookmarks = true): Promise<Protection> {
  if (rules.length === 0) return {rules, visits: [], bookmarks: [], browserIds: []}
  const [visits, nodes] = await Promise.all([historyVisitsFor(rules), moveBookmarks ? findBookmarksFor(rules) : []])
  const now = Date.now()
  const fresh: Bookmark[] = []
  for (const node of nodes) {
    if (!node.url || !hostOf(node.url) || findBookmark(fresh, node.url)) continue
    fresh.push(createBookmark({url: node.url, title: node.title}, node.dateAdded ?? now))
  }
  // Several at once: a big folder would otherwise take long enough that the popup gets closed.
  const bookmarks = await mapConcurrent(fresh, ICON_CONCURRENCY, withIcon)
  return {rules, visits, bookmarks, browserIds: nodes.map((n) => n.id)}
}

/** `data` with what `protection` moves in: bookmarks it doesn't have yet (by address), and the history. */
export function applyProtection(data: VaultData, protection: Protection): VaultData {
  let next = data
  for (const bookmark of [...protection.bookmarks].reverse()) {
    if (!findBookmark(next.bookmarks, bookmark.url)) next = addBookmark(next, bookmark)
  }
  return protection.visits.length > 0 ? addVisits(next, protection.visits, Date.now()) : next
}

/** After the vault is written: deletes the history (in the background) and the browser bookmarks. */
export async function finishProtection(protection: Protection): Promise<void> {
  const {hosts, urls} = purgeTargets(protection.rules)
  if (hosts.length || urls.length) sendToBackground({type: 'purge', hosts, urls}).catch(console.error)
  if (protection.browserIds.length > 0) await removeBookmarks(protection.browserIds).catch(console.error)
}

/** For the save notice: how many history pages and browser bookmarks protecting `rules` moves out. */
export async function protectionCounts(rules: Rule[]): Promise<{history: number; bookmarks: number}> {
  const [history, nodes] = await Promise.all([countHistoryFor(rules), findBookmarksFor(rules)])
  return {history, bookmarks: nodes.length}
}
