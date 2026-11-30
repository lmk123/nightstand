import {addressKey} from './bookmarks.ts'

/**
 * The vault's own history: one item per address of a protected page, kept
 * encrypted while the browser's history of it is deleted. Visits reach it
 * while locked through the tray (see `crypto/tray.ts`) and, when a rule is
 * added, from the browser's history before that is deleted.
 */
export interface HistoryItem {
  url: string
  /** Empty while no title is known (the page had none, or it was covered). */
  title: string
  lastVisitedAt: number
  visitCount: number
}

/** Items older than this are dropped (Chrome keeps its own history as long). */
export const HISTORY_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000

/** Most items kept, newest first: bounds the payload re-encrypted on every change. */
export const HISTORY_MAX_ITEMS = 5000

/** One visit to merge in. */
export interface Visit {
  url: string
  title: string
  at: number
  /**
   * The address's total visit count as the source knows it (the browser's
   * history). Absent: one visit (a tray record).
   */
  count?: number
}

/**
 * Merges visits into the history, one item per address. Idempotent, so a
 * tray record merged twice changes nothing: a visit no newer than the item's
 * last one only gives a title (when the item has none, or the visit is the
 * item's last one: the recorder's second record of a visit that had no
 * title yet), and a known count is taken as a maximum, not added. A newer
 * visit moves the address and title along, but an empty title never
 * replaces a known one. Sorted newest first.
 */
export function mergeVisits(history: readonly HistoryItem[], visits: readonly Visit[]): HistoryItem[] {
  const byKey = new Map<string, HistoryItem>()
  for (const item of history) byKey.set(addressKey(item.url), {...item})
  for (const visit of visits) {
    const key = addressKey(visit.url)
    const item = byKey.get(key)
    if (!item) {
      byKey.set(key, {url: visit.url, title: visit.title, lastVisitedAt: visit.at, visitCount: visit.count ?? 1})
      continue
    }
    if (visit.at > item.lastVisitedAt) {
      item.url = visit.url
      item.lastVisitedAt = visit.at
      if (visit.title) item.title = visit.title
      if (visit.count === undefined) item.visitCount++
    } else if (visit.title && (!item.title || visit.at === item.lastVisitedAt)) {
      item.title = visit.title
    }
    if (visit.count !== undefined) item.visitCount = Math.max(item.visitCount, visit.count)
  }
  return [...byKey.values()].sort((a, b) => b.lastVisitedAt - a.lastVisitedAt)
}

/** Drops items older than `HISTORY_MAX_AGE_MS` and keeps at most `HISTORY_MAX_ITEMS`, newest first. */
export function pruneHistory(history: readonly HistoryItem[], now: number): HistoryItem[] {
  const cutoff = now - HISTORY_MAX_AGE_MS
  return history
    .filter((item) => item.lastVisitedAt >= cutoff)
    .sort((a, b) => b.lastVisitedAt - a.lastVisitedAt)
    .slice(0, HISTORY_MAX_ITEMS)
}

/** History items as visits, to merge one history into another (backups). */
export function historyAsVisits(history: readonly HistoryItem[]): Visit[] {
  return history.map((item) => ({url: item.url, title: item.title, at: item.lastVisitedAt, count: item.visitCount}))
}
