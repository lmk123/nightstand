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
 * without the scheme, partly unescaped (Chrome: `%20` but not `%28`) and
 * with an internationalized host in Unicode, so the address is compared fully
 * unescaped and with the title's host in its ASCII (punycode) form, with or
 * without the scheme and a trailing slash.
 */
export function isUntitled(item: {url: string; title: string}): boolean {
  const title = item.title.trim()
  if (title === '' || title === hostOf(item.url)) return true
  const address = unescaped(item.url).replace(/\/$/, '')
  const forms = [address, address.replace(/^https?:\/\//i, '')]
  const shown = unescaped(title).replace(/\/$/, '')
  return forms.includes(shown) || forms.includes(withAsciiHost(shown))
}

/**
 * Every run of `%xx` decoded, one UTF-8 sequence at a time: a byte that is not
 * part of a valid sequence stays escaped, as the browser leaves it.
 */
function unescaped(text: string): string {
  return text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    const bytes = run.match(/%[0-9a-f]{2}/gi)!
    let out = ''
    for (let i = 0; i < bytes.length; ) {
      // A UTF-8 sequence is 1 to 4 bytes; the longest window that decodes wins.
      let length = Math.min(4, bytes.length - i)
      for (; length > 0; length--) {
        try {
          out += decodeURIComponent(bytes.slice(i, i + length).join(''))
          break
        } catch {
          // Not a whole sequence: try a shorter one.
        }
      }
      if (length === 0) out += bytes[i++]
      else i += length
    }
    return out
  })
}

/**
 * `text` with each Unicode label of the host it starts with (after an optional
 * scheme) in punycode. Only those labels change: the URL parser would also
 * lowercase the rest and drop a default port, and a real title such as `NAS`
 * for `http://nas/` must stay a title.
 */
function withAsciiHost(text: string): string {
  const [, scheme = '', host = '', rest = ''] = /^(https?:\/\/)?([^/?#:]*)(.*)$/is.exec(text) ?? []
  return scheme + host.split('.').map(asciiLabel).join('.') + rest
}

function asciiLabel(label: string): string {
  // Letters, digits and hyphens with at least one non-ASCII character.
  if (!/^[\p{L}\p{M}\p{N}-]+$/u.test(label) || !/[^\p{ASCII}]/u.test(label)) return label
  try {
    const ascii = new URL(`http://${label}`).hostname
    return ascii.includes('.') ? label : ascii
  } catch {
    return label
  }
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

/**
 * Case-insensitive search over title and URL; every whitespace-separated term
 * must match. `titleOf` gives the title the UI shows (e.g. its "untitled" name),
 * so a search matches what the list displays.
 */
export function searchByText<T extends {url: string; title: string}>(
  items: readonly T[],
  query: string,
  titleOf: (item: T) => string = (item) => item.title
): T[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (terms.length === 0) return [...items]
  return items.filter((item) => {
    const haystack = `${titleOf(item)}\n${item.url}`.toLowerCase()
    return terms.every((term) => haystack.includes(term))
  })
}
