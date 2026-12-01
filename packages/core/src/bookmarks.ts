import {CoreError} from './errors.ts'
import {isString} from './guards.ts'
import {hostOf, normalizeExactUrl, parseUserUrl} from './url.ts'

/**
 * A saved address, nothing more: whether it is protected depends only on the
 * rules that cover its URL (see `coverageOf`).
 */
export interface Bookmark {
  id: string
  url: string
  /** As the user typed it; empty means untitled (see `isUntitled`). */
  title: string
  createdAt: number
  lastOpenedAt?: number
  openCount: number
  /**
   * The site's icon, captured from the browser's local icon cache when the
   * bookmark was saved (before its history, and with it the cached icon, is
   * deleted). Absent when none was cached or the browser has no such cache;
   * the list then shows a letter. See `isSiteIcon` for what is accepted.
   */
  icon?: string
}

/** Longest icon accepted, in characters (a 32×32 PNG is a few KB). */
export const MAX_SITE_ICON_LENGTH = 32_768

const SITE_ICON_PATTERN = /^data:image\/(?:png|webp|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/

/**
 * Only an inline base64 PNG / WebP / JPEG `data:` URL of bounded size: it is
 * rendered as an `<img src>`, and anything else (an `http:` URL from an
 * edited backup, say) would make the popup send a request.
 */
export function isSiteIcon(value: unknown): value is string {
  return isString(value) && value.length <= MAX_SITE_ICON_LENGTH && SITE_ICON_PATTERN.test(value)
}

export interface BookmarkInput {
  url: string
  title?: string
}

/** Validates and normalizes user input into a new bookmark. Throws `invalid-url`. */
export function createBookmark(input: BookmarkInput, now: number, id: string = crypto.randomUUID()): Bookmark {
  const parsed = parseUserUrl(input.url)
  if (!parsed) throw new CoreError('invalid-url')
  // No domain as a fallback: some are revealing on their own, and the title
  // is what the list shows. The UI names untitled bookmarks.
  return {id, url: parsed.href, title: input.title?.trim() ?? '', createdAt: now, openCount: 0}
}

/**
 * Applies an edit; the URL is re-validated. Throws `invalid-url`. The icon is
 * kept while the bookmark stays on the same host; a new host drops it (the
 * caller may capture a new one).
 */
export function editBookmark(bookmark: Bookmark, patch: BookmarkInput): Bookmark {
  const updated = createBookmark(patch, bookmark.createdAt, bookmark.id)
  updated.openCount = bookmark.openCount
  if (bookmark.lastOpenedAt !== undefined) updated.lastOpenedAt = bookmark.lastOpenedAt
  if (bookmark.icon !== undefined && hostOf(updated.url) === hostOf(bookmark.url)) updated.icon = bookmark.icon
  return updated
}

/**
 * Whether the UI should show its neutral "untitled" name instead of `title`.
 * Entries saved before titles stopped defaulting to the domain carry the
 * host (or the URL) as their title; those count as untitled too, so the list
 * never shows a domain without needing a stored-data migration. Chrome and
 * Firefox show the address as the title of a page that has none, with or
 * without the scheme and partly unescaped (Chrome: `%20` but not `%28`), so
 * the address is compared fully unescaped, with or without the scheme and a
 * trailing slash.
 */
export function isUntitled(item: {url: string; title: string}): boolean {
  const title = item.title.trim()
  if (title === '' || title === hostOf(item.url)) return true
  const shown = unescaped(title).replace(/\/$/, '')
  const address = unescaped(item.url).replace(/\/$/, '')
  return shown === address || shown === address.replace(/^https?:\/\//i, '')
}

function unescaped(text: string): string {
  return text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decodeURIComponent(run)
    } catch {
      return run
    }
  })
}

/** Identity used to detect duplicate bookmarks (and history items): the normalized address. */
export function addressKey(url: string): string {
  return normalizeExactUrl(url) ?? url
}

export function findBookmark(bookmarks: readonly Bookmark[], url: string, ignoreId?: string): Bookmark | undefined {
  const key = addressKey(url)
  return bookmarks.find((b) => b.id !== ignoreId && addressKey(b.url) === key)
}

function recency(bookmark: Bookmark): number {
  return Math.max(bookmark.createdAt, bookmark.lastOpenedAt ?? 0)
}

/**
 * Two bookmarks of the same address as one: `keep`'s id, the earliest
 * `createdAt`, the most opens and the latest open; title and icon from the
 * more recently used copy (an icon from the other when it has none).
 */
export function combineBookmarks(keep: Bookmark, other: Bookmark): Bookmark {
  const newer = recency(other) > recency(keep) ? other : keep
  const older = newer === keep ? other : keep
  const out: Bookmark = {
    id: keep.id,
    url: newer.url,
    title: newer.title,
    createdAt: Math.min(keep.createdAt, other.createdAt),
    openCount: Math.max(keep.openCount, other.openCount)
  }
  const lastOpenedAt = Math.max(keep.lastOpenedAt ?? -Infinity, other.lastOpenedAt ?? -Infinity)
  if (Number.isFinite(lastOpenedAt)) out.lastOpenedAt = lastOpenedAt
  const icon = newer.icon ?? older.icon
  if (icon !== undefined) out.icon = icon
  return out
}

/** Case-insensitive search over title and URL; every whitespace-separated term must match. */
export function searchByText<T extends {url: string; title: string}>(items: readonly T[], query: string): T[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (terms.length === 0) return [...items]
  return items.filter((item) => {
    const haystack = `${item.title}\n${item.url}`.toLowerCase()
    return terms.every((term) => haystack.includes(term))
  })
}
